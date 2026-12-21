# Shared vaults (m-of-n) on the Tari L1 wallet: design, reasoning and threat model

Status: implemented and deployed on Esmeralda (testnet) only. Wasm: `chironbuilds/tari-l1-wasm`
branch `vault-hardening` (PR #4). Wallet + relay: this repo, branch `vault-esmeralda`.

This document says what the system does, why each choice was made, what an attacker can and
cannot do, and what is still open. Where something is untested or a known weakness, it says so.

---------------------------------------------------------------------------------------------

## 1. Goals and non-goals

Goals

1. A group of 3 to 12 people holds XTM that can only move when **m of them approve** (2 ≤ m ≤ n ≤ 12).
   Fewer than m cannot spend, ever, whatever the server does.
2. **No trust in any server.** The relay is a mailbox. Everything it stores is encrypted or
   verified by the clients; the worst it can do is refuse to deliver.
3. **No secret handed between people.** Membership is the member's own wallet address. Nobody
   (creator, relay, other members) ever holds another member's key material.
4. **Recoverable from the wallet seed.** Clearing the browser or moving device must not lose a
   membership.
5. **Easy to use.** Create with a list of addresses, share one link, approve with one click.
6. Payments of any amount, with change returning to the vault.

Non-goals (for now)

- Mainnet. The UI is limited to Esmeralda until the open items in section 11 are closed.
- Key rotation / changing the member set of an existing vault (move funds to a new vault instead).
- Hiding that a vault exists on-chain. The vault script is visible and recognisable (see 8.9).
- Protecting against a compromised wallet seed (see 8.6).

---------------------------------------------------------------------------------------------

## 2. Components

| Component | Where | Role |
|---|---|---|
| `tari_l1_wasm` (Rust → wasm) | `tari-l1-wasm` repo, `src/vault/*`, `src/wallet.rs` | All cryptography: signer, assembler, round protocol, membership signatures, key wrapping, derivations. |
| Vault client | `src/lib/vault/*` | Protocol driver (`flow.ts`), membership (`membership.ts`), relay client (`relay.ts`), AES-GCM sealing (`crypto.ts`), runtime/unlock (`runtime.ts`). Pure of React so it can be tested headlessly. |
| UI | `src/components/vault/*` | Create, join, deposit, request/approve payment, cancel, restart. |
| Relay | `server/vault-relay.js` | Dependency-free Node mailbox: write-once items, address registry, signature-checked slot claims, limits. |
| Chain | Esmeralda base node | Holds the vault UTXO under a `CheckMultiSigVerifyAggregatePubKey` script. Validates the final transaction. |

The relay is stateless with respect to funds. The money is on-chain; the relay only carries
messages between members.

---------------------------------------------------------------------------------------------

## 3. Key material and derivations

Everything a member needs comes from their **wallet seed** plus public data. Nothing is stored
in the browser that cannot be re-derived or re-fetched.

| Value | How it is obtained | Who can know it |
|---|---|---|
| Wallet spend key `s` | the wallet's own | the member only |
| **Vault signing key** `k_vault` | `from_uniform_bytes(Blake2b-512("outruna-vault-signer-v1" ‖ network ‖ s ‖ vault_id))` | the member only |
| **Relay token** `t` | same construction, domain `"outruna-vault-relay-token-v1"` | the member only; relay stores `SHA-256(t)` |
| Member signature (login-free auth, binding) | wallet spend-key Schnorr over `"outruna-vault-member-v1:" ‖ network ‖ ":" ‖ purpose ‖ ":" ‖ message`, purpose ∈ {`item`, `bind`} | verifiable by anyone from the address |
| **Sealing key** `K` (AES-256-GCM) | random, made by the creator, delivered to each member by ECDH to their address (below) | creator + members; never the relay |
| Receipt token (recipient flow) | random per payment, in a link fragment | the recipient |

Design reasons

- **Why a derived key and not the address key itself?** The address (spend) key controls the
  member's whole wallet. A bug in the multi-party signing code should not be able to put the
  wallet at risk, and the vault script is public: if it contained the address key, anyone could see
  that address in every vault it joins. A per-vault derived key keeps vaults unlinkable from one
  another and from the wallet's address.
- **Why derive rather than generate and store?** A stored key is lost with the browser cache.
  Derivation from the seed means "restore wallet, open the link" restores the membership.
  Cost: a compromised seed also yields every vault key (see 8.6). This is accepted because that
  seed already controls the member's other funds.
- **Domain separation.** Each derivation and each signed message carries its own tag, the network
  byte, and (where relevant) the vault id, so a value made for one purpose, vault, slot or network
  is useless for another. Purposes are a closed whitelist in Rust (`item`, `bind`); anything else
  is refused, including the recipient-receipt format, so member signatures cannot be replayed as
  receipts or vice versa.

### Sealing-key delivery

The creator wraps `K` once per member (including themselves, so a recovered wallet can re-fetch it):

```
e  = random scalar,  E = e·G
shared = Blake2b-256("outruna-vault-wrap-v1:" ‖ ctx ‖ ":" ‖ compress(e·A_member))   ctx = "vault:<vid>:to:<slot>"
item   = { E, AES-GCM(shared, aad = "<vid>|keys/to-<slot>", {k: K}) }
```

The member computes `s·E` (equal to `e·A_member`) and derives the same `shared`. Only the holder of
the address key can open their copy. A fresh `e` is used for every wrap.

---------------------------------------------------------------------------------------------

## 4. Protocols

### 4.1 Create

1. Creator enters the other members' wallet addresses (their own is member 1, taken from the wallet).
2. `POST /create {m, n, network, addresses[]}`. The relay checks shape, that addresses are unique
   and real (the wasm rejects a malformed address), and returns a random 256-bit `vid`.
3. Creator **claims slot 0**: derives `t`, sends `{slot, SHA-256(t), nonce, sig}` where `sig` is an
   `item`-purpose address-key signature over `claim:<vid>:<slot>:<SHA-256(t)>`. The relay verifies
   it against the address registered for that slot with the wallet's own wasm.
4. Creator generates `K`, wraps it to all n addresses and writes `keys/to-<slot>` items.
5. Creator publishes their vault public key with a binding signature (4.2) and shares **one link**
   containing only the vault id.

### 4.2 Join (every other member, automatic)

1. Open the link with an unlocked wallet. The page loads the member list from the relay and finds
   the wallet's slot by comparing **spend public keys** (so address formatting does not matter).
   A wallet not on the list cannot join.
2. Claim the slot (same signed claim as above; idempotent for the same token, so recovery works).
3. Fetch and unwrap `keys/to-<slot>` → `K`. If the creator has not published yet the screen says
   so and retries.
4. Derive `k_vault`, publish `setup/slot<i>/pub = {pub, label, bind}` where
   `bind` = address-key signature (purpose `bind`) over `bind:<vid>:<slot>:<pub>`.
5. Every client accepts a `pub` only if `bind` verifies against `addresses[slot]`. So a key can only
   occupy a slot if that slot's wallet signed it. The creator and relay cannot seat a key of their
   own choosing.
6. When all n verified keys are present, each member publishes an **enrolment proof**
   (proof of possession over the ordered key set and m). When all proofs verify, the policy record
   is complete and every signer binds to it. There is nothing for a human to confirm.

The earlier design had members compare short fingerprints by phone. Binding signatures replace
that: the check is cryptographic and automatic.

### 4.3 Deposit

The funder builds an output paying to the vault script. The funding output is a stealth one-sided
output to the funder's own address carrying the vault script, so the funder can recover its mask.
The output JSON, input mask and value are written as a `dep/<id>` item (sealed) so other members
can later spend it. The wallet scanner ignores outputs whose script starts with opcode `0xb4`
(the vault script), so a deposit is not counted as the funder's spendable balance.

### 4.4 Payment

A payment is a **request** that becomes a **signing session** once m members approve.

1. Any member creates a request (`pay/<pid>/terms`): deposit, recipient, amount, fee. Change goes
   back to the vault.
2. **Approving = joining.** Each approval is `pay/<pid>/join/slot<i>`. The first m approvals (ordered
   by time, then slot) form the quorum. The session (`sweep/<pid>/meta`) is created write-once by
   whichever member's client notices, so concurrent creators cannot produce two sessions.
3. Before approving, the member's client recomputes the terms from the request and compares them
   to what its own signer reviews (recipient, amount, fee). On any difference it refuses
   ("This payment differs from what was requested").
4. Round (WASM): each quorum member publishes a **commitment** (`commit`) then a **reveal**
   (`reveal`) of its nonce/DH contribution; the assembler derives the recipient's stealth output
   from the signers' reveals; a **proposal** is published; each signer verifies the proposal against
   the session terms and publishes a **gate** signature (approval) and then a **partial** signature;
   any member **finalises** the aggregate, checks it against the consensus validator locally and
   submits it.
5. Commit-before-reveal prevents a late signer from choosing contributions after seeing others'
   (rogue-key and nonce-grinding attacks). Secret nonces never leave the signer's memory.
6. The recipient receipt (recipient proves their wallet can recover the output) is **optional** and
   off by default. Whether it is required is bound into the round context hash, so a relay cannot
   add or strip the requirement mid-round.
7. Cancel: any member can cancel an unfinished payment (`sweep/<pid>/cancel`); a fully signed
   payment cannot be cancelled.
8. If a browser reloads mid-round the secret nonces are gone by design; the UI offers
   "Start this payment again", which cancels and re-creates it with the same terms.

### 4.5 Change

A partial payment spends the whole deposit and returns the remainder to a new vault output. The
change output is built by the coordinator alone from public data plus the group key; once the
transaction is accepted it is exposed as a new deposit (`chg-…`) that another quorum can spend.

---------------------------------------------------------------------------------------------

## 5. The relay

Storage: JSON file per vault. Items are opaque strings. Keys match `^[a-z0-9][a-z0-9._/-]{0,95}$`.

| Endpoint | Auth |
|---|---|
| `POST /create` | none; 20 creates/hour/IP; strict body validation |
| `POST /:vid/claim` | address-key signature (checked with wasm), write-once per slot |
| `GET /:vid/meta` | knowing the 256-bit vault id |
| `PUT /:vid/item/:key` | `x-slot-token` whose SHA-256 matches a claimed slot; keys under `…/slot<i>/…` additionally require slot i's token; `r/<sid>/…` requires that sweep's receipt token; **write-once** (identical retry is fine) |
| `GET …/item`, `GET …/items?prefix=` | knowing the vault id |

Limits: 64 KB per item, 600 items and 6 MB per vault, 120 writes/min and 900 reads/min per client,
90-day idle expiry. Origins are an exact allow-list. TLS terminates at nginx; the Node process
listens on loopback.

Why a relay at all: members are rarely online together, so something has to hold messages. Making
it dumb (no keys, no authority) is what lets it be replaced by anyone. A new relay needs only the
`verifyVaultMember` wasm and the vault's items.

---------------------------------------------------------------------------------------------

## 6. Trust model: what each party can see and do

| Party | Can see | Can do | Cannot do |
|---|---|---|---|
| Relay operator | addresses, token hashes, ciphertext, item sizes/timing, which slots are active | withhold/delay messages, delete data, squat unwritten keys using a token it has seen | read amounts/recipients, forge a member's signature, spend, impersonate a member's key, seat a key |
| Creator | `K` (so amounts/recipients/terms), the member list they chose | choose who the members are; publish different `K` to different members (splits the vault: a denial of service) | spend alone, replace another member's key, see anyone's signing key |
| Member | `K`, everyone's public keys, all vault messages | approve/cancel, refuse to sign | spend without m−1 others, speak for another slot |
| Recipient | their own receipt link | confirm receipt (optional) | see the vault |
| Passive chain observer | the vault script, keys inside it, amounts if not stealth-hidden | recognise a vault | link member keys to wallets (they are derived, not addresses) |

---------------------------------------------------------------------------------------------

## 7. Why these choices (alternatives considered)

| Decision | Alternative | Why this one |
|---|---|---|
| Membership by address | creator mints per-member secret links | Links leak, are forwarded, and made the creator a custodian of every member's secret. Addresses are public and the wallet proves control. |
| Derived vault key | random key in browser storage + passphrase | Lost with the cache; a second secret to remember. |
| Derived vault key | sign with the address key | Wallet-wide blast radius; links vaults together on-chain. |
| Relay token derived + claimed by signature | creator-registered tokens; or relay login sessions | The creator would hold member tokens; sessions add state and a server that verifies on every request. A one-time claim is enough because content is verified by clients anyway. |
| Per-member ECDH key delivery | key in invite link; or one shared passphrase | No secret in links. Only the addressed wallet can open its copy. |
| Binding signatures | fingerprint read-out | Automatic and not forgeable by the creator/relay; humans skip checks. |
| Approve = join | separate "join" then "approve" | One click; the quorum forms from the first m willing members. |
| Receipt optional | mandatory recipient confirmation | The receipt proves only that the recipient wallet can *recover* the output, not that the output is correctly locked; every signer already verifies the output's script derivation. It was an extra step with little security value; it is still available per payment. |
| m-of-n script, no key sharding | shared-commitment / Pedersen-VSS sharding | See section 9. |

---------------------------------------------------------------------------------------------

## 8. Threat model and attack vectors

Each item: attack → defence → residual risk.

### 8.1 Malicious or compromised relay
- *Read the data*: everything is AES-256-GCM under `K`, which the relay never gets (wrapped
  to member addresses). It sees metadata (sizes, timing, activity).
- *Modify or swap an item*: AEAD with `aad = "<vid>|<key>"`, so a ciphertext moved to another key
  fails to open (tested). Items are write-once; later conflicting writes are refused.
- *Forge protocol messages*: every message is verified in wasm (commitments, DH proofs, partial
  signatures, the proposal against session terms). A forged item fails verification and is ignored.
- *Withhold, delay or delete*: denial of service only. **Residual**: nothing spends without m
  signatures, but a hostile relay can stop payments. Mitigation: run your own relay (section 5);
  funds remain safe on-chain.
- *Serve different member lists to different joiners*: the list comes from the relay at join time.
  A joiner sees the list and their own entry, but a hostile relay could show a different list to
  different people (e.g. swap other members' addresses for its own) and every victim's own check
  would still pass. **Residual (open item, 11.1)**: members should compare the list out-of-band, and
  the fix is to derive the vault id from the parameters (`vid = H(m, n, network, addresses)`) so the
  link itself commits to the list.
- *Learn tokens and squat write-once keys*: the relay sees tokens in request headers. It can write
  junk under a slot's keys first, blocking that slot's honest write. **Residual**: liveness only.

### 8.2 Malicious creator
- *Seat their own key in someone's slot*: impossible; the key needs that slot's address-key `bind`
  signature, verified by all.
- *Add themselves / extra members*: the list is the creator's to define; a joiner sees all
  members and may decline. Inherent to "who is in the group" being decided by someone.
- *Give different sealing keys to different members*: members then cannot read each other, the
  vault stalls. Denial of service, not theft; detectable because items fail to open.
- *Read the vault's metadata*: yes, the creator generated `K`. They cannot spend or see signing keys.
  (Design alternative, rejected for complexity: per-item envelopes so no one holds a long-lived `K`.)

### 8.3 Malicious member
- *Spend alone*: needs m partial signatures against the script's aggregate key.
- *Write in another member's slot*: blocked by per-slot tokens; even if it got through, forged
  protocol messages fail wasm verification.
- *Rogue-key attack on key aggregation*: each key is bound by an enrolment proof of possession, and
  contributions are commit-then-reveal.
- *Nonce reuse / bias*: secret nonces are single-use, held in memory only, and a reload makes the
  round un-finishable rather than resumable.
- *Block progress*: refuse to approve or sign. Any m of n suffices; the quorum is the first m approvers.
- *Squat another member's `keys/to-<n>` before the creator writes it*: possible for a claimed member
  (write-once). Denial of service for that member only. **Residual.**
- *Fill the vault's 600-item budget with junk*: liveness only.

### 8.4 A payment that is not what the approver thinks (blind signing)
- Approver's client recomputes the terms and compares to its own signer's review of the proposal;
  mismatch → refuse. Each signer separately verifies the proposal against the session terms, and the
  recipient output is derived from the recipient address and checked by every signer. The relay or a
  coordinating member cannot redirect funds without every honest signer noticing.
- UI shows recipient, amount and fee before approval. **Residual**: a user who approves without
  reading approves what they read; there is no hardware-wallet style second display.

### 8.5 Replay and cross-context attacks
- Claim signature covers `vid`, slot and token hash. Bind covers `vid`, slot and public key. The
  member message prefix carries the network. Purposes are a closed whitelist. A signature cannot be
  reused for another vault, slot, network or purpose (unit and e2e tested).
- The round context hash binds the session terms and the receipt flag (the latter verified by a
  test), and each message is checked against the session it belongs to, so mixing messages from
  two sessions fails verification. I have not separately enumerated every field of the context.

### 8.6 Browser/device compromise and XSS
- Derived keys exist only in wasm/JS memory while unlocked; secret nonces never persist.
- A script running in the wallet origin can use the wallet, so it can also derive vault keys.
  **Residual**: vault security is bounded by wallet-origin security. Compromise of the seed means
  compromise of every vault the seed belongs to, though funds still need m members.
- CSP / origin allow-listing on the relay reduces cross-site abuse. The site should keep a strict CSP.

### 8.7 Network and phishing
- The invite link has no secret; a stolen or forwarded link only shows a vault id and, for non-members,
  an unusable join page.
- The relay base URL is a client setting, not in the link, so a crafted link cannot redirect a user
  to a hostile relay.
- A phishing site could present a fake wallet. That is the wallet's general problem; vaults add no
  new secret to steal.

### 8.8 Chain-level
- *Spending before the deposit confirms*: the node answers ORPHAN. **Open (11.2)**: the client
  should check confirmation first and say "deposit not on chain yet". RFC-0204 also says a counterparty
  must wait for confirmation before accepting the contract.
- *Double-spend by the funder before confirmation*: the funder can race a conflicting spend until
  the deposit is mined; members should wait for confirmations before treating funds as available.
- *Fees*: the fee is estimated conservatively (1.5×); not yet validated against a live minimum on
  Esmeralda under congestion.

### 8.9 Privacy
- The vault script and the keys inside it are public. Because the keys are per-vault derivations,
  they do not link to any member's address. The vault itself is recognisable (opcode `0xb4`).
- The relay learns member addresses (needed for slot claims). It does not learn amounts or recipients.

### 8.10 Loss and availability
- *Lose m members' wallets*: funds are unspendable. Seed backups are the mitigation; recovery from
  a seed is automatic.
- *Relay data lost* (crash, 90-day idle expiry): the on-chain funds are safe, but deposit records
  (the input blinding factor) live only on the relay. The funder can re-derive their own; other
  members cannot. **Open (11.3)**: local deposit copies and a re-seed tool.
- *No rotation*: replacing a member means sweeping to a new vault, which needs m approvals.

---------------------------------------------------------------------------------------------

## 9. Compliance with RFC-8001 (Multi-party Transactions) and RFC-0204

RFC-8001 (status Implemented, last modified 2026-07-16) is descriptive: it contains **no
MUST/SHOULD/MAY statements** and no protocol steps beyond describing two ways to build multi-party
outputs: a shared **commitment** (blinding factors summed, n-of-n) or a shared **Tari Script**,
deferring script detail to RFC-0204 ("Multi-party considerations"). RFC-0204 lists three options:
(1) an m-of-n script with no sharding of the spending key, (2) m-of-n script plus sharding, and
(3) sharding with a NoOp script.

| Aspect | RFC | This design | Verdict |
|---|---|---|---|
| Multi-party construction | shared commitment or shared script | shared **script** | consistent (option 1 of RFC-0204) |
| Script | `CheckMultiSigVerifyAggregatePubkey(m-n keys, msg)` (RFC-0202) | `CheckMultiSigVerifyAggregatePubKey(m, n, keys, policy_id)` | consistent: same opcode family; the policy id binds the group |
| Spending key sharding | optional (options 2, 3) | none: the blinding factor is known to the funder and shared sealed with members; authority lives in the script | option 1 chosen deliberately |
| m of n at spend time | m parties produce the script input | any m of n | consistent |
| Counterparty waits for confirmation | descriptive caution | **not enforced** (gap 8.8) | open item |
| Aggregate looks like a normal transaction to nodes | stated property | the final transaction passes the consensus validator; the script and keys are visible on-chain | partially: the vault script is recognisable |
| Script offset / offset keys | per-party offset sharding | handled by the transaction assembly and validated by the consensus validator in tests | consistent in effect; not independently audited against the RFC's equations |

Conclusion: nothing in RFC-8001 is violated, because it states no requirements. The design follows
the RFC-0204 "m-of-n script without sharding" option. It diverges from the RFC's n-of-n
shared-commitment illustration on purpose: a shared commitment needs all n parties to spend, which
is the opposite of m-of-n. The honest gaps are the confirmation-wait guard and the lack of an
independent equation-by-equation audit of the offset handling against RFC-0204. We did not read
RFC-0202 (the opcode definition) for this document.

---------------------------------------------------------------------------------------------

## 10. Verification performed

- Rust: 66 library tests plus all integration suites in `tari_l1_wasm` pass, including new suites for
  membership signatures (right/wrong address, purpose, message), key wrapping (only the addressed
  wallet opens it; context-bound; fresh per wrap), derivation (stable per seed+vault, unrelated
  across vaults/wallets, never the spend key), and the optional receipt (a relay stripping or adding
  the flag breaks the round).
- Relay: 12 unit tests (claims, takeover, replay across vault/slot/purpose, write-once, slot
  scoping, receipt tokens, key grammar, limits, expiry).
- End to end (`scripts/vault-e2e.mjs`): 2-of-3, 3-of-5 and 5-of-7 payments through the consensus
  validator; partial payment with change spent by a different pair; cancel; concurrent session
  creation; blind-signing refusal; membership adversarial checks (wrong wallet cannot claim; outsider
  cannot claim; second token refused; others cannot open a wrapped key; forged binding ignored;
  recovery re-derives the same key and token).
- Browser (real UI, local relay, three throwaway wallets): create, join (automatic), proof
  publication, wiped-storage recovery, Ready state.

Not verified

- A payment through the new UI end to end (deposit scanning, request, approvals, broadcast on a real
  node). The headless test covers the logic; the UI path for payments was exercised before the
  membership redesign, not after.
- Mainnet sends with the rebuilt wasm (it is shared by every send).
- Joining from a second device with a restored seed.
- Behaviour under live fee minimums; a hostile relay under load; an external audit.

---------------------------------------------------------------------------------------------

## 11. Open items (ordered by importance)

1. **Commit the member list into the vault id** (`vid = H(params ‖ addresses)`) so a relay cannot
   show different lists to different joiners (8.1).
2. **Check deposit confirmation before publishing**, with a clear message (8.8).
3. **Local deposit copies and a relay re-seed/export tool**, so relay loss never strands non-funder
   members (8.10).
4. Independent review of the offset/aggregation handling against RFC-0204/0202 and of the new
   Rust primitives (`signVaultMember`, `vaultWrapSecret`, `vaultUnwrapSecret`, derivations).
5. Per-item envelopes (no long-lived `K` known to the creator) if metadata confidentiality against
   the creator matters.
6. Rotation / member replacement flow.
7. Live mainnet validation before enabling mainnet.

---------------------------------------------------------------------------------------------

## 12. Operations

- Relay: systemd `vault-relay.service` on racknerd, `127.0.0.1:8091`, nginx `/api/vault/`. Needs
  `VAULT_WASM_PKG=/opt/vault-relay/wasm` (nodejs build of `tari_l1_wasm`; a systemd drop-in sets it).
  `CORS_ORIGINS` is an exact allow-list.
- Site: `/var/www/universe-tari-mw` on racknerd (nginx). Backups taken before each deploy
  (`*.bak-<timestamp>`); rollback is restoring the backup directory and, for the relay,
  `/opt/vault-relay.bak-<timestamp>` plus removing the drop-in.
- Vaults created before the membership redesign (old per-slot-token format) are not compatible with
  the new client; they were Esmeralda test vaults.
