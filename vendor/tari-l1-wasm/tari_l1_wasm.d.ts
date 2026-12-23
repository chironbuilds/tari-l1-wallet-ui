/* tslint:disable */
/* eslint-disable */

/**
 * Builds and signs a burn of `amount` µT, claimable on Ootle by the holder of `claim_public_key`.
 *
 * # Example (JS)
 * ```js
 * const builder = new WasmBurnBuilder(wallet, 10_000_000n, ootleAccountPublicKeyHex);
 * builder.addInput(utxo);
 * builder.withFeePerGram(5n);
 * builder.withTipHeight(tip);
 * const burn = builder.build();
 * submit(burn.toJson());
 * ```
 */
export class WasmBurnBuilder {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Adds a spendable output (from this wallet) as a full input.
     */
    addInput(input: WasmWalletOutput): void;
    /**
     * Produces the fully-signed burn transaction and its partial claim proof.
     */
    build(): WasmSignedBurn;
    /**
     * `claim_public_key_hex` is the Ootle account's 32-byte public key (`P`). A wrong key burns
     * the funds for good: nothing else can ever claim them.
     */
    constructor(wallet: WasmWallet, amount_micro: bigint, claim_public_key_hex: string);
    withFeePerGram(fee_per_gram_micro: bigint): void;
    /**
     * Sets the current chain tip so the correct consensus-constants epoch is used.
     */
    withTipHeight(tip_height: bigint): void;
}

/**
 * One member's side of the key generation.
 */
export class WasmDkg {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The secret share (hex), to be stored encrypted and backed up. Only after `finish`.
     */
    exportShare(): string;
    /**
     * The state needed to carry on after a page reload (hex and JSON; **secret**: store it sealed, as a
     * share would be). Not available once the key is finished (the share is exported instead).
     */
    exportState(): string;
    /**
     * Takes everyone else's round 1 packages and the round 2 packages addressed to this member
     * (both as `{"<sender identifier>": hex}`). Checks every share against its sender's commitments and
     * every proof of possession. On success returns the public result as
     * `{"groupKeyHex": ..., "sharesHex": [public share of identifier 1, 2, ...]}`; the secret share stays
     * inside this object. On failure the error names the member whose package was bad.
     */
    finish(round1_json: string, round2_json: string): string;
    /**
     * A seed-recoverable member: the same wallet and the same vault definition always give the same
     * contribution, so the share can be rebuilt later from the seed and the other members' packages (which
     * are encrypted to this member's address). `definition_hex` is the 32-byte hash of the vault's whole
     * definition, computed by the caller from the description every member checked; never the id alone.
     */
    static fromSeed(wallet: WasmWallet, identifier: number, n: number, m: number, definition_hex: string): WasmDkg;
    /**
     * Restores a member's key generation from `exportState`.
     */
    static fromState(state: string): WasmDkg;
    /**
     * `identifier` is this member's slot + 1.
     */
    constructor(network: string, identifier: number, n: number, m: number);
    /**
     * This member's public round 1 package (hex), to be broadcast.
     */
    round1Package(): string;
    /**
     * Takes everyone else's round 1 packages as `{"<identifier>": hex}` and returns the round 2 packages as
     * `{"<recipient identifier>": hex}`. Each must reach only its recipient, encrypted.
     */
    round2(round1_json: string): string;
    /**
     * The round 2 packages already produced (JSON as `round2` returns it), or an empty string.
     */
    round2Output(): string;
    readonly network: string;
}

/**
 * A pending GGBP-1 proof request, bound to one wallet, one origin and one challenge.
 *
 * Flow: `WasmWallet.ggbp1Request` → `addCandidate` for each spendable output → `prepare` (returns
 * the public preview the user approves) → `approve` (returns the response bytes; consumes this).
 */
