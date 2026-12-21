# Shared m-of-n vaults for the Tari L1 wallet

Design, cryptography and threat model

Status: running on Esmeralda only. Rust/wasm: `chironbuilds/tari-l1-wasm`, branch `vault-hardening` (PR #4, which carries the commits from PR #3). Wallet and relay: `chironbuilds/tari-l1-wallet-ui`, branch `vault-esmeralda`.

## 0. Summary

A vault is a Tari L1 output locked by one script, `CheckMultiSigVerifyAggregatePubKey(m, n, keys, policy_id)`, with 2 <= m <= n <= 12. Spending it takes m of the n members. The members run a short commit/reveal/sign round that produces an ordinary Tari transaction (one input, one recipient output, optionally one change output back to the vault). The base node sees a normal transaction and validates it with the normal rules.

Members are identified by their wallet address. Nobody is given a secret by anyone else: each wallet derives its vault signing key and its relay credential from its own seed, and the relay's encryption key is delivered to each member encrypted to that member's address. A relay (plain HTTP mailbox) carries the messages. It is not trusted for anything except delivery.

If you only have time to review a few things, review these:

1. The script and policy construction, and the plain-sum key aggregation (section 3).
2. `verify_proposal`, which is what stops a signer approving a transaction it has not checked (section 4).
3. The two new Rust primitives that tie membership to an address key: `signVaultMember` / `verifyVaultMember` and `vaultWrapSecret` / `vaultUnwrapSecret`, plus the seed derivations (section 5).
4. The list of things that are not done (section 11).

![Architecture and trust boundaries](img/architecture.svg)

## 1. Scope

What it does: group custody of XTM on Esmeralda, any amount per payment, change returns to the vault, any m of n can sign, a member can restore their place from the wallet seed alone.

What it does not do: mainnet (the UI is limited to Esmeralda), changing the member set of an existing vault, moving funds directly from one vault to another (a sweep always pays an address, so migrating means paying out and re-depositing), hiding that a vault is a vault, or protecting a member whose wallet seed is stolen. It also does not yet stop a single member from obstructing payments (section 9, "Griefing by cancelling or stalling").

## 2. Assumptions

We assume the following, and everything in section 9 is judged against them.

- The member's browser and wasm are honest while the wallet is unlocked. A script running in the wallet origin can do whatever the wallet can do.
- The relay, the network between the member and the relay, and the other members are all potentially hostile.
- Discrete log is hard in the Ristretto group, Blake2b and SHA-2 behave as random oracles for the purposes used here, and AES-GCM with random 96-bit IVs is used within its limits (a vault holds at most 600 items, far below any birthday bound).
- The base node enforces consensus honestly. We rely on Tari's own validation for everything on chain.
- Tari's `CheckMultiSigVerifyAggregatePubKey` opcode behaves as implemented in `tari_script`. We have not re-audited it; the round code only checks that executing the script on the gate signatures yields the quorum key.

## 3. On-chain construction

### 3.1 Policy and script

A policy is (network, m, n, keys). The keys must be strictly ascending as bytes. The policy id is

    policy_id = Blake2b-256("outruna-tari-vault-policy-v1:" | network | ":" | m | ":" | n | ":" | key_1 | ":" | ... | ":" | key_n)

with keys as hex. `VaultPolicy::enroll` accepts a policy only if:

- 2 <= m <= n <= 12 and the keys are strictly ascending;
- every member supplied a Schnorr proof of possession of their key over `policy_id`, with a non-identity nonce and a non-identity key;
- every one of the C(n, m) subsets sums to a non-identity key. (The code walks all 2^n bit masks, which is at most 4096 for n = 12.)

The output script is a single opcode:

    CheckMultiSigVerifyAggregatePubKey(m, n, [key_1 .. key_n], msg = policy_id)

`matches_output` requires the input's script to equal this script exactly, so a signer will not sign for an output that merely looks similar.

### 3.2 Key aggregation

The quorum key is the plain sum of the m member keys, `K_S = P_a + P_b + ... `. There are no MuSig2-style coefficients. What replaces them:

- proof of possession of every key over the same message (`policy_id`), checked at enrolment;
- the all-subsets non-identity check;
- commit-then-reveal for every per-round nonce and offset (section 4), so no signer chooses a contribution after seeing another's.

The honest-majority question a reviewer should ask is whether PoP plus commit-reveal is enough here. Our argument is that the quorum is fixed before the round starts, every key is public and proven at enrolment, and the nonces are committed before they are revealed. We have not written this up as a reduction.

### 3.3 The sweep transaction

![Anatomy of a vault sweep transaction](img/transaction.svg)

The transaction built by `VaultRound::build_proposal` has:

- one input: the vault UTXO, built with `new_with_output_hash` and `add_output_data`, so it carries the full output (not compact);
- one recipient output: a one-sided stealth output to the recipient's address, with a `PushPubkey` script on the stealth key, a Tari range proof, encrypted data holding the amount, mask and payment id, no covenant and a zero minimum value promise;
- optionally one change output locked to the same vault script, with its mask carried in the session so any quorum can spend it later;
- one kernel carrying the fee. The kernel excess is `sum(output masks) - input_mask - kernel_offset`, and it is signed by the assembler. Every blinding factor in it is known to the group (the input mask is shared, the output mask is derived from a point everyone in the round sees). The kernel therefore gives no spending authority, and it is not meant to: spending authority is the script.

Where the authority actually is:

- The input's `input_data` is the stack of m gate signatures, each a `CheckSigSchnorr` signature by a member over the constant message `policy_id`. Executing the script on that stack must return `K_S`.
- The input's `script_signature` is a `ComAndPubSignature`. Its public-key part is the sum of the m signers' partial Schnorr signatures under `K_S`. Its commitment part is made by the assembler, who knows the input value, input mask and the session nonces. The challenge binds the script, the stack, `K_S`, the input commitment and the aggregate nonce.
- The recipient output's `metadata_signature` is built the same way, with the signers' sender-offset secrets as keys.
- `script_offset = sum_i (k_i - o_i) - o_change`, where `k_i` is member i's key and `o_i` is the sender-offset secret that member contributed. Consensus checks `script_offset * G = K_S - sum(sender_offset_public_keys)` as it does for any transaction.

One property worth checking: the gate signatures are over a constant message, so they are not bound to a particular transaction. That is what the opcode takes. After a spend they sit on chain in the input's stack, so they are public. They are not useful on their own, because the script signature needs the aggregate secret `sum(k_i)`, which needs m members, and its challenge covers the stack, the input commitment and a fresh nonce. We think this is sound but it is the kind of thing a second pair of eyes should confirm.

### 3.4 Limits the signers enforce

- fee <= 1,000,000 micro-XTM (1 XTM) and fee <= amount. The sweep spends the whole input, so an unchecked fee would let a coordinator burn the vault to miners;
- amount > 0, no overflow in amount + fee + change;
- the recipient address must be valid on the vault's network;
- the input mask must open the input commitment to `amount + fee + change`.

## 4. The signing round

![Payment sequence](img/payment.svg)

A payment starts as a request that anyone in the vault can create. Approving the request is joining it, and the first m approvers form the quorum. The session (`sweep/<pid>/meta`) is written once, so concurrent creators cannot produce two sessions. Before approving, the member's client recomputes the request's terms and compares them to what its own signer would review (recipient, amount, fee). A mismatch throws and nothing is signed.

The round, per signer i in the quorum:

1. Commit. The signer draws three secret scalars (sender offset `o_i`, script nonce, metadata nonce) and builds a reveal: the three public points, the DH share `o_i * V` for the recipient's public view key `V`, and a Chaum-Pedersen style proof that the share uses the same `o_i` as the offset point (`RecipientDhProof`, SHA-512 challenge bound to the round context). It publishes `H(reveal)` signed with its member key.
2. Reveal. Only after all m commitments verify does the signer publish its reveal. Everyone checks each reveal against its commitment and each DH proof, requires every point to be non-identity and pairwise distinct, and requires the sums of offsets and nonces to be non-identity, with the script and metadata nonce sums different from each other.
3. Propose. The assembler computes `dh = sum(dh_share_i)` and `offset = sum(sender_offset_i)`, derives the recipient output mask and encryption key from `dh`, and builds the unsigned transaction.
4. Gate. `verify_proposal` (below) must pass. Then the signer publishes `CheckSig(policy_id)`.
5. Partial. Only when all m gates are present does the signer release its partial: an approval signature over the exact script and metadata challenges, a partial script signature, a partial metadata signature and `k_i - o_i`. The challenges are computed from the gates, so a partial cannot be produced before every member has approved.
6. Finalise. Any member sums the partials into the script signature, the metadata signature and the script offset, runs `validate_final` (Tari's `TransactionInternalConsistencyValidator`, which checks the transaction's internal consistency, not its position in the chain), and submits it.

`verify_proposal`, which each signer runs on its own, rebuilds what it can and refuses on any difference:

- the commitments and reveals are consistent and the DH proofs verify;
- the output's `sender_offset_public_key` equals the sum of the revealed offsets;
- the recipient output decrypts under the key derived from `dh` to exactly `(amount, mask, payment id)`, and its commitment is `amount*H + mask*G`;
- the output's script is the `PushPubkey` for the stealth key derived from the recipient's spend key;
- the input matches the policy script, opens to the expected value, and the change output (if any) is locked to the vault script and opens as agreed;
- the fee and the totals are within the limits in 3.4;
- a recipient receipt is present, unless the round waived it (see below).

The round context, which every signature in the round binds, is

    Blake2b-256("outruna-vault-round-v1:" | policy_id | quorum | attempt | input_hash | recipient | amount | fee | input_mask_commitment | output_mask_commitment | change)

with a `-norcpt` variant when the receipt is waived.

The recipient receipt is optional. It only shows that the recipient's wallet can recover the output; it says nothing about whether the output is locked correctly, which every signer already checks. We made it off by default to remove a step, and put the choice into the context hash so a relay cannot add or remove it mid-round.

Cancel is a write of `sweep/<pid>/cancel`. The relay accepts it from any member token, the client ignores it once the final transaction exists, and nothing else restricts it. That is too permissive, see section 9.

Secret nonces and offsets exist only in the signer's wasm memory. A page reload loses them and the round cannot resume. The UI offers "Start this payment again", which cancels and re-creates the request with the same terms.

![Payment states](img/states.svg)

## 5. Membership and key management

![Key hierarchy](img/keys.svg)

### 5.1 Derivations

Everything below comes from the wallet's spend key `s` and public values.

    k_vault = from_uniform_bytes( Blake2b-512( "outruna-vault-signer-v1"      | network | s | vault_id ) )
    token   = from_uniform_bytes( Blake2b-512( "outruna-vault-relay-token-v1" | network | s | vault_id ) )

`vault_id` is the lowercase hex string. The vault signing key `k_vault` is what appears, as a public key, in the script. It is not the address key and it is different in every vault, so the vaults of one person are not linked on chain, and a bug in the multi-party code cannot be used to sign with the key that controls the wallet.

The cost is that the seed determines every vault key. We accept that because the same seed already controls the member's other funds, and in exchange a member who clears their browser or moves device recovers their place by opening the vault link with the same wallet.

### 5.2 Member signatures

A member signs with the wallet spend key over

    "outruna-vault-member-v1:" | network_byte | ":" | purpose | ":" | message

`purpose` is `item` or `bind`, nothing else (the Rust function returns an error for any other value, including the recipient-receipt format). The message must be non-empty ASCII of at most 1024 bytes. `verifyVaultMember(address, purpose, message, nonce, signature)` checks it against an address and returns false, not an error, for a bad nonce or signature.

Two messages are signed in practice:

- the claim, `claim:<vid>:<slot>:<SHA-256(token)>`, to take a relay slot;
- the binding, `bind:<vid>:<slot>:<member vault public key>`, to put a vault key in a slot.

### 5.3 Delivering the sealing key

The creator makes a random 256-bit AES key `K` and wraps it for every member, themselves included:

    e random scalar, E = e*G
    shared = Blake2b-256( "outruna-vault-wrap-v1:" | ctx | ":" | compress(e * A_i) )     ctx = "vault:<vid>:to:<slot>"
    item   = { E, AES-256-GCM(key = shared, aad = "<vid>|keys/to-<slot>", {k: K}) }

The member computes `s * E` (equal to `e * A_i`) and the same `shared`. `A_i` is the member's public spend key from their address. A fresh `e` is used for every item. The KDF input is the DH point and the context string; it does not include `E` or `A_i`. That is fine for a one-shot wrap with a fresh `e`, but a reviewer may prefer them in the hash.

### 5.4 Creating and joining

![Vault creation and joining](img/setup.svg)

The creator lists the members' addresses. The relay stores them in order, and each slot index is the member's identity inside the vault. A joiner finds their slot by comparing spend public keys, not address strings, so differences in address encoding do not matter. A key is accepted into a slot only if the slot's own address signed a `bind` message for it, and every client checks this. So the creator cannot seat a key of their own choosing in someone else's slot, and neither can the relay.

When all n verified keys are present each member publishes its enrolment proof, and when all proofs verify the policy is fixed and the script is determined.

## 6. The relay

The relay stores, per vault: the member addresses, the SHA-256 of each claimed slot token, and a map of key to opaque string. It does not store keys, plaintext or session state.

| Request | Authorisation |
|---|---|
| `POST /create` | none, 20 per hour per IP; the addresses must be unique, correctly shaped and accepted by the wasm |
| `POST /<vid>/claim` | address-key signature over the claim, verified by the wasm; write-once per slot; the same token can claim again |
| `GET /<vid>/meta`, `GET .../item`, `GET .../items` | knowing the 256-bit vault id |
| `PUT /<vid>/item/<key>` | a token whose hash matches a claimed slot; keys under `slot<i>` need slot i's token; `r/<sid>/...` needs that sweep's receipt token; write-once |

Limits: 64 KB per item, 600 items and 6 MB per vault, 120 writes and 900 reads per minute per client, 90 days idle expiry, an exact origin allow-list.

Items are `AES-256-GCM(K, iv = 12 random bytes, aad = "<vid>|<key>")`, so a ciphertext copied to a different key fails to open. Everything the relay serves is verified by the clients again, so the relay can withhold or delay a message but cannot make a member accept a bad one.

The relay needs the nodejs build of `tari_l1_wasm` (`VAULT_WASM_PKG`) only to verify claims. Anyone can run one.

## 7. Cryptography inventory

| Purpose | Primitive | Where |
|---|---|---|
| Group | Ristretto255 (`tari_crypto`) | everywhere |
| Amount hiding | Pedersen commitments, `v*H + r*G` | Tari outputs |
| Range proof | Tari's range proof via the key manager, `construct_range_proof` | recipient and change outputs |
| Script authorisation | Schnorr: `CheckSigSchnorr` gate signatures, summed partial Schnorr signatures into a `ComAndPubSignature` | input script signature |
| Output metadata | partial Schnorr signatures into a `ComAndPubSignature` | recipient output |
| Kernel | Schnorr over the kernel challenge, by the assembler | kernel |
| Message signatures | Tari `WalletMessageSchnorrSignature` | commitments, approvals, enrolment proofs, receipts, member `item`/`bind` messages |
| Recipient DH | Chaum-Pedersen equality of discrete logs on (G, V), SHA-512 challenge | `RecipientDhProof` |
| Stealth output | Tari one-sided stealth derivation: mask and encryption key from the shared point, script key from the recipient spend key | `build_proposal`, `verify_proposal` |
| Output payload | Tari `EncryptedData` AEAD | recipient and change outputs |
| Policy id, round context, commitments, wrap KDF | Blake2b-256 | `vault.rs`, `round.rs`, `wallet.rs` |
| Key derivations | Blake2b-512, then `from_uniform_bytes` | `derive_vault_scalar` |
| Wrap key agreement | ECDH on Ristretto | `vaultWrapSecret`, `vaultUnwrapSecret` |
| Item sealing | AES-256-GCM, 96-bit random IV, aad = `vid|key` (WebCrypto) | `crypto.ts` |
| Relay token check | SHA-256 | relay, `crypto.ts` |
| Randomness | OS CSPRNG (`rand`, wasm `getrandom`; WebCrypto `getRandomValues`) | nonces, offsets, `K`, `e`, IVs, vault ids |
| Transport | TLS to the relay, terminated at nginx | |

Argon2id is not used by vaults. (The wallet's own PIN lock uses it; the earlier vault passphrase that also used it was removed.)

## 8. What each party can see and do

| Party | Sees | Can do | Cannot do |
|---|---|---|---|
| Relay operator | addresses, token hashes, ciphertext, sizes, timing | delay, drop or delete messages; write junk under a key before its owner | read amounts or recipients, forge a signature, seat a key, spend |
| Creator | `K`, so every term of every payment, and the list they chose | choose the members; hand different members different `K` (splits the vault) | spend alone, replace another member's key, see any signing key |
| Member | `K`, all public keys, all messages | approve, refuse, cancel | spend with fewer than m, write in another slot |
| Chain observer | the vault script and its keys | recognise a vault | link a vault key to a wallet address |

## 9. Attacks considered

Each paragraph says what the attacker tries, what stops them, and what is left.

**Relay reads the data.** Items are sealed under `K`, which the relay never receives. It sees addresses, sizes, timing and activity.

**Relay alters, moves or forges a message.** Moving a ciphertext to another key fails because the key is in the AEAD aad. Writes are once-only. Protocol messages are verified in the wasm (commitment signatures, DH proofs, the proposal, gate and partial signatures), so a forged one is ignored. Nothing left except that a hostile relay can stop a payment from completing.

**Relay shows different member lists to different joiners.** The list comes from the relay when someone joins. A joiner checks that their own address is on it, but a hostile relay could swap the other members for its own and every victim's own check would still pass. This is not fixed. The fix is to derive the vault id from the parameters, `vid = H(m, n, network, addresses)`, so the link commits to the list. Until then, members should compare the list out of band.

**Relay or creator seats a key in someone's slot.** Not possible without that slot's address key signing the binding. This is tested.

**A member writes into another member's slot.** The relay requires the slot's token, and even if it did not, the forged content would fail verification in the wasm.

**Rogue-key attack on the aggregate.** Addressed by proof of possession over a common message, the all-subsets non-identity check and commit-before-reveal. See 3.2 for the argument and its limits.

**Nonce reuse or bias.** Nonces are fresh per round, held only in memory, never persisted, and committed before they are revealed. A reload makes the round unfinishable rather than resumable.

**A payment that is not what the approver sees.** Each approver's client compares the request to the signer's own review, and each signer's `verify_proposal` rebuilds the recipient output and checks the totals. A coordinator or relay cannot redirect funds without every honest signer noticing. There is no second trusted display; a user who approves without reading approves what was shown.

**Coordinator burns the vault in fees.** Capped at 1 XTM and at the payment amount, checked by every signer.

**Replay of a member signature across vaults, slots, networks or purposes.** The claim covers vid, slot and token hash. The binding covers vid, slot and public key. The member message carries the network byte and a closed list of purposes. A receipt cannot be used as a member message or the reverse.

**Replay of gate signatures.** See 3.3. They are public after a spend and not enough by themselves.

**A member with a stolen browser session or script injection.** The wallet origin has the keys while unlocked. If the seed is stolen the attacker can derive every vault key the seed belongs to, though a spend still needs m members. Vault security is bounded by the security of the wallet origin. The relay runs an exact CORS allow-list, and the site should keep a strict CSP.

**A crafted link.** The invite link holds only a vault id, so it carries no secret to steal. The relay URL is a local setting and is not in the link, so a link cannot redirect a user to a hostile relay.

**Griefing by cancelling or stalling.** One member who wants to obstruct the others can do it today, and it is the weakest part of the design. They can:

- cancel every unfinished payment. The cancel key has no slot in its name, so the relay accepts it from any member, and the `by` field inside it is sealed and unauthenticated. It only stops mattering once the final transaction is assembled, so a script that watches the vault and cancels each new attempt before the last partial arrives wins every race;
- get into the quorum and then do nothing. The quorum is the first m approvers and approving is open to every member, so an obstructing member only has to approve first and then never commit, and the round dies. "Start this payment again" repeats the same rules and they can do it again;
- spam requests, which uses up the vault's 600-item relay budget.

It is liveness only. No funds are exposed and nothing can be spent without m signatures. The script does not tie the obstructing member in: any m of the other n-1 keys can sign. The block is in the coordination layer, which means it can be fixed without touching the chain. It also hits the exit path: moving funds out for a new set of signatories is itself a payment, so the same member can cancel that too. And because a sweep pays an address rather than a vault script, re-vaulting is two steps (pay out, then deposit into the new vault), with the funds in one person's wallet in between.

What we would change:

1. The requester names the quorum when creating the request. The lower-level `createSweep` already takes an explicit quorum, but the request flow does not expose it. An obstructing member who is not named cannot join, stall or cancel.
2. Write cancel under `sweep/<pid>/slot<i>/cancel`, so the relay enforces who wrote it, and have clients honour a cancel only from the requester or a member of that session's quorum.
3. Let the requester restart with a different quorum, excluding whoever stalled.
4. Add a way to move a vault's contents straight into a new vault, so retiring a member is one payment.

Until then the realistic defence is social: if one member is obstructing, the others cannot force a payment through. If more than n-m members obstruct, nothing can be done by design.

**Squatting.** A claimed member can write a junk `keys/to-<n>` before the creator does, or fill a vault's 600-item budget. This only stalls. The creator can notice and start a new vault.

**Spending before the deposit is mined.** The node answers ORPHAN. The client does not yet check confirmation first. RFC-0204 also says the counterparty must wait for confirmation. A funder could also try to double-spend a deposit before it confirms, so members should wait before relying on funds.

**Losing the relay's data.** The funds stay on chain, but the deposit record (the input mask) lives only on the relay. The funder can re-derive their own; other members cannot. Not fixed. The relay also drops a vault after 90 idle days.

**Losing m members.** Funds are unspendable. Restoring from a seed is automatic, so this takes losing m seeds.

**Privacy.** The script and its keys are public and recognisable by the `0xb4` opcode, but the keys are per-vault derivations, so they do not link to addresses. The relay learns member addresses, not amounts.

## 10. Relation to RFC-8001 and RFC-0204

RFC-8001 is descriptive. It contains no MUST, SHOULD or MAY, and no protocol steps. It says a multi-party UTXO can be built either with a shared commitment (blinding factors summed, so all n are needed) or with a shared Tari Script, and points to RFC-0204 for the script details.

RFC-0204 ("Multi-party considerations") lists three options: an m-of-n script with no sharding of the spending key, an m-of-n script with sharding, or sharding with a NoOp script. We use the first. The opcode is the one RFC-0204 names, `CheckMultiSigVerifyAggregatePubkey`. We did not shard the blinding factor: it is known to the funder and shared sealed with the members, and the spending authority is entirely in the script key.

What we did not do, or have not checked:

- RFC-0204 says the counterparty must wait until the transaction is confirmed before accepting the contract. We do not enforce a confirmation wait before a sweep.
- We have not checked our script-offset handling against the RFC's equations line by line. It is accepted by the consensus internal-consistency validator in every test.
- We did not read RFC-0202 (the opcode definition) for this document.

## 11. Not done, in rough order of importance

1. Stop a single member obstructing payments: requester-chosen quorum, authenticated cancel, restart with a different quorum, direct vault-to-vault migration (section 9, "Griefing by cancelling or stalling").
2. Bind the member list into the vault id (see section 9).
3. Check that the deposit is confirmed before publishing a payment, and report it clearly.
4. Keep local copies of deposit records and add a way to re-seed a new relay, so losing the relay cannot strand members.
5. A review of: the plain-sum aggregation argument (3.2), the constant-message gate signatures (3.3), the wrap KDF input (5.3), and the three new primitives in `wallet.rs`.
6. Validate the fee estimate against live minimum fees under load.
7. Test a mainnet send with the rebuilt wasm (the wasm is shared with ordinary sends).
8. Member replacement without moving funds (not possible with a fixed script; migration is the way).
9. If metadata confidentiality against the creator matters: per-item keys instead of one long-lived `K`.

## 12. Testing

Rust: 66 unit tests in `tari_l1_wasm` pass, plus the integration suites. New ones cover the member signatures (wrong address, purpose, message), key wrapping (only the addressed wallet opens it, bound to context, fresh per wrap), the derivations (stable per seed and vault, unrelated across vaults and wallets, not the spend key) and the waived receipt (a relay stripping or adding the flag breaks the round).

Relay: 12 unit tests covering claims (wrong signer, takeover, replay across vault, slot and purpose), write-once, slot scoping, receipt tokens, key grammar, limits and expiry.

End to end, `scripts/vault-e2e.mjs`, against a real relay process and the real wasm: 2-of-3, 3-of-5 and 5-of-7 payments, each run through the consensus internal-consistency validator; a partial payment whose change is spent by a different pair; cancel; concurrent session creation; refusal of a payment that differs from its request; and the membership attacks listed in section 9.

In a browser, with three throwaway wallets on separate origins and a local relay: creating a vault, automatic joining, enrolment, recovery after wiping browser storage, and the Ready screen.

Not tested: a payment through the UI after the membership change (the headless test covers the logic), a mainnet send, joining from a second device, a hostile relay under load, and anything by an outside reviewer.

## 13. Where the code is

| Thing | Location |
|---|---|
| Policy, script, quorum key, DH proof | `tari-l1-wasm/src/vault.rs` |
| Round: commit, reveal, approve, sign, context | `src/vault/round.rs` |
| Proposal, `verify_proposal`, challenges, finalise, validate | `src/vault/round/sweep.rs` |
| wasm bindings (signer, assembler) | `src/vault/wasm.rs` |
| Member signatures, wrap/unwrap, derivations | `src/wallet.rs` (end of file) |
| Protocol driver | `src/lib/vault/flow.ts` |
| Claim, key delivery, binding | `src/lib/vault/membership.ts` |
| Relay client and AES-GCM | `src/lib/vault/relay.ts`, `crypto.ts` |
| Relay | `server/vault-relay.js` |
| Diagrams | `scripts/vault-diagrams.mjs` (writes `docs/img/*.svg`) |
