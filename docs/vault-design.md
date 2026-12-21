# Shared m-of-n vaults for the Tari L1 wallet

Design, cryptography and threat model

Status: running on Esmeralda only. Rust/wasm: `chironbuilds/tari-l1-wasm`, branch `vault-hardening` (PR #4, which carries the commits from PR #3). Wallet and relay: `chironbuilds/tari-l1-wallet-ui`, branch `vault-esmeralda`.

## 0. Summary

A vault is a Tari L1 output locked by one script, `CheckMultiSigVerifyAggregatePubKey(m, n, keys, policy_id)`, with 2 <= m <= n <= 12. Spending it takes m of the n members. The members run a short commit/reveal/sign round that produces an ordinary Tari transaction (one input, one recipient output, optionally one change output back to the vault). The base node sees a normal transaction and validates it with the normal rules.

Members are identified by their wallet address. Nobody is given a secret by anyone else: each wallet derives its vault signing key and its relay credential from its own seed, and the relay's encryption key is delivered to each member encrypted to that member's address. A relay (plain HTTP mailbox) carries the messages. It is not trusted for anything except delivery. Section 14 proposes an alternate design in which an Ootle contract replaces the relay, so that no operator is trusted for delivery or ordering either.

If you only have time to review a few things, review these:

1. The script and policy construction, and the plain-sum key aggregation (section 3).
2. `verify_proposal`, which is what stops a signer approving a transaction it has not checked (section 4).
3. The two new Rust primitives that tie membership to an address key: `signVaultMember` / `verifyVaultMember` and `vaultWrapSecret` / `vaultUnwrapSecret`, plus the seed derivations (section 5).
4. The list of things that are not done (section 11).

![Architecture and trust boundaries](img/architecture.svg)

### 0.1 How the multisig works

Each member i has a signing key k_i for this vault, derived from their wallet seed and never sent anywhere. Its public key is P_i = k_i * G. The vault is one output on L1 locked by a script that lists all n public keys and the threshold m. To spend it, any m of the n members cooperate. The other n - m do nothing.

![How one spend is signed](img/multisig.svg)

**The lock.** The script is `CheckMultiSigVerifyAggregatePubKey(m, n, [P_1 ... P_n], policy_id)`. The input supplies m signatures, one per signer, each by a listed key over `policy_id`. Running the script checks them and leaves the sum of the m signers' keys, K_S, as the key the spend is authorised under.

**The authorisation.** L1 also requires a signature under K_S on the input itself (the input's `script_signature`). Nobody knows the private key behind K_S, because each k_i lives in a different wallet. So the signers build the signature together, the way a Schnorr signature is built:

1. Each signer picks a secret nonce r_i and publishes R_i = r_i * G.
2. Everyone adds R = R_a + R_b + ... and computes the same challenge e, a hash over the script, the stack, K_S, the input commitment and R.
3. Each signer returns s_i = r_i + e * k_i. The nonce hides k_i, so nobody learns another member's key.
4. The sum s = s_a + s_b + ... satisfies s * G = R + e * K_S. That is exactly the equation the base node checks. With one signer missing the sum is not a signature under K_S and the check fails.

**Why a plain sum of keys needs defences.** Adding keys without weights lets a member who chooses their key last pick P_c = P* - P_a - P_b, so that the sum is a key P* that only they control. We stop that in three ways. Every member proves possession of their key at enrolment by signing `policy_id`, which already commits to all the keys. Every m-subset of the keys must sum to a non-identity point. And nonces are committed before they are revealed, so nobody picks R_i after seeing the others'. We have not analysed many signing sessions running in parallel under one key. The client runs one active round per signer at a time.

**The balance rule.** The transaction must also balance without revealing amounts, and it must be tied to the script key. Tari does this with offsets. Each signer picks a secret offset o_i with public part O_i = o_i * G and contributes the share (k_i - o_i). The node checks `script_offset * G = K_S - (sum of the O_i)`, where script_offset is the sum of the shares (minus the change output's offset). The signers only compute their parts of Tari's standard rule.

**A 2-of-3 spend, end to end.** Members a and b sign and c does nothing. a and b each commit to their nonces and offsets, then reveal them. The transaction is built and each of them checks it (recipient, amount, fee, change) before releasing anything. Each publishes a gate signature approving that exact transaction and then returns their shares. One member adds the shares, attaches the part that needs the input's mask (section 3.3), checks the result with Tari's own validator, and submits it. Sections 3 and 4 give the exact objects and checks. Sections 5 to 8 cover how members are identified, what the relay does, and what each party can see.

## 1. Scope

What it does: group custody of XTM on Esmeralda, any amount per payment, change returns to the vault, any m of n can sign, a member can restore their place from the wallet seed alone.

What it does not do: mainnet (the UI is limited to Esmeralda), changing the member set of an existing vault, moving funds directly from one vault to another (a sweep always pays an address, so migrating means paying out and re-depositing), hiding that a vault is a vault, or protecting a member whose wallet seed is stolen. A single member can still delay a payment by one attempt at a time (section 9, "Obstruction by one member"); they cannot stop it.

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

with keys as hex. A policy may also carry an audit public key; then the string starts `outruna-tari-vault-policy-v2:` and ends `:audit:<A>` (section 15.2). Without one the id is exactly the v1 string. `VaultPolicy::enroll` accepts a policy only if:

- 2 <= m <= n <= 12 and the keys are strictly ascending;
- every member supplied a Schnorr proof of possession of their key over `policy_id`, with a non-identity nonce and a non-identity key;
- every m-element subset of the keys sums to a non-identity key. (The code walks all 2^n bit masks and tests the ones with exactly m bits set: at most 4096 masks for n = 12.)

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

A payment starts as a request (`pay/<pid>/terms`) that any member can create. It names a deposit, a recipient, an amount and a fee, and optionally a list of excluded slots. Approving the request means writing `pay/<pid>/join/slot<i>`. The quorum is the first m non-excluded members to do so, ordered by the relay's own arrival time for those items. The time inside the item is ignored, because a member could otherwise write 0 and always come first. Ties break by slot number.

Any member's client may write the session (`sweep/<pid>/meta`) once m members have joined, and it is write-once, so concurrent writers produce one session. Because any member can write it, every client checks that the session's quorum is exactly the first m joiners and that it spends the deposit the request named. A session that fails the check is treated as nonexistent, and the request is shown as cancelled. Before approving, the member's client recomputes the request's terms and compares them to what its own signer would review (recipient, amount, fee). A mismatch throws and nothing is signed.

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

Cancel is a write of `sweep/<pid>/slot<i>/cancel`. The slot is in the key, so the relay only accepts it from slot i's own token, and it refuses the old form without a slot. A client counts a cancel only if it comes from the member who made the request, or from a member of that session's quorum. It also ignores a cancel once the final transaction exists. That check is client-side: the relay cannot tell what is final, because it cannot read items.

A member can be left out of a payment. The request carries `exclude`, a list of slots, and their joins are ignored by every client. "Start this payment again" cancels the current attempt and creates a new request with the same terms that excludes the quorum members who had not done the step the round was waiting on (`stalledSlots`). It is refused if fewer than m members would remain.

Secret nonces and offsets exist only in the signer's wasm memory. A page reload loses them and the round cannot resume. The UI offers "Start this payment again" (above).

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

## 6. Transport

The members exchange the messages of section 4 through a relay, a small HTTP mailbox. It is not trusted for anything except delivery. Every item is sealed with an AES-256-GCM key the relay never sees, and every client re-verifies everything it reads, so the relay can delay or drop a message but cannot forge one, read an amount or move funds. It does three things for the protocol: it lets slot i be written only by member i (a token the member derives from their seed and claims with an address-key signature), it makes every write once-only, and its arrival time decides who joined a payment first. The request, limits and authorisation table are in Appendix A. The relay is the one centralised component. Section 14 proposes replacing it with an Ootle contract.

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
| Member | `K`, all public keys, all messages | approve, refuse, cancel a payment they requested or sign, stall a payment they sign | spend with fewer than m, write in another slot, cancel someone else's payment they are not signing |
| Chain observer | the vault script and its keys | recognise a vault | link a vault key to a wallet address |

## 9. Attacks considered

Each paragraph says what the attacker tries, what stops them, and what is left.

**Rogue-key attack on the aggregate.** Addressed by proof of possession over a common message, the all-subsets non-identity check and commit-before-reveal. See 3.2 for the argument and its limits.

**Nonce reuse or bias.** Nonces are fresh per round, held only in memory, never persisted, and committed before they are revealed. A reload makes the round unfinishable rather than resumable.

**A payment that is not what the approver sees.** Each approver's client compares the request to the signer's own review, and each signer's `verify_proposal` rebuilds the recipient output and checks the totals. A coordinator or relay cannot redirect funds without every honest signer noticing. There is no second trusted display; a user who approves without reading approves what was shown.

**Coordinator burns the vault in fees.** Capped at 1 XTM and at the payment amount, checked by every signer.

**Replay of a member signature across vaults, slots, networks or purposes.** The claim covers vid, slot and token hash. The binding covers vid, slot and public key. The member message carries the network byte and a closed list of purposes. A receipt cannot be used as a member message or the reverse.

**Replay of gate signatures.** See 3.3. They are public after a spend and not enough by themselves.

**A member with a stolen browser session or script injection.** The wallet origin has the keys while unlocked. If the seed is stolen the attacker can derive every vault key the seed belongs to, though a spend still needs m members. Vault security is bounded by the security of the wallet origin. The relay runs an exact CORS allow-list, and the site should keep a strict CSP.

**A crafted link.** The invite link holds only a vault id, so it carries no secret to steal. The relay URL is a local setting and is not in the link, so a link cannot redirect a user to a hostile relay.

**Obstruction by one member.** This was the weakest part of the first version, so we list what an obstructing member could do then and what they can do now.

Before the change:

- cancel any payment, because the cancel key carried no slot and the relay accepted it from any member;
- come first in every quorum by writing a join time of 0, then never commit;
- write a session with a quorum of their choosing, which the others accepted;
- repeat all of this after "Start this payment again".

Now:

- an outsider's cancel is not counted. Only the requester or a member of that session's quorum can cancel (tested, including a hand-written cancel under the outsider's own slot);
- join order is the relay's clock, and a forged time changes nothing (tested);
- a session whose quorum is not the first m joiners is rejected (tested with a session copied from another payment);
- a member who joins and then does nothing is named by `stalledSlots`, and the requester's restart leaves them out. The restarted payment completes with the remaining members (tested).

What is left:

- A member who is in the quorum can still cancel that attempt or stall it. It costs the requester one restart per attempt. Each restart excludes the members who stalled, so with at most n-m obstructing members the payment finishes. With more than n-m, nothing can finish, by design.
- The restart is manual and only the requester (or a signer) can start the cancel. If the requester is the obstructing member, the others make their own request.
- A hostile relay can decide who arrived first, and so who is in the quorum. That is liveness only, because every signer still checks the terms.
- `createdBy` in the request is written by the requester and is not enforced by the relay. The terms item is write-once and its id is random, so nobody else can write it first, but the relay does not prove who wrote it.
- A member can spam requests until the vault's 600-item relay budget is used up. The relay's write rate limit slows this; it does not prevent it.
- The exit path is unchanged: a sweep pays an address, not a vault script, so moving funds to a new set of signatories is a payment out followed by a deposit into the new vault, with the funds in one person's wallet in between. A direct vault-to-vault move is not built.

No funds are exposed by any of this, and nothing can be spent without m signatures. The script does not name any particular member: any m of the other n-1 keys can sign.

**Spending before the deposit is mined.** The node answers ORPHAN. The client does not yet check confirmation first. RFC-0204 also says the counterparty must wait for confirmation. A funder could also try to double-spend a deposit before it confirms, so members should wait before relying on funds.

**Losing m members.** Funds are unspendable. Restoring from a seed is automatic, so this takes losing m seeds.

**Privacy.** The script and its keys are public and recognisable by the `0xb4` opcode, but the keys are per-vault derivations, so they do not link to addresses. The relay learns member addresses, not amounts. Section 15 describes how a vault could opt in to publishing who signed and how much moved.

### Attacks that involve the relay

**Relay reads the data.** Items are sealed under `K`, which the relay never receives. It sees addresses, sizes, timing and activity.

**Relay alters, moves or forges a message.** Moving a ciphertext to another key fails because the key is in the AEAD aad. Writes are once-only. Protocol messages are verified in the wasm (commitment signatures, DH proofs, the proposal, gate and partial signatures), so a forged one is ignored. Nothing left except that a hostile relay can stop a payment from completing.

**Relay shows different member lists to different joiners.** The list comes from the relay when someone joins. A joiner checks that their own address is on it, but a hostile relay could swap the other members for its own and every victim's own check would still pass. This is not fixed. The fix is to derive the vault id from the parameters, `vid = H(m, n, network, addresses)`, so the link commits to the list. Until then, members should compare the list out of band.

**Relay or creator seats a key in someone's slot.** Not possible without that slot's address key signing the binding. This is tested.

**A member writes into another member's slot.** The relay requires the slot's token, and even if it did not, the forged content would fail verification in the wasm.

**Squatting.** A claimed member can write a junk `keys/to-<n>` before the creator does, or fill a vault's 600-item budget. This only stalls. The creator can notice and start a new vault.

**Losing the relay's data.** The funds stay on chain, but the deposit record (the input mask) lives only on the relay. The funder can re-derive their own; other members cannot. Not fixed. The relay also drops a vault after 90 idle days.

## 10. Relation to RFC-8001 and RFC-0204

RFC-8001 is descriptive. It contains no MUST, SHOULD or MAY, and no protocol steps. It says a multi-party UTXO can be built either with a shared commitment (blinding factors summed, so all n are needed) or with a shared Tari Script, and points to RFC-0204 for the script details.

RFC-0204 ("Multi-party considerations") lists three options: an m-of-n script with no sharding of the spending key, an m-of-n script with sharding, or sharding with a NoOp script. We use the first. The opcode is the one RFC-0204 names, `CheckMultiSigVerifyAggregatePubkey`. We did not shard the blinding factor: it is known to the funder and shared sealed with the members, and the spending authority is entirely in the script key.

What we did not do, or have not checked:

- RFC-0204 says the counterparty must wait until the transaction is confirmed before accepting the contract. We do not enforce a confirmation wait before a sweep.
- We have not checked our script-offset handling against the RFC's equations line by line. It is accepted by the consensus internal-consistency validator in every test.
- We did not read RFC-0202 (the opcode definition) for this document.

## 11. Not done, in rough order of importance

1. Direct vault-to-vault migration, so retiring a member is one payment and not a payment out plus a deposit. Also: restart without the requester's click when a signer stalls, and a rate limit on requests per member (section 9, "Obstruction by one member").
2. Bind the member list into the vault id (see section 9). Opt-in public history: the address binding (15.1) is client code only; the audit key (15.2) is built and still needs a live test and a deposit-acceptance check.
3. Check that the deposit is confirmed before publishing a payment, and report it clearly.
4. Keep local copies of deposit records and add a way to re-seed a new relay, so losing the relay cannot strand members.
5. A review of: the plain-sum aggregation argument (3.2), the constant-message gate signatures (3.3), the wrap KDF input (5.3), and the three new primitives in `wallet.rs`.
6. Validate the fee estimate against live minimum fees under load.
7. Test a mainnet send with the rebuilt wasm (the wasm is shared with ordinary sends).
8. Member replacement without moving funds (not possible with a fixed script; migration is the way).
9. If metadata confidentiality against the creator matters: per-item keys instead of one long-lived `K`.

## 12. Testing

Rust: 79 unit tests in `tari_l1_wasm` pass (13 of them for the audit key, section 15.4), plus the integration suites. New ones cover the member signatures (wrong address, purpose, message), key wrapping (only the addressed wallet opens it, bound to context, fresh per wrap), the derivations (stable per seed and vault, unrelated across vaults and wallets, not the spend key) and the waived receipt (a relay stripping or adding the flag breaks the round).

Relay: 15 unit tests covering claims (wrong signer, takeover, replay across vault, slot and purpose), write-once, slot scoping, receipt tokens, key grammar, limits and expiry, a cancel key without a slot, and the arrival time returned with the item list.

End to end, `scripts/vault-e2e.mjs`, against a real relay process and the real wasm: 2-of-3, 3-of-5 and 5-of-7 payments, each run through the consensus internal-consistency validator; a partial payment whose change is spent by a different pair; cancel; concurrent session creation; refusal of a payment that differs from its request; the membership attacks listed in section 9; and the obstruction attacks (cancel by a non-signer, a forged join time, a session with a chosen quorum, and a stalled signer followed by a restart that completes without them).

In a browser, with three throwaway wallets on separate origins and a local relay: creating a vault, automatic joining, enrolment, recovery after wiping browser storage, and the Ready screen.

Not tested: a payment through the UI after the membership change (the headless test covers the logic), the "Start this payment again" button in a browser (the library calls are tested, the button is not), a mainnet send, joining from a second device, a hostile relay under load, and anything by an outside reviewer.

## 13. Where the code is

| Thing | Location |
|---|---|
| Policy, script, quorum key, DH proof | `tari-l1-wasm/src/vault.rs` |
| Round: commit, reveal, approve, sign, context | `src/vault/round.rs` |
| Proposal, `verify_proposal`, challenges, finalise, validate | `src/vault/round/sweep.rs` |
| wasm bindings (signer, assembler) | `src/vault/wasm.rs` |
| Audit key: policy v2, `audit_open`, change check | `src/vault.rs`, `round/sweep.rs`, tests `wasm/audit.rs` |
| Member signatures, wrap/unwrap, derivations | `src/wallet.rs` (end of file) |
| Protocol driver | `src/lib/vault/flow.ts` |
| Claim, key delivery, binding | `src/lib/vault/membership.ts` |
| Relay client and AES-GCM | `src/lib/vault/relay.ts`, `crypto.ts` |
| Relay | `server/vault-relay.js` |
| Diagrams | `scripts/vault-diagrams.mjs` (writes `docs/img/*.svg`) |

## 14. Alternate design: an Ootle contract replaces the relay (proposal, not built)

The relay (section 6, Appendix A) is the one centralised piece of the design. Its operator can delay, drop or withhold messages, and its clock decides who is first into a payment's quorum. This design replaces the relay with a contract on Tari Ootle, the L2. The messages of the signing round and the rules about who may write them would live in state that a validator committee maintains and anyone can read. Ootle never holds XTM. The funds, the script and the final transaction stay on L1, and the multisig works exactly as in sections 3 and 4.

![Alternate design](img/ootle.svg)

### 14.1 What we checked, and what we did not

We read a v0.46.0 source snapshot of `tari-ootle` (CHANGELOG dated 2026-10-07; the networks have moved on since, so names and limits may have changed) and its developer docs. Facts we rely on:

- A component method can be gated by an access rule. The rules include `public_key(pk)` (a signature by that key) and `m_of_n(n, ...)`. A template can also ask for proof that a given key signed the transaction (`CallerContext::get_signer_proof_for_public_key`, used in the `social-recovery` test template).
- A transaction carries several signatures, capped by `MAX_SIGNATURES_PER_TRANSACTION`.
- Templates have Ristretto point and scalar arithmetic, a multi-scalar multiplication, the hashes Blake2b-256, SHA-256, Keccak-256 and SHA-512, and `schnorr_verify_with_domain`. The curve is the one the L1 vault keys use. Every intrinsic is priced before it runs, and hashing and multi-scalar multiplication are priced by input size.
- Blocks come from a pacemaker with a 10 second block time (`consensus_constants.rs`), and finality is a three-chain HotStuff commit.
- A substate has a 1 MiB size limit (`max_substate_size`).
- Every transaction pays a fee in the native token, before its main instructions run.
- There is no peg-out. L1 coins can be burned to mint on Ootle, and nothing goes back (the developer docs say so in the tokenomics and claim-burn guides). So Ootle can coordinate a vault but cannot hold its funds.
- Interacting with a public component can link a transaction to an identity (the privacy guide says so).

We did not check: whether component state has any retention limit or rent; whether a transaction's fee can be paid by a third party that is a component, rather than by the signing account (`pay_fee_from_bucket` exists, but whether a template can fund it in time is untested); the real fee of a write; the current mainnet API (0.53.x); the price of each intrinsic; and how a collision between two writers to one component shows up to the sender. The items below marked "to verify" depend on these.

### 14.2 What the contract holds and enforces

One board component per vault, created by the creator with the member list. It stores a map from key to sealed item, as the relay does, and each item is still AES-GCM sealed under `K`. The client already reaches the relay through one small interface (`put`, `get`, `items`, `claim`), so an Ootle backend would implement the same interface and the protocol code would not change.

| Today, with the relay | With the contract |
|---|---|
| A relay token proves slot ownership. | A member proves it by signing the Ootle transaction with the key registered for the slot. The contract checks it. How a member's L1 address ties to that key is open: either the member signs with the L1 spend key itself, or a derived key is bound by a spend-key signature that the contract verifies (needs a new signing primitive in the template's signature domain). To verify. |
| Join order is the relay's clock. A hostile relay can pick the quorum. | Join order is block order. No operator chooses it. |
| Any member can write a session, and clients reject a wrong one. | The contract computes the quorum from the joins, so a wrong session cannot be written. |
| Cancel authority is checked by clients, and "not after final" is a client-side check only. | The contract enforces both: only the requester or a quorum member, and not after the final transaction is recorded. |
| The member list comes from the relay, so a hostile relay can show different lists (open item, section 9). | The vault id is the component address. The list is in immutable state, so the link commits to it. |
| The deposit record lives only on the relay, which expires after 90 days. | It lives in component state, and anyone running an indexer can recover it. Subject to the retention question in 14.1. |
| Request spam costs nothing. | Every write pays a fee. |

### 14.3 What the contract can check of the round

A contract can only work on values it is given, and it cannot hold a secret because component state is readable. That draws the line between what it can do and what stays in the client:

| Step | In the contract | Stays in the client wasm |
|---|---|---|
| Membership claim | check the member's signature as in 14.2 | derive the key and sign |
| Commit | store `H(reveal)`; verify the member's signature over it; write once | draw the secret scalars, build the reveal |
| Reveal | check it hashes to the commitment; check each point is canonical, not the identity and distinct from the others; add up the offset and nonce points; check the sums are not the identity and the script and metadata nonce sums differ | check the recipient DH proof (see below) |
| Barrier | refuse reveals until m commitments exist; refuse partials until m gates exist | wait before revealing |
| Proposal | store its hash; keep the proposal itself as a sealed item | build it; `verify_proposal` |
| Gate | store the gate signature | produce it. The gate is a `CheckSigSchnorr` signature in Tari Script's own format, which the contract does not recompute. |
| Partial | check `s_i*G = R_i + e*P_i` for the script and metadata parts; check `(k_i - o_i)*G = P_i - O_i`; require every member to have posted the same challenge `e`; add up `s` and the offsets | compute `e`; produce the partial |
| Finalise | publish the summed key parts and the summed offset | the assembler's commitment parts, the kernel, and `validate_final` |

Two limits are not negotiable:

- The commitment part of the input's script signature and of the output's metadata signature uses the input mask and the assembler's session nonces. Those are secrets shared by the group and cannot be put in a contract, so one member still assembles the transaction in the client.
- The recipient DH proof uses the recipient's public view key. Putting it in a public contract would show who is being paid before the transaction is on L1. The DH shares and the recipient stay sealed, and the clients check that proof as now.

The contract does not need to know how Tari builds the challenge. Each member computes `e` from the proposal and the gates, as today, and posts it with its partial. The contract checks that all m members posted the same `e` and that each partial is consistent with it. A lying assembler cannot force a wrong `e`, because the members compute their own, and a mismatch stops the round and steals nothing. We chose this over porting Tari's challenge hashing into the template: a port would put another copy of a consensus encoding in a place that must change whenever L1 changes it.

### 14.4 What it improves

- **No operator in the path.** Delivery and ordering come from the committee's consensus, not one server. A wallet still reads through an indexer, which can withhold or replay old state but cannot forge an item, because every client verifies every item. Verifying state against a committee-signed root would remove even that, at the cost of a light client we have not scoped.
- **Ordering and authorship** as in 14.2.
- **Blame at write time.** An invalid partial is rejected when it is written, and the writer pays the fee. The offset check catches a wrong offset share, which would otherwise show up as an invalid final transaction after everyone signed.
- **Enforced phases.** The barriers of section 4 become rules the contract enforces, not behaviour we hope every client shows.
- **Automatic restart.** The contract knows who has not written the step a round is waiting on. After a timeout it can exclude them and open the next attempt itself, instead of waiting for the requester's click (section 9). Timeouts are counted in epochs (`Consensus::current_epoch`), so they are coarse. We have not measured how long an epoch is on Esmeralda.
- **A record.** Which members approved which proposal hash is on chain.

We considered a registry that refuses any nonce point used before. A signer already draws a fresh nonce per round and never persists it, so the registry only guards against a client bug. It is cheap, but we would not count it as a benefit.

### 14.5 What it does not change

Safety. The contract is not among the things that protect the funds. Every client still runs `verify_proposal` before approving, the assembler still runs `validate_final`, and L1 consensus still checks the final transaction against the script. If the contract is wrong, hostile or down, the worst outcome is that no payment completes, and the client can fall back to a relay because the interface is the same. We would keep this as a rule for the implementation: no client accepts a value from the contract that it has not checked itself.

### 14.6 What it costs

- **Fees need Ootle TARI.** Every member would need some, and the only way to get it is to burn L1 XTM and wait for the claim (about 100 L1 blocks on Esmeralda and 780 on mainnet, roughly 26 hours). That conflicts with "no step needed for approvers to join". The mitigation is that the creator funds a fee pool and the contract or a sponsor pays members' writes. We built something like it for a different template (sponsored claims), but whether it fits here is untested.
- **Latency.** One signing round has about six dependent writes. At 10 second blocks that is one to two minutes per payment, against a few seconds now.
- **Privacy is worse than the relay.** The relay operator sees member addresses. A public component shows them to everyone, permanently, together with the timing and size of every message. The contents stay sealed under `K`, and the L1 vault keys stay inside sealed items, so a chain observer still cannot tie the L1 script to the component. But "this address is a member of this vault" becomes public.
- **Size.** A substate is capped at 1 MiB, so each payment would be its own child component, not an entry in one big map.
- **Write contention.** Our notes on the consensus lock rules say a write lock excludes every other transaction on the same substate in the same block. If all m members write to one component at once, most of their transactions would collide. The layout has to give each member its own small component per payment, with one round component reading them (reads share). To verify.
- **A second implementation of the checks.** The contract would restate in Rust-for-WASM the checks that live in `round.rs`, and two copies can disagree. The control is a differential test: replay real round transcripts from the Rust tests through the template natively and require identical aggregates.
- **More to audit.** The relay is about 350 lines of JavaScript with no cryptography. The contract would hold signature checks and a state machine, and once published it is open to anyone. By 14.5 a flaw is a liveness failure, but a stuck vault is still a failure.
- **Publishing the offset shares.** `k_i - o_i` would be public before the transaction is broadcast. The secret `o_i` is one-time and never published, so it hides `k_i`, and the sum is public on L1 anyway. We think this is safe and it should be reviewed by someone who does cryptography for a living before we rely on it.

### 14.7 How we would build and test it

1. A throwaway contract on Esmeralda that stores one sealed item per member and measures the fee of a write, the time to finality, and what a collision between two writers does.
2. The signing primitive for the claim (14.2), with a test vector that the contract verifies.
3. The board with membership, once-only writes, join order, quorum and authenticated cancel (the "notary" and coordination parts), tested with `template_test_tooling`.
4. A second client backend behind the relay's interface, selected by a setting, with the relay as the default and the fallback.
5. The commit, reveal and partial checks of 14.3, with the differential test of 14.6.
6. The adversarial block of `vault-e2e.mjs` run against both backends.

### 14.8 Recommendation

Build it in stages and stop at any stage that does not pay for itself. A smaller first stage stores only the member list (so the vault id commits to it) and the deposit records (so they survive the relay) and keeps carrying messages through the relay. It is a handful of writes per vault, so fees and latency barely matter, and it closes two items on the "not done" list. The next stage is the coordination board of 14.2. Verifying and adding up partials (14.3) comes last, because it adds earlier blame and enforced phases but costs a second copy of the checks and an audit.

A design in which Ootle holds the funds, with the withdrawal gated by an `m_of_n` access rule, was considered and is not proposed. The funds would be Ootle TARI that cannot return to L1, and their safety would depend on the contract and the Ootle validators instead of on L1 consensus.

## 15. Making a vault's history and future payments public (15.2 built; 15.1 proposal)

By default a vault is private in two ways: nobody outside knows whose keys are in the script, and nobody outside can read the amounts. This section describes how a vault could choose to publish its history, and everything it does from then on, using keys that bind the vault to something an outsider can check. There are two separate parts, because they disclose different things.

| | Public today | After 15.1 | After 15.2 |
|---|---|---|---|
| That a vault exists, its keys, m and n | yes (the script is on chain) | yes | yes |
| Which keys signed each spend | yes | yes | yes |
| Which wallet addresses own those keys | no | yes | yes |
| Each output's amount | no | no | yes |
| How much each payment sent, and the vault's balance over time | no | no | yes |
| Who each payment went to | no | no | no (only if the group publishes it per payment) |
| The payment terms and the relay messages | no | no | no (they are sealed under `K`) |

### 15.1 Who signed: an address binding

Today every spend carries its m gate signatures in the input's stack, each over `policy_id`. Anyone can test each signature against the n keys listed in the script, so which keys approved every spend is already public, for past spends and for future ones. What is hidden is who owns those keys, because each is a per-vault derivation (section 5.1).

A member can remove that by publishing a binding: their wallet's address key signs

    bind-policy:<policy_id>:<slot>:<member vault public key>

with the purpose `bind`. The member message format of section 5.2 already allows this (the purpose is on the closed list and the message is ASCII), so it needs no new Rust code, only client code. Anyone can check it with `verifyVaultMember(address, "bind", message, nonce, signature)`. After that, every spend, past and future, can be attributed to the addresses whose keys signed it.

Properties:

- It is opt-in and per member. A member who does not publish stays anonymous. A member who published cannot take it back for past spends, and future spends stay attributable for as long as the vault uses that key.
- It names `policy_id`, not the relay's vault id, so it cannot be replayed for another vault and it means something to an observer who has never seen the relay.
- It does not touch spending. It is a message signature in the member-message domain of section 5.2, so it cannot be presented as an L1 transaction signature, and it grants no authority over the vault, whose spending keys are the per-vault \`k_i\`.
- It shows signers only. A member who was in the vault but never signed leaves no trace on chain.

### 15.2 How much moved: an audit key bound into the policy

Without it the amounts are hidden even from someone who knows the script: a deposit's blinding factor was chosen at random by the funder and a change output's at random in the session, and both reached the members only through items sealed under `K`.

This part is built: in the Rust crate (`tari-l1-wasm`, branch `vault-hardening`), in the wallet (a "Make amounts auditable" option when creating a vault, an audit card, an audit ledger and an "Audit a vault" page) and in the relay (it records a boolean flag, nothing else). The wasm package was rebuilt and vendored. It has **not been run against a live network**, and it is **not deployed**: the wallet and relay running at universe.tari.mw do not have it yet.

**Design as built**

1. **The key.** `a` and `A = a*G` are derived from the sealing key `K` and the vault id: `a = from_uniform_bytes(Blake2b-512("outruna-vault-audit-v1" | network | K | vault_id))` (`deriveVaultAudit`). Every member derives the same pair, so nothing is delivered or agreed. The relay never sees `K`, and the hash is one-way, so `a` does not reveal `K`.
2. **Binding.** With an audit key the policy id uses a different string, `outruna-tari-vault-policy-v2:...:audit:<A>`. Without one it is the v1 string byte for byte, so existing vaults are unchanged. The script's `msg` is the policy id, so the script commits to `A` through the id. **The script bytes themselves do not change and no opcode is needed.** (An earlier draft of this section said `A` goes into the script; that was wrong.) The members' proofs of possession are over the id, so a proof for a plain policy cannot enrol an audit policy, nor a proof for one audit key another. Enrolment rejects `A` if it is the identity, equals a member key, or equals the sum of any m members' keys.
3. **Deposits.** The funder builds the deposit to a one-sided address whose view key is `A`, so Tari's own stealth derivation encrypts it to `A`: with sender offset `o`, `dh = o*A`, and the mask and encryption key come from `dh`. The funder cannot recover the mask with their own wallet any more, so it takes the audit secret (`withAuditSecret`) and fails if it is missing, rather than return a deposit record nobody can spend.
4. **Change.** The assembler derives the change mask from `dh = change_offset * A`, and encrypts the change with the derived key instead of a throwaway one. Every signer that holds the audit secret checks in `review`, `approve` and the assembler's `finalize` that the change output opens, under `a`, to exactly the session's amount and mask. **A signer without the secret refuses any sweep that has change** (it fails closed). A sweep with no change needs no secret. A coordinator who encrypts the change with a throwaway key is refused.
5. **Reading.** `vaultAuditOpen(policy, a, output)` computes `dh = a*O` from the output's on-chain sender offset, decrypts, and checks the mask and the commitment. It returns the amount and the mask, or nothing if the output is not this vault's, was not built for `A`, or does not open as claimed.

**The ledger: incoming and outgoing.** The audit holder reads the chain with `vaultAuditProbe` (the three fields a block scan returns for an output) and confirms each hit against the full output's script. Incoming is each readable vault output, which is a deposit. Outgoing is a spend of one of them: the scan reports spends only as the hash of the consumed output, grouped by block and not by transaction, so the amount that left is the value spent minus the change that came back in the same block. That figure is the payment plus the network fee; the two cannot be separated from the scan alone. A deposit mined in the same block as a spend of the vault is counted as change. A member copies an *audit package* (policy record and secret) from the audit card, and an outside auditor pastes it into "Audit a vault".

**Can the audit-key holder see where each payment was spent?** Partly. They can read every amount that enters or leaves the vault, and each payment's amount (the input minus the change minus the fee). They cannot read who was paid: the recipient output is encrypted to the recipient's view key. Which transaction spent which vault output is already public on L1 without any key. A group that wants to show a recipient can publish that payment's recipient address and proofs; a public verifier for that is not specified.

**What disclosing `a` gives, and does not give**

- It gives the amounts and blinding factors of vault outputs built for `A`. It gives no ability to spend: spending needs the quorum's signatures with the members' keys `k_i`, and `a` is an unrelated scalar from a separate hash domain.
- It does not open the sealed items (`K` stays private), the recipient outputs, or the relay messages.
- Mask and amount are not spending authority: the input's script also needs the quorum signature over the policy id.

Modes, chosen at creation: `private` (`a` stays with the members), `auditor` (a named party gets `a`), `public` (`a` is published).

**Limits**

- *Completeness.* The audit shows only outputs built for `A`. A deposit from someone who did not use the audit builder is not readable, so the audited balance can be lower than the true balance. Members could also deliberately receive unaudited deposits. A check that refuses to sweep an input the audit key cannot open is possible and not built.
- Disclosure is permanent, for the past and the future of that vault. Stopping needs a new vault, which is the migration of section 11.
- It is a new policy version. Existing vaults cannot adopt it.
- Once the wallet is wired, every member must call `setAuditSecret` before a payment with change, or that payment cannot be approved.

### 15.3 How this fits with the rest

The two parts are independent. 15.1 needs only client code and can be built first. 15.2 changes the policy and the round. Both give an observer more than today and neither changes what the members can do, so neither is a safety change. Both are opt-in. The privacy statements in section 9 describe the default.

### 15.4 Audit of the audit key: can its holder do anything but read amounts?

Question: someone holds `a` (and everything public). Can they spend, sign, change the policy, forge a payment, or read more than amounts? What I checked, by reading the code and by tests (12 new tests in `vault/wasm/audit.rs`; 78 lib tests pass in total):

| Claim | Check | Result |
|---|---|---|
| `a` is not a member key or a quorum key | enrolment rejects `A` equal to a member key, to the identity, and to each 2-of-3 sum; a signer built from `a` cannot bind to any slot | held |
| `A` cannot be swapped or removed from a policy | a record without it, or with another key, fails enrolment (the proofs cover the id); another audit key gives another script | held |
| `a` reads only vault outputs built for `A` | wrong or zero secret, another vault's secret, a plain policy, a foreign script, an unaudited deposit, ciphertext moved between outputs: all return nothing | held |
| `a` does not read recipient payments | the recipient output is not a vault output, and decrypting it with the audit-derived keys fails | held |
| Amounts and masks give no spending power | spending needs the quorum signature; non-members cannot bind or begin a round | held by the tests above plus reasoning. **Not tried:** a real spend attempt against a consensus validator using only `a`, the value and the mask. |
| A coordinator cannot slip in unreadable change | a throwaway-key change output is refused; a signer without the secret refuses any change; a wrong secret cannot be set | held. Removing the check makes two tests fail. |
| `a` does not reveal `K` | one-way Blake2b-512, separate domain, `a != K` | held by construction; not independently reviewed |

Findings:

- **Completeness (medium, by design).** Unaudited deposits stay unreadable, so an auditor can be shown a balance lower than the truth, and members can create such deposits deliberately. The audit key proves what it can read, not that it read everything. A deposit-acceptance check would close it.
- **Availability (low).** If one member's wallet lacks the secret, payments with change cannot reach that member's approval. This is fail-closed on purpose.
- **Redundant check (info).** In `audit_open` the commitment check after decryption is redundant, because the encrypted data is bound to the commitment, and no test can tell it apart. It is kept as defence in depth.
- **Ledger limits (low).** Outgoing amounts include the fee and cannot be tied to one payment. A block is the unit, so two vault spends in one block are summed. Recipients are never shown.
- **Tested:** the whole flow headlessly against a real relay and the real wasm (create an audit vault, derive the key, enrol, deposit, pay with change, finalise through the consensus validator, read the change, refuse without the secret), and the ledger on blocks built from those real outputs.
- **Not tested:** the screens in a browser, the ledger against real blocks from a node (the scan call and the full-output script comparison are written but unrun, and the script encoding the node returns has not been compared with ours), a funding transaction with an audit policy accepted by a real node, and any outside review.

## Appendix A. Relay protocol

The relay stores, per vault: the member addresses, the SHA-256 of each claimed slot token, and a map of key to opaque string. It does not store keys, plaintext or session state.

| Request | Authorisation |
|---|---|
| `POST /create` | none, 20 per hour per IP; the addresses must be unique, correctly shaped and accepted by the wasm |
| `POST /<vid>/claim` | address-key signature over the claim, verified by the wasm; write-once per slot; the same token can claim again |
| `GET /<vid>/meta`, `GET .../item`, `GET .../items` | knowing the 256-bit vault id |
| `PUT /<vid>/item/<key>` | a token whose hash matches a claimed slot; keys under `slot<i>` need slot i's token; `r/<sid>/...` needs that sweep's receipt token; a `cancel` key without a slot is refused; write-once |

`GET .../items` also returns `times`, the relay's arrival time for each item. Clients use it to order joins. A hostile relay could therefore choose who joins first (see section 9).

Limits: 64 KB per item, 600 items and 6 MB per vault, 120 writes and 900 reads per minute per client, 90 days idle expiry, an exact origin allow-list.

Items are `AES-256-GCM(K, iv = 12 random bytes, aad = "<vid>|<key>")`, so a ciphertext copied to a different key fails to open. Everything the relay serves is verified by the clients again, so the relay can withhold or delay a message but cannot make a member accept a bad one.

Section 14 proposes replacing the relay with an Ootle template. Nothing there is built.

The relay needs the nodejs build of `tari_l1_wasm` (`VAULT_WASM_PKG`) only to verify claims. Anyone can run one.