export class WasmGgbp1Request {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Offers one of the wallet's outputs, with the height it was mined at. Returns whether it can
     * be disclosed; an ineligible one is ignored. The handle is only read, never kept or freed.
     */
    addCandidate(output: WasmWalletOutput, mined_height: bigint): boolean;
    /**
     * Builds the canonical `GGBP1R` v3 response for the outputs `prepare` chose. Consumes the
     * request, so a preparation can be approved at most once.
     */
    approve(now_unix_seconds: bigint): Uint8Array;
    /**
     * Why `output` cannot be disclosed, or `undefined` when it can. For the wallet's own UI only.
     */
    ineligibleReason(output: WasmWalletOutput): string | undefined;
    /**
     * Picks the fewest confirmed, mature candidates (at most 16) that reach the threshold and
     * returns the public preview as JSON. Errors with one uniform message when that is impossible.
     */
    prepare(tip_height: bigint, min_confirmations: bigint): string;
}

/**
 * A Ristretto Schnorr keypair (secret + public key).
 */
export class WasmKeyPair {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    static fromSecretKeyHex(hex: string): WasmKeyPair;
    /**
     * Generates a new random keypair using the platform CSPRNG.
     */
    static generate(): WasmKeyPair;
    readonly publicKeyHex: string;
    readonly secretKeyHex: string;
}

/**
 * A Tari (Ristretto) Schnorr signature over a message, using Tari's domain-separated challenge.
 */
export class WasmSchnorrSignature {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Signs a message with the given secret key. The nonce is generated with the platform CSPRNG.
     */
    static sign(secret_key_hex: string, message: Uint8Array): WasmSchnorrSignature;
    /**
     * Verifies a signature against the public key, public nonce and signature hex values.
     */
    static verify(public_key_hex: string, public_nonce_hex: string, signature_hex: string, message: Uint8Array): boolean;
    readonly publicNonceHex: string;
    readonly signatureHex: string;
}

/**
 * A signed burn plus the claim-proof material an Ootle `ClaimBurn` needs.
 */
export class WasmSignedBurn {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Serde JSON representation of the transaction, for `submit_transaction`.
     */
    toJson(): string;
    readonly amountMicro: bigint;
    readonly changeCommitmentHex: string | undefined;
    readonly changeValueMicro: bigint | undefined;
    /**
     * The Ootle account key `P` the burn is addressed to (the proof's `burn_public_key`).
     */
    readonly claimPublicKeyHex: string;
    readonly commitmentHex: string;
    readonly encryptedDataHex: string;
    /**
     * Absolute fee in micro-Minotari.
     */
    readonly feeMicro: bigint;
    readonly kernelExcessHex: string;
    readonly kernelFeeMicro: bigint;
    readonly kernelLockHeight: bigint;
    /**
     * The burn kernel's excess-signature public nonce — half of the merkle-proof lookup key.
     */
    readonly kernelNonceHex: string;
    /**
     * The burn kernel's excess-signature scalar — the other half of the merkle-proof lookup key.
     */
    readonly kernelSignatureHex: string;
    readonly kernelVersion: number;
    readonly outputHashHex: string;
    readonly ownershipNonceHex: string;
    readonly ownershipSignatureHex: string;
    readonly senderOffsetPublicKeyHex: string;
}

/**
 * A fully-signed transaction ready for submission to a base node.
 */
export class WasmSignedTransaction {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Serde JSON representation of the transaction, for a middleware that maps it onto the
     * `tari.rpc.BaseNode/SubmitTransaction` gRPC request.
     */
    toJson(): string;
    /**
     * Protobuf-encoded `proto.types.Transaction` message.
     */
    toProtoBytes(): Uint8Array;
    /**
     * Protobuf-encoded `SubmitTransactionRequest` for gRPC submission.
     */
    toSubmitRequestBytes(): Uint8Array;
    readonly changeCommitmentHex: string | undefined;
    /**
     * Change returned to this wallet, if any.
     */
    readonly changeValueMicro: bigint | undefined;
    /**
     * Absolute fee in micro-Minotari.
     */
    readonly feeMicro: bigint;
}

/**
 * A Tari address (single or dual) with encoding/decoding helpers.
 */
export class WasmTariAddress {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    static fromBase58(s: string): WasmTariAddress;
    static fromBytes(bytes: Uint8Array): WasmTariAddress;
    static fromEmoji(emoji: string): WasmTariAddress;
    static fromHex(s: string): WasmTariAddress;
    static newDual(view_key_hex: string, spend_key_hex: string, network: string, features: number): WasmTariAddress;
    static newSingle(spend_key_hex: string, network: string, features: number): WasmTariAddress;
    toBase58(): string;
    toBytes(): Uint8Array;
    toEmoji(): string;
    toHex(): string;
    toString(): string;
    /**
     * Returns this address with a payment id attached — a *sub-address*.
     *
     * The view and spend keys are carried over untouched, so a payment to the returned address is
     * recovered by exactly the same wallet keys as a payment to this one; the payment id only
     * rides along in the address's memo field (and sets the `payment_id` feature bit). A sending
     * wallet copies those bytes into the output's memo, which is what lets the recipient tell one
     * sub-address's payments from another's. Nothing here derives new key material, so a
     * sub-address can never receive funds this wallet cannot spend.
     *
     * Only dual addresses can carry a payment id; a single address has no view key to receive
     * one-sided payments with in the first place.
     */
    withPaymentId(payment_id: Uint8Array): WasmTariAddress;
    readonly featureBits: number;
    readonly features: string[];
    readonly isSingle: boolean;
    readonly network: string;
    /**
     * The payment id carried by this address, empty when it is a plain address.
     */
    readonly paymentId: Uint8Array;
    readonly spendKeyHex: string;
    readonly viewKeyHex: string | undefined;
}

/**
 * Builds and signs a complete one-sided Minotari transaction entirely in WASM.
 *
 * # Example (JS)
 * ```js
 * const builder = new WasmTxBuilder(wallet);
 * builder.addInput(utxo1);
 * builder.addRecipient(recipientAddress, 5_000_000n);
 * builder.withFeePerGram(2n);
 * builder.withTipHeight(currentTipHeight); // selects the consensus-constants epoch
 * const signed = builder.build();
 * // A base node speaks gRPC, not JSON-RPC: hand `signed.toJson()` to a gRPC-speaking
 * // middleware that maps it onto `tari.rpc.BaseNode/SubmitTransaction`.
 * ```
 */
export class WasmTxBuilder {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Adds a spendable output as a COMPACT input, referencing the spent output by its
     * chain-stored hash only.
     *
     * Only valid where the consumer hydrates compact inputs from its own database (block
     * propagation and block validation). The mempool does NOT, so a transaction built this way is
     * rejected by `SubmitTransaction`; use `addInput` for anything submitted to a base node.
     * Falls back to a full input when the output has no known chain hash.
     */
    addCompactInput(input: WasmWalletOutput): void;
    /**
     * Adds a spendable output (from this wallet) to be consumed by the transaction.
     *
     * The output is spent as a FULL input, carrying all of the spent output's data. A base node
     * only hydrates compact inputs while validating a *block* body, so a transaction submitted to
     * its mempool must carry the data itself — see `addCompactInput`.
     */
    addInput(input: WasmWalletOutput): void;
    /**
     * Adds a recipient; `address` may be emoji, base58 or hex. Must be a dual/one-sided address.
     */
    addRecipient(address: string, amount_micro: bigint): void;
    /**
     * Produces the fully-signed transaction (range proofs included).
     */
    build(): WasmSignedTransaction;
    constructor(wallet: WasmWallet);
    withFeePerGram(fee_per_gram_micro: bigint): void;
    withLockHeight(lock_height: bigint): void;
    /**
     * Includes this wallet's own address in the recipient's memo, so they can see who paid.
     *
     * Off by default. A one-sided payment reveals nothing about its sender on chain, and this
     * deliberately gives that up: anyone who can read the recipient's view key — the recipient,
     * or whoever they show it to — learns the payment came from this wallet. It cannot be undone
     * once the transaction is broadcast.
     */
    withSenderRevealed(reveal: boolean): void;
    /**
     * Sets the current chain tip so the correct consensus-constants epoch is used.
     */
    withTipHeight(tip_height: bigint): void;
}

/**
 * Coordinator-side state: holds one-time mask nonces and assembles the final transaction.
 */
export class WasmVaultAssembler {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Names the members whose partial signature does not verify, as a JSON array of policy member
     * indexes (empty when all verify). Fails if the round itself does not verify. Public data only;
     * it does not use or consume the one-time nonces, so it is safe to call after a failed `finalize`.
     */
    badPartials(proposal_json: string, receipt_json: string, gates_json: string, partials_json: string, reveals_json: string, commitments_json: string): string;
    /**
     * The new vault deposit created by a finished sweep's change output, as
     * `{outputJson, inputMaskHex, valueMicro}`, or nothing if the sweep had no change. The output
     * is verified to be locked to this policy and to open to the session's change terms.
     */
    changeDeposit(transaction_json: string): string | undefined;
    /**
     * The secret mask nonces for `restore`. Treat as a group secret (see `MaskNonces::to_hex`).
     */
    exportNonces(): string;
    /**
     * Verifies partials and assembles a validated transaction. Consumes the mask nonces.
     */
    finalize(proposal_json: string, receipt_json: string, gates_json: string, partials_json: string, reveals_json: string, commitments_json: string, height: bigint): string;
    /**
     * Imports the vault input commitment mask. Stays inside this object.
     */
    importInputMask(mask_hex: string): void;
    /**
     * Creates a sweep session and binds the one-time mask nonces inside this object.
     */
    constructor(policy_record: string, quorum_json: string, attempt_hex: string, input_json: string, recipient: string, amount_micro: bigint, fee_micro: bigint);
    /**
     * Builds the proposed sweep from both reveals.
     */
    propose(reveals_json: string, commitments_json: string): string;
    /**
     * The payment output of a proposal (the one the recipient must confirm), as output JSON.
     * With change the output order is by commitment, so callers must not assume an index.
     */
    recipientOutput(proposal_json: string): string;
    /**
     * Rebuilds an assembler for an existing session from its exported secret nonces, so that any
     * holder of the group's secrets can finish a sweep whose proposer has gone offline. The
     * nonces must open the mask commitments in the session or the call fails.
     */
    static restore(policy_record: string, session_json: string, nonces_json: string): WasmVaultAssembler;
    /**
     * Independently recomputes the session id from reviewed proposal bytes.
     */
    reviewSessionId(proposal_json: string, input_mask_hex: string): string;
    /**
     * Session JSON for the signers. Includes only public mask commitments (and, for a sweep with
     * change, the change amount and mask, which every member of the group needs).
     */
    sessionJson(): string;
    /**
     * Gives the assembler the vault's audit secret. `finalize` re-runs the same review as a signer,
     * including the audit check on change, so it needs the secret for an audit policy.
     */
    setAuditSecret(secret_hex: string): void;
    static validateFinal(record: string, transaction: string, height: bigint): void;
    /**
     * Declares that this payment goes ahead without the recipient wallet's receipt. Must be called
     * before `sessionJson` is shared; it is part of the session id.
     */
    waiveReceipt(): void;
    /**
     * Like the constructor, but spends only part of the deposit: `amount_micro` goes to the
     * recipient and `change_micro` returns to the vault as a new deposit. The deposit's value must
     * be exactly amount + fee + change (the input mask commitment check enforces it).
     */
    static withChange(policy_record: string, quorum_json: string, attempt_hex: string, input_json: string, recipient: string, amount_micro: bigint, fee_micro: bigint, change_micro: bigint): WasmVaultAssembler;
}

/**
 * Collects wallet inputs and funds a policy-script vault UTXO.
 */
export class WasmVaultFundingBuilder {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Adds a spendable wallet output to fund the vault.
     */
    addInput(input: WasmWalletOutput): void;
    /**
     * Returns transaction and deposit JSON, including the input mask needed for future vault spends.
     */
    build(): string;
    /**
     * Creates a funding builder from a spending wallet and a verified policy record.
     */
    constructor(wallet: WasmWallet, policy_record: string);
    /**
     * Sets the vault deposit value in micro-Minotari.
     */
    withAmount(amount_micro: bigint): void;
    /**
     * Gives the builder the vault's audit secret. Needed, and checked against the policy, when the
     * vault has an audit key.
     */
    withAuditSecret(secret_hex: string): void;
    /**
     * Sets the total transaction fee in micro-Minotari, not a per-gram rate.
     */
    withFee(fee_micro: bigint): void;
}

/**
 * Per-signer round state. Nonces stay internal; member secrets can be explicitly exported for backup.
 */
export class WasmVaultSigner {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Approves the reviewed proposal and produces the TariScript gate signature.
     */
    approve(proposal_json: string, receipt_json: string, reveals_json: string): string;
    /**
     * Round 1: produce the signing commitment. Idempotent for identical request bytes.
     */
    beginRound(session_json: string): string;
    /**
     * Binds this signer to a verified policy record and member slot.
     */
    bind(policy_record: string, member_index: number): string;
    /**
     * Signs a proof of possession over the policy enrollment id.
     */
    enrollmentProof(members_json: string, threshold: number): string;
    /**
     * A member's proof of possession for a threshold policy: signed with this signer's share over the
     * threshold policy id, which covers the group key and every public share. `audit_key_hex` may be empty.
     */
    enrollmentProofThreshold(shares_json: string, threshold: number, group_key_hex: string, audit_key_hex: string): string;
    /**
     * As `enrollmentProof`, for a policy that carries an audit public key.
     */
    enrollmentProofWithAudit(members_json: string, threshold: number, audit_key_hex: string): string;
    /**
     * This round's state, for sealed storage so the round can continue after the page closes. It holds
     * one-time secrets: store it sealed, and store it BEFORE posting what the step that produced it made,
     * so a restored signer can only ever repeat an output, never make a second, different one. After
     * `sign` it holds no secrets. Fails when no round has started.
     */
    exportRound(): string;
    /**
     * Exports the member secret for sealed backup. Do not leave this value in JS state.
     */
    exportSecretKeyHex(): string;
    /**
     * Restores a member key previously exported for sealed backup only.
     */
    static fromSecretKeyHex(network: string, secret: string): WasmVaultSigner;
    /**
     * The signer for this wallet in one vault: the key is calculated from the wallet seed and the
     * vault id, so it can always be re-created from the seed (see `WasmWallet`'s derivation).
     */
    static fromWallet(wallet: WasmWallet, vault_id_hex: string): WasmVaultSigner;
    /**
     * Imports the vault input commitment mask (deposit record). Stays inside this object.
     */
    importInputMask(mask_hex: string): void;
    /**
     * Continues a round from `exportRound`'s record. The signer must be bound (and given its audit
     * secret and the input mask, as for `approve`). Every stored part is checked again: the public
     * shares against the secrets, the commitment against this member's key, and an approval by
     * reviewing the proposal again. Returns the stage reached.
     */
    importRound(record: string): string;
    /**
     * Generates an independent member key. The secret stays inside this object.
     */
    constructor(network: string);
    /**
     * Round 2: open the commitment after both commitments are collected.
     */
    reveal(commitments_json: string): string;
    /**
     * Independently reviews the proposed sweep. Returns display data only.
     */
    review(session_json: string, proposal_json: string): string;
    /**
     * Gives this signer the vault's audit secret. It must match the audit key in the bound policy.
     * With it the signer checks, before approving, that any change output can be read with the
     * audit key. Without it, a signer refuses any sweep with change under an audit policy.
     */
    setAuditSecret(secret_hex: string): void;
    /**
     * Produces the script/metadata partial. Consumes the signer's one-time nonces.
     */
    sign(gates_json: string): string;
    /**
     * Eight-character key fingerprint for display, not proof of identity.
     */
    readonly fingerprint: string;
    /**
     * Network this signer is bound to.
     */
    readonly network: string;
    /**
     * Member public key encoded as compressed Ristretto hex.
     */
    readonly publicKeyHex: string;
}

/**
 * A verified output value and memo, without spending authority. Free the handle after use.
 */
export class WasmViewedOutput {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Commitment encoded as lowercase hex.
     */
    readonly commitmentHex: string;
    /**
     * Complete serialized memo, including its type and payment ID.
     */
    readonly memoBytes: Uint8Array;
    /**
     * Raw payment ID bytes from the memo.
     */
    readonly paymentId: Uint8Array;
    /**
     * Payment ID as UTF-8 text, or undefined if decoding fails.
     */
    readonly paymentIdText: string | undefined;
    /**
     * Sender-reported fee in microMinotari, when present in the memo.
     */
    readonly senderFeeMicro: bigint | undefined;
    /**
     * Transaction type label reported by the memo.
     */
    readonly txType: string;
    /**
     * Recovered value in microMinotari, verified against the commitment.
     */
    readonly valueMicro: bigint;
}

/**
 * A self-contained Tari wallet capable of building fully-signed L1 transactions entirely in WASM.
 *
 * Keys are derived from a CipherSeed; the seed can be exported/imported as an enciphered hex blob
 * (no passphrase) for persistence. Recipients must be dual ("one-sided") addresses since payments
 * are constructed as stealth one-sided transactions.
 */
export class WasmWallet {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Confirms recipient recovery only; this does not authorize the vault input.
     */
    confirmVaultRecipient(session_id_hex: string, recipient_address: string, output_json: string, expected_amount_micro: bigint): string;
    /**
     * Creates a fresh spendable UTXO handle owned by this wallet (useful for testing flows and
     * self-transfer construction before on-chain confirmation).
     */
    createSelfUtxo(value_micro: bigint): WasmWalletOutput;
    /**
     * Creates a vault input: a policy-script UTXO plus the commitment mask for the deposit record.
     * The returned `inputMaskHex` is a secret — seal it and do not leave it in JS state.
     */
    createVaultInput(policy_record: string, value_micro: bigint): string;
    /**
     * Debug: hashes range-proof hex with Tari's domain hasher (matches chain rangeproof_hash).
     */
    static debugHashRangeProof(range_proof_hex: string): string;
    exportPrivateViewKeyHex(): string;
    /**
     * Restores a wallet from an enciphered seed blob (see `getBackupHex`).
     */
    static fromBackupHex(backup_hex: string, network: string): WasmWallet;
    static fromViewKeyAndAddress(private_view_key_hex: string, address: string): WasmWallet;
    static fromViewKeyHex(private_view_key_hex: string, public_spend_key_hex: string, network: string): WasmWallet;
    /**
     * The wallet's own dual one-sided payment address.
     */
    getAddress(): WasmTariAddress;
    /**
     * Exports the wallet seed as an enciphered hex blob for persistence.
     */
    getBackupHex(): string;
    /**
     * Opens a proof request for `challenge` (the 223 canonical bytes) from `origin`. See
     * `request_ggbp1` for what it rejects.
     */
    ggbp1Request(origin: string, challenge: Uint8Array, now_unix_seconds: bigint): WasmGgbp1Request;
    /**
     * This wallet's GGBP-1 subject public key for `origin` (hex). A gate puts it in its challenge
     * as `subject_authentication_public_key`.
     */
    ggbp1SubjectPublicKey(origin: string): string;
    /**
     * Recovers a spendable output owned by this wallet from scanned chain data.
     *
     * The encrypted value/mask are decrypted internally (view-key and DH stealth flows), verified
     * against the commitment, and the resulting UTXO becomes spendable by `WasmTxBuilder`.
     */
    importScannedOutput(commitment_hex: string, encrypted_data_hex: string, sender_offset_pub_hex: string, script_hex: string, metadata_sig_hex: string, minimum_value_promise_micro: bigint, maturity: bigint, output_type_byte: number, range_proof_type_byte: number, coinbase_extra_hex: string, covenant_hex: string, range_proof_hex: string, output_hash_hex: string): WasmWalletOutput;
    /**
     * Answers only "is this one mine", and builds nothing.
     *
     * A chain scan asks this of every output that has ever existed, and the answer is no for all
     * but a handful. Routing that through `importScannedOutput` makes each miss pay for a hex
     * parse of the script, metadata signature, covenant and coinbase extra, the construction of
     * an `OutputFeatures`, and a thrown JS exception to report the miss — none of which the
     * answer depends on. Ownership is settled by the commitment, the encrypted data and the
     * sender offset key alone, so those are all this takes, and it returns a plain bool.
     *
     * The caller re-fetches and imports the winners properly; this is a filter, not an import.
     * Returns false if decryption fails or the recovered value/mask does not match the commitment.
     * Malformed input returns an error.
     */
    isOutputMine(commitment_hex: string, encrypted_data_hex: string, sender_offset_pub_hex: string): boolean;
    constructor(network: string);
    /**
     * Signs a vault membership message (`purpose` is `item` or `bind`) with the wallet's spend key.
     */
    signVaultMember(purpose: string, message: string): string;
    /**
     * The public name of this wallet's `index`-th backup: a hash that links to neither the vault nor the
     * address, so a stored backup cannot be tied to its owner by anyone who lacks the seed. A restoring
     * wallet does not know its vault ids, so it tries index 0, 1, 2 until it finds none.
     */
    vaultBackupId(index: number): string;
    /**
     * The key that encrypts this wallet's `index`-th vault backup. Derived from the seed with a
     * one-way, domain-separated hash, so the same seed always gets the same key back, it is unrelated
     * to every signing key, and it is never stored. Returns 32 bytes as hex.
     */
    vaultBackupKey(index: number): string;
    /**
     * The member's relay write token for one vault (32 bytes, hex), calculated from the wallet seed
     * and the vault id. The relay stores only its hash, so it is never handed out and can always be
     * re-created from the seed.
     */
    vaultRelayToken(vault_id_hex: string): string;
    /**
     * The shared secret for a payload someone encrypted to this wallet's address with
     * `vaultWrapSecret`. `ephemeral_pub_hex` is the sender's one-time public key.
     */
    vaultUnwrapSecret(ephemeral_pub_hex: string, context: string): string;
    /**
     * Recovers a verified value and memo using the view key; errors if the output is not recoverable.
     * Free the returned handle after use.
     */
    viewOutput(commitment_hex: string, encrypted_data_hex: string, sender_offset_pub_hex: string): WasmViewedOutput;
    /**
     * Debug: build marker to verify the served wasm is current.
     */
    static wasmBuildMarker(): string;
    readonly canSpend: boolean;
    readonly isViewOnly: boolean;
    readonly publicSpendKeyHex: string;
    readonly publicViewKeyHex: string;
}

/**
 * A spendable output owned by a `WasmWallet`.
 */
export class WasmWalletOutput {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    /**
     * The chain-stored output hash (if this output was imported from scanned chain data).
     */
    readonly chainOutputHash: string | undefined;
    readonly commitmentHex: string;
    /**
     * The payment id the sender attached, as raw bytes — empty when the output carries no memo.
     * Matching these against a sub-address's payment id is what attributes a received payment.
     */
    readonly paymentId: Uint8Array;
    /**
     * The payment id as UTF-8 text, when it is valid UTF-8 — sub-addresses created by this wallet
     * use the label itself, so this is normally the human-readable label.
     */
    readonly paymentIdText: string | undefined;
    /**
     * Error from the last compact-input seeding attempt, if any.
     */
    readonly seedError: string | undefined;
    /**
     * The sender's base58 address, when their wallet included one in the memo.
     *
     * Absent for anything that did not: coinbase/mining rewards, wallets that do not attach a
     * sender address, and anyone who deliberately stayed anonymous. A one-sided payment is
     * unlinkable to its sender on-chain, so this is a courtesy from the sender, never a
     * guarantee — and never something to treat as proof of who paid.
     */
    readonly senderAddress: string | undefined;
    /**
     * The fee the sender recorded paying for this payment, when the memo carries one.
     */
    readonly senderFeeMicro: bigint | undefined;
    readonly valueMicro: bigint;
}

/**
 * Formats an amount in micro-Minotari as a human-readable currency string.
 * `separator` is the thousands separator (e.g. ',' or '.').
 */
export function amountToCurrencyString(micro_minotari: bigint, separator: string): string;

/**
 * BLAKE2b-256 hash of the input bytes, hex encoded. Matches Tari's 256-bit Blake2b usage.
 */
export function blake2b256Hex(data: Uint8Array): string;

/**
 * BLAKE2b-512 hash of the input bytes, hex encoded. This is the digest Tari uses for Schnorr challenges.
 */
export function blake2b512Hex(data: Uint8Array): string;

/**
 * Computes the absolute transaction fee (in micro-Minotari) using the latest transaction weights.
 */
export function calculateFee(fee_per_gram_micro: bigint, num_kernels: number, num_inputs: number, num_outputs: number, features_and_scripts_byte_size: number): bigint;

/**
 * Creates a compressed Pedersen commitment for `value` (in micro-Minotari) under the given blinding factor.
 */
export function commitValue(blinding_factor_hex: string, value: bigint): string;

/**
 * The vault's audit key pair, derived from the sealing key `K` (which every member holds and the
 * relay never sees) and the vault id. Every member derives the same pair, so nothing has to be
 * agreed or delivered. The audit secret cannot be used to recover `K` (one-way hash), and it is a
 * different scalar from every signing key (a separate domain), so it can read amounts and do
 * nothing else. Returns `{secretHex, publicHex}`.
 */
export function deriveVaultAudit(network: string, sealing_key_hex: string, vault_id_hex: string): string;

/**
 * The commitment-generator fingerprint a challenge must carry (hex).
 */
export function ggbp1GeneratorFingerprint(): string;

/**
 * `origin_hash` for `origin` (hex), as a gate computes it.
 */
export function ggbp1OriginHash(origin: string): string;

/**
 * Checks a `GGBP1R` v3 response against the challenge it answers (both as canonical bytes).
 * Cryptography only: says nothing about whether the outputs exist or are unspent on chain.
 */
export function ggbp1VerifyResponse(challenge: Uint8Array, response: Uint8Array): void;

/**
 * Returns true if the blinding factor and value open the given (hex-encoded, compressed) commitment.
 */
export function openValue(blinding_factor_hex: string, value: bigint, commitment_hex: string): boolean;

/**
 * Parses a human-readable Minotari amount string (e.g. "12.345678 T" or "1234567") into micro-Minotari.
 */
export function parseAmount(s: string): bigint;

/**
 * What the audit secret can read from one vault output: `{valueMicro, maskHex}`, or `null` if the
 * output is not this vault's or was not built for the audit key. It reads the amount and the
 * blinding factor and does nothing else.
 */
export function vaultAuditOpen(policy_record: string, audit_secret_hex: string, output_json: string): string;

/**
 * First step of an audit scan: reads an output from the three fields the chain scan returns
 * (commitment, encrypted data, sender offset key, all hex). Returns the amount in micro-units as a
 * string, or `null` if the output was not built for this audit secret. The caller must confirm
 * every hit against the full output with `vaultAuditOpen`, which also checks the vault script.
 */
export function vaultAuditProbe(audit_secret_hex: string, commitment_hex: string, encrypted_data_hex: string, sender_offset_hex: string): string;

/**
 * Whether a deposit record can be spent by this vault: its output carries the vault's policy script, and the
 * record's mask opens the output's commitment to exactly the record's value. Any member can write a deposit
 * record, so a wallet counts, shows and keeps only the records that pass; anything else is junk or a forgery.
 */
export function vaultDepositValid(policy_record: string, output_json: string, mask_hex: string, value_micro: bigint): boolean;

/**
 * The output hash the chain knows a vault output by: what a base node returns as  and
 * takes in , and what a sweep spends as its input hash. Lets a member check that a
 * deposit is mined before a payment starts.
 */
export function vaultOutputHash(network: string, output_json: string): string;

/**
 * The consensus bytes (hex) of a policy's vault script, so a chain scan can tell a vault output
 * from any other output by comparing the script of the full output it fetched.
 */
export function vaultScriptHex(policy_record: string): string;

/**
 * Encrypts to an address: returns `{ephemeralPubHex, sharedHex}`. `sharedHex` is a 256-bit secret
 * only the sender and the address's wallet can compute; use it as a symmetric key for the payload.
 */
export function vaultWrapSecret(address: string, context: string): string;

/**
 * Checks a signature made with `signVaultMember` against an address.
 */
export function verifyVaultMember(address: string, purpose: string, message: string, nonce_hex: string, signature_hex: string): boolean;

export function verifyVaultRecipientConfirmation(network: string, address: string, session_id_hex: string, output_hash_hex: string, amount_micro: bigint, nonce_hex: string, signature_hex: string): boolean;
