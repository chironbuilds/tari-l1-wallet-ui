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
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmBurnBuilderFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmburnbuilder_free(ptr, 0);
    }
    /**
     * Adds a spendable output (from this wallet) as a full input.
     * @param {WasmWalletOutput} input
     */
    addInput(input) {
        _assertClass(input, WasmWalletOutput);
        wasm.wasmburnbuilder_addInput(this.__wbg_ptr, input.__wbg_ptr);
    }
    /**
     * Produces the fully-signed burn transaction and its partial claim proof.
     * @returns {WasmSignedBurn}
     */
    build() {
        const ptr = this.__destroy_into_raw();
        const ret = wasm.wasmburnbuilder_build(ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmSignedBurn.__wrap(ret[0]);
    }
    /**
     * `claim_public_key_hex` is the Ootle account's 32-byte public key (`P`). A wrong key burns
     * the funds for good: nothing else can ever claim them.
     * @param {WasmWallet} wallet
     * @param {bigint} amount_micro
     * @param {string} claim_public_key_hex
     */
    constructor(wallet, amount_micro, claim_public_key_hex) {
        _assertClass(wallet, WasmWallet);
        const ptr0 = passStringToWasm0(claim_public_key_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmburnbuilder_new(wallet.__wbg_ptr, amount_micro, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        WasmBurnBuilderFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @param {bigint} fee_per_gram_micro
     */
    withFeePerGram(fee_per_gram_micro) {
        wasm.wasmburnbuilder_withFeePerGram(this.__wbg_ptr, fee_per_gram_micro);
    }
    /**
     * Sets the current chain tip so the correct consensus-constants epoch is used.
     * @param {bigint} tip_height
     */
    withTipHeight(tip_height) {
        wasm.wasmburnbuilder_withTipHeight(this.__wbg_ptr, tip_height);
    }
}
if (Symbol.dispose) WasmBurnBuilder.prototype[Symbol.dispose] = WasmBurnBuilder.prototype.free;

/**
 * One member's side of the key generation.
 */
export class WasmDkg {
    static __wrap(ptr) {
        const obj = Object.create(WasmDkg.prototype);
        obj.__wbg_ptr = ptr;
        WasmDkgFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmDkgFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmdkg_free(ptr, 0);
    }
    /**
     * The secret share (hex), to be stored encrypted and backed up. Only after `finish`.
     * @returns {string}
     */
    exportShare() {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.wasmdkg_exportShare(this.__wbg_ptr);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * The state needed to carry on after a page reload (hex and JSON; **secret**: store it sealed, as a
     * share would be). Not available once the key is finished (the share is exported instead).
     * @returns {string}
     */
    exportState() {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.wasmdkg_exportState(this.__wbg_ptr);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * Takes everyone else's round 1 packages and the round 2 packages addressed to this member
     * (both as `{"<sender identifier>": hex}`). Checks every share against its sender's commitments and
     * every proof of possession. On success returns the public result as
     * `{"groupKeyHex": ..., "sharesHex": [public share of identifier 1, 2, ...]}`; the secret share stays
     * inside this object. On failure the error names the member whose package was bad.
     * @param {string} round1_json
     * @param {string} round2_json
     * @returns {string}
     */
    finish(round1_json, round2_json) {
        let deferred4_0;
        let deferred4_1;
        try {
            const ptr0 = passStringToWasm0(round1_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(round2_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ret = wasm.wasmdkg_finish(this.__wbg_ptr, ptr0, len0, ptr1, len1);
            var ptr3 = ret[0];
            var len3 = ret[1];
            if (ret[3]) {
                ptr3 = 0; len3 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred4_0 = ptr3;
            deferred4_1 = len3;
            return getStringFromWasm0(ptr3, len3);
        } finally {
            wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
        }
    }
    /**
     * A seed-recoverable member: the same wallet and the same vault definition always give the same
     * contribution, so the share can be rebuilt later from the seed and the other members' packages (which
     * are encrypted to this member's address). `definition_hex` is the 32-byte hash of the vault's whole
     * definition, computed by the caller from the description every member checked; never the id alone.
     * @param {WasmWallet} wallet
     * @param {number} identifier
     * @param {number} n
     * @param {number} m
     * @param {string} definition_hex
     * @returns {WasmDkg}
     */
    static fromSeed(wallet, identifier, n, m, definition_hex) {
        _assertClass(wallet, WasmWallet);
        const ptr0 = passStringToWasm0(definition_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmdkg_fromSeed(wallet.__wbg_ptr, identifier, n, m, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmDkg.__wrap(ret[0]);
    }
    /**
     * Restores a member's key generation from `exportState`.
     * @param {string} state
     * @returns {WasmDkg}
     */
    static fromState(state) {
        const ptr0 = passStringToWasm0(state, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmdkg_fromState(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmDkg.__wrap(ret[0]);
    }
    /**
     * @returns {string}
     */
    get network() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmdkg_network(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * `identifier` is this member's slot + 1.
     * @param {string} network
     * @param {number} identifier
     * @param {number} n
     * @param {number} m
     */
    constructor(network, identifier, n, m) {
        const ptr0 = passStringToWasm0(network, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmdkg_new(ptr0, len0, identifier, n, m);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        WasmDkgFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * This member's public round 1 package (hex), to be broadcast.
     * @returns {string}
     */
    round1Package() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmdkg_round1Package(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Takes everyone else's round 1 packages as `{"<identifier>": hex}` and returns the round 2 packages as
     * `{"<recipient identifier>": hex}`. Each must reach only its recipient, encrypted.
     * @param {string} round1_json
     * @returns {string}
     */
    round2(round1_json) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(round1_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.wasmdkg_round2(this.__wbg_ptr, ptr0, len0);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * The round 2 packages already produced (JSON as `round2` returns it), or an empty string.
     * @returns {string}
     */
    round2Output() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmdkg_round2Output(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
}
if (Symbol.dispose) WasmDkg.prototype[Symbol.dispose] = WasmDkg.prototype.free;

/**
 * A pending GGBP-1 proof request, bound to one wallet, one origin and one challenge.
 *
 * Flow: `WasmWallet.ggbp1Request` → `addCandidate` for each spendable output → `prepare` (returns
 * the public preview the user approves) → `approve` (returns the response bytes; consumes this).
 */
export class WasmGgbp1Request {
    static __wrap(ptr) {
        const obj = Object.create(WasmGgbp1Request.prototype);
        obj.__wbg_ptr = ptr;
        WasmGgbp1RequestFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmGgbp1RequestFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmggbp1request_free(ptr, 0);
    }
    /**
     * Offers one of the wallet's outputs, with the height it was mined at. Returns whether it can
     * be disclosed; an ineligible one is ignored. The handle is only read, never kept or freed.
     * @param {WasmWalletOutput} output
     * @param {bigint} mined_height
     * @returns {boolean}
     */
    addCandidate(output, mined_height) {
        _assertClass(output, WasmWalletOutput);
        const ret = wasm.wasmggbp1request_addCandidate(this.__wbg_ptr, output.__wbg_ptr, mined_height);
        return ret !== 0;
    }
    /**
     * Builds the canonical `GGBP1R` v3 response for the outputs `prepare` chose. Consumes the
     * request, so a preparation can be approved at most once.
     * @param {bigint} now_unix_seconds
     * @returns {Uint8Array}
     */
    approve(now_unix_seconds) {
        const ptr = this.__destroy_into_raw();
        const ret = wasm.wasmggbp1request_approve(ptr, now_unix_seconds);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Why `output` cannot be disclosed, or `undefined` when it can. For the wallet's own UI only.
     * @param {WasmWalletOutput} output
     * @returns {string | undefined}
     */
    ineligibleReason(output) {
        _assertClass(output, WasmWalletOutput);
        const ret = wasm.wasmggbp1request_ineligibleReason(this.__wbg_ptr, output.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Picks the fewest confirmed, mature candidates (at most 16) that reach the threshold and
     * returns the public preview as JSON. Errors with one uniform message when that is impossible.
     * @param {bigint} tip_height
     * @param {bigint} min_confirmations
     * @returns {string}
     */
    prepare(tip_height, min_confirmations) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.wasmggbp1request_prepare(this.__wbg_ptr, tip_height, min_confirmations);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
}
if (Symbol.dispose) WasmGgbp1Request.prototype[Symbol.dispose] = WasmGgbp1Request.prototype.free;

/**
 * A Ristretto Schnorr keypair (secret + public key).
 */
export class WasmKeyPair {
    static __wrap(ptr) {
        const obj = Object.create(WasmKeyPair.prototype);
        obj.__wbg_ptr = ptr;
        WasmKeyPairFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmKeyPairFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmkeypair_free(ptr, 0);
    }
    /**
     * @param {string} hex
     * @returns {WasmKeyPair}
     */
    static fromSecretKeyHex(hex) {
        const ptr0 = passStringToWasm0(hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmkeypair_fromSecretKeyHex(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmKeyPair.__wrap(ret[0]);
    }
    /**
     * Generates a new random keypair using the platform CSPRNG.
     * @returns {WasmKeyPair}
     */
    static generate() {
        const ret = wasm.wasmkeypair_generate();
        return WasmKeyPair.__wrap(ret);
    }
    /**
     * @returns {string}
     */
    get publicKeyHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmkeypair_publicKeyHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {string}
     */
    get secretKeyHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmkeypair_secretKeyHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
}
if (Symbol.dispose) WasmKeyPair.prototype[Symbol.dispose] = WasmKeyPair.prototype.free;

/**
 * A Tari (Ristretto) Schnorr signature over a message, using Tari's domain-separated challenge.
 */
export class WasmSchnorrSignature {
    static __wrap(ptr) {
        const obj = Object.create(WasmSchnorrSignature.prototype);
        obj.__wbg_ptr = ptr;
        WasmSchnorrSignatureFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmSchnorrSignatureFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmschnorrsignature_free(ptr, 0);
    }
    /**
     * @returns {string}
     */
    get publicNonceHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmschnorrsignature_publicNonceHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Signs a message with the given secret key. The nonce is generated with the platform CSPRNG.
     * @param {string} secret_key_hex
     * @param {Uint8Array} message
     * @returns {WasmSchnorrSignature}
     */
    static sign(secret_key_hex, message) {
        const ptr0 = passStringToWasm0(secret_key_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(message, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.wasmschnorrsignature_sign(ptr0, len0, ptr1, len1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmSchnorrSignature.__wrap(ret[0]);
    }
    /**
     * @returns {string}
     */
    get signatureHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmschnorrsignature_signatureHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Verifies a signature against the public key, public nonce and signature hex values.
     * @param {string} public_key_hex
     * @param {string} public_nonce_hex
     * @param {string} signature_hex
     * @param {Uint8Array} message
     * @returns {boolean}
     */
    static verify(public_key_hex, public_nonce_hex, signature_hex, message) {
        const ptr0 = passStringToWasm0(public_key_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(public_nonce_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(signature_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passArray8ToWasm0(message, wasm.__wbindgen_malloc);
        const len3 = WASM_VECTOR_LEN;
        const ret = wasm.wasmschnorrsignature_verify(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] !== 0;
    }
}
if (Symbol.dispose) WasmSchnorrSignature.prototype[Symbol.dispose] = WasmSchnorrSignature.prototype.free;

/**
 * A signed burn plus the claim-proof material an Ootle `ClaimBurn` needs.
 */
export class WasmSignedBurn {
    static __wrap(ptr) {
        const obj = Object.create(WasmSignedBurn.prototype);
        obj.__wbg_ptr = ptr;
        WasmSignedBurnFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmSignedBurnFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmsignedburn_free(ptr, 0);
    }
    /**
     * @returns {bigint}
     */
    get amountMicro() {
        const ret = wasm.wasmsignedburn_amountMicro(this.__wbg_ptr);
        return BigInt.asUintN(64, ret);
    }
    /**
     * @returns {string | undefined}
     */
    get changeCommitmentHex() {
        const ret = wasm.wasmsignedburn_changeCommitmentHex(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * @returns {bigint | undefined}
     */
    get changeValueMicro() {
        const ret = wasm.wasmsignedburn_changeValueMicro(this.__wbg_ptr);
        return ret[0] === 0 ? undefined : BigInt.asUintN(64, ret[1]);
    }
    /**
     * The Ootle account key `P` the burn is addressed to (the proof's `burn_public_key`).
     * @returns {string}
     */
    get claimPublicKeyHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmsignedburn_claimPublicKeyHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {string}
     */
    get commitmentHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmsignedburn_commitmentHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {string}
     */
    get encryptedDataHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmsignedburn_encryptedDataHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Absolute fee in micro-Minotari.
     * @returns {bigint}
     */
    get feeMicro() {
        const ret = wasm.wasmsignedburn_feeMicro(this.__wbg_ptr);
        return BigInt.asUintN(64, ret);
    }
    /**
     * @returns {string}
     */
    get kernelExcessHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmsignedburn_kernelExcessHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {bigint}
     */
    get kernelFeeMicro() {
        const ret = wasm.wasmsignedburn_kernelFeeMicro(this.__wbg_ptr);
        return BigInt.asUintN(64, ret);
    }
    /**
     * @returns {bigint}
     */
    get kernelLockHeight() {
        const ret = wasm.wasmsignedburn_kernelLockHeight(this.__wbg_ptr);
        return BigInt.asUintN(64, ret);
    }
    /**
     * The burn kernel's excess-signature public nonce — half of the merkle-proof lookup key.
     * @returns {string}
     */
    get kernelNonceHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmsignedburn_kernelNonceHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The burn kernel's excess-signature scalar — the other half of the merkle-proof lookup key.
     * @returns {string}
     */
    get kernelSignatureHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmsignedburn_kernelSignatureHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {number}
     */
    get kernelVersion() {
        const ret = wasm.wasmsignedburn_kernelVersion(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {string}
     */
    get outputHashHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmsignedburn_outputHashHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {string}
     */
    get ownershipNonceHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmsignedburn_ownershipNonceHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {string}
     */
    get ownershipSignatureHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmsignedburn_ownershipSignatureHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {string}
     */
    get senderOffsetPublicKeyHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmsignedburn_senderOffsetPublicKeyHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Serde JSON representation of the transaction, for `submit_transaction`.
     * @returns {string}
     */
    toJson() {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.wasmsignedburn_toJson(this.__wbg_ptr);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
}
if (Symbol.dispose) WasmSignedBurn.prototype[Symbol.dispose] = WasmSignedBurn.prototype.free;

/**
 * A fully-signed transaction ready for submission to a base node.
 */
export class WasmSignedTransaction {
    static __wrap(ptr) {
        const obj = Object.create(WasmSignedTransaction.prototype);
        obj.__wbg_ptr = ptr;
        WasmSignedTransactionFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmSignedTransactionFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmsignedtransaction_free(ptr, 0);
    }
    /**
     * @returns {string | undefined}
     */
    get changeCommitmentHex() {
        const ret = wasm.wasmsignedtransaction_changeCommitmentHex(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Change returned to this wallet, if any.
     * @returns {bigint | undefined}
     */
    get changeValueMicro() {
        const ret = wasm.wasmsignedtransaction_changeValueMicro(this.__wbg_ptr);
        return ret[0] === 0 ? undefined : BigInt.asUintN(64, ret[1]);
    }
    /**
     * Absolute fee in micro-Minotari.
     * @returns {bigint}
     */
    get feeMicro() {
        const ret = wasm.wasmsignedtransaction_feeMicro(this.__wbg_ptr);
        return BigInt.asUintN(64, ret);
    }
    /**
     * Serde JSON representation of the transaction, for a middleware that maps it onto the
     * `tari.rpc.BaseNode/SubmitTransaction` gRPC request.
     * @returns {string}
     */
    toJson() {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.wasmsignedtransaction_toJson(this.__wbg_ptr);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * Protobuf-encoded `proto.types.Transaction` message.
     * @returns {Uint8Array}
     */
    toProtoBytes() {
        const ret = wasm.wasmsignedtransaction_toProtoBytes(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Protobuf-encoded `SubmitTransactionRequest` for gRPC submission.
     * @returns {Uint8Array}
     */
    toSubmitRequestBytes() {
        const ret = wasm.wasmsignedtransaction_toSubmitRequestBytes(this.__wbg_ptr);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
}
if (Symbol.dispose) WasmSignedTransaction.prototype[Symbol.dispose] = WasmSignedTransaction.prototype.free;

/**
 * A Tari address (single or dual) with encoding/decoding helpers.
 */
export class WasmTariAddress {
    static __wrap(ptr) {
        const obj = Object.create(WasmTariAddress.prototype);
        obj.__wbg_ptr = ptr;
        WasmTariAddressFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmTariAddressFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmtariaddress_free(ptr, 0);
    }
    /**
     * @returns {number}
     */
    get featureBits() {
        const ret = wasm.wasmtariaddress_featureBits(this.__wbg_ptr);
        return ret;
    }
    /**
     * @returns {string[]}
     */
    get features() {
        const ret = wasm.wasmtariaddress_features(this.__wbg_ptr);
        var v1 = getArrayJsValueFromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 4, 4);
        return v1;
    }
    /**
     * @param {string} s
     * @returns {WasmTariAddress}
     */
    static fromBase58(s) {
        const ptr0 = passStringToWasm0(s, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmtariaddress_fromBase58(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmTariAddress.__wrap(ret[0]);
    }
    /**
     * @param {Uint8Array} bytes
     * @returns {WasmTariAddress}
     */
    static fromBytes(bytes) {
        const ptr0 = passArray8ToWasm0(bytes, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmtariaddress_fromBytes(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmTariAddress.__wrap(ret[0]);
    }
    /**
     * @param {string} emoji
     * @returns {WasmTariAddress}
     */
    static fromEmoji(emoji) {
        const ptr0 = passStringToWasm0(emoji, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmtariaddress_fromEmoji(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmTariAddress.__wrap(ret[0]);
    }
    /**
     * @param {string} s
     * @returns {WasmTariAddress}
     */
    static fromHex(s) {
        const ptr0 = passStringToWasm0(s, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmtariaddress_fromHex(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmTariAddress.__wrap(ret[0]);
    }
    /**
     * @returns {boolean}
     */
    get isSingle() {
        const ret = wasm.wasmtariaddress_isSingle(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @returns {string}
     */
    get network() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmtariaddress_network(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @param {string} view_key_hex
     * @param {string} spend_key_hex
     * @param {string} network
     * @param {number} features
     * @returns {WasmTariAddress}
     */
    static newDual(view_key_hex, spend_key_hex, network, features) {
        const ptr0 = passStringToWasm0(view_key_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(spend_key_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(network, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.wasmtariaddress_newDual(ptr0, len0, ptr1, len1, ptr2, len2, features);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmTariAddress.__wrap(ret[0]);
    }
    /**
     * @param {string} spend_key_hex
     * @param {string} network
     * @param {number} features
     * @returns {WasmTariAddress}
     */
    static newSingle(spend_key_hex, network, features) {
        const ptr0 = passStringToWasm0(spend_key_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(network, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.wasmtariaddress_newSingle(ptr0, len0, ptr1, len1, features);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmTariAddress.__wrap(ret[0]);
    }
    /**
     * The payment id carried by this address, empty when it is a plain address.
     * @returns {Uint8Array}
     */
    get paymentId() {
        const ret = wasm.wasmtariaddress_paymentId(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {string}
     */
    get spendKeyHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmtariaddress_spendKeyHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {string}
     */
    toBase58() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmtariaddress_toBase58(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {Uint8Array}
     */
    toBytes() {
        const ret = wasm.wasmtariaddress_toBytes(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * @returns {string}
     */
    toEmoji() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmtariaddress_toEmoji(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {string}
     */
    toHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmtariaddress_toHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {string}
     */
    toString() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmtariaddress_toString(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {string | undefined}
     */
    get viewKeyHex() {
        const ret = wasm.wasmtariaddress_viewKeyHex(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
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
     * @param {Uint8Array} payment_id
     * @returns {WasmTariAddress}
     */
    withPaymentId(payment_id) {
        const ptr0 = passArray8ToWasm0(payment_id, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmtariaddress_withPaymentId(this.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmTariAddress.__wrap(ret[0]);
    }
}
if (Symbol.dispose) WasmTariAddress.prototype[Symbol.dispose] = WasmTariAddress.prototype.free;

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
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmTxBuilderFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmtxbuilder_free(ptr, 0);
    }
    /**
     * Adds a spendable output as a COMPACT input, referencing the spent output by its
     * chain-stored hash only.
     *
     * Only valid where the consumer hydrates compact inputs from its own database (block
     * propagation and block validation). The mempool does NOT, so a transaction built this way is
     * rejected by `SubmitTransaction`; use `addInput` for anything submitted to a base node.
     * Falls back to a full input when the output has no known chain hash.
     * @param {WasmWalletOutput} input
     */
    addCompactInput(input) {
        _assertClass(input, WasmWalletOutput);
        wasm.wasmtxbuilder_addCompactInput(this.__wbg_ptr, input.__wbg_ptr);
    }
    /**
     * Adds a spendable output (from this wallet) to be consumed by the transaction.
     *
     * The output is spent as a FULL input, carrying all of the spent output's data. A base node
     * only hydrates compact inputs while validating a *block* body, so a transaction submitted to
     * its mempool must carry the data itself — see `addCompactInput`.
     * @param {WasmWalletOutput} input
     */
    addInput(input) {
        _assertClass(input, WasmWalletOutput);
        wasm.wasmtxbuilder_addInput(this.__wbg_ptr, input.__wbg_ptr);
    }
    /**
     * Adds a recipient; `address` may be emoji, base58 or hex. Must be a dual/one-sided address.
     * @param {string} address
     * @param {bigint} amount_micro
     */
    addRecipient(address, amount_micro) {
        const ptr0 = passStringToWasm0(address, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmtxbuilder_addRecipient(this.__wbg_ptr, ptr0, len0, amount_micro);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Produces the fully-signed transaction (range proofs included).
     * @returns {WasmSignedTransaction}
     */
    build() {
        const ptr = this.__destroy_into_raw();
        const ret = wasm.wasmtxbuilder_build(ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmSignedTransaction.__wrap(ret[0]);
    }
    /**
     * @param {WasmWallet} wallet
     */
    constructor(wallet) {
        _assertClass(wallet, WasmWallet);
        const ret = wasm.wasmtxbuilder_new(wallet.__wbg_ptr);
        this.__wbg_ptr = ret;
        WasmTxBuilderFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @param {bigint} fee_per_gram_micro
     */
    withFeePerGram(fee_per_gram_micro) {
        wasm.wasmtxbuilder_withFeePerGram(this.__wbg_ptr, fee_per_gram_micro);
    }
    /**
     * @param {bigint} lock_height
     */
    withLockHeight(lock_height) {
        wasm.wasmtxbuilder_withLockHeight(this.__wbg_ptr, lock_height);
    }
    /**
     * Includes this wallet's own address in the recipient's memo, so they can see who paid.
     *
     * Off by default. A one-sided payment reveals nothing about its sender on chain, and this
     * deliberately gives that up: anyone who can read the recipient's view key — the recipient,
     * or whoever they show it to — learns the payment came from this wallet. It cannot be undone
     * once the transaction is broadcast.
     * @param {boolean} reveal
     */
    withSenderRevealed(reveal) {
        wasm.wasmtxbuilder_withSenderRevealed(this.__wbg_ptr, reveal);
    }
    /**
     * Sets the current chain tip so the correct consensus-constants epoch is used.
     * @param {bigint} tip_height
     */
    withTipHeight(tip_height) {
        wasm.wasmtxbuilder_withTipHeight(this.__wbg_ptr, tip_height);
    }
}
if (Symbol.dispose) WasmTxBuilder.prototype[Symbol.dispose] = WasmTxBuilder.prototype.free;

/**
 * Coordinator-side state: holds one-time mask nonces and assembles the final transaction.
 */
export class WasmVaultAssembler {
    static __wrap(ptr) {
        const obj = Object.create(WasmVaultAssembler.prototype);
        obj.__wbg_ptr = ptr;
        WasmVaultAssemblerFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmVaultAssemblerFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmvaultassembler_free(ptr, 0);
    }
    /**
     * Names the members whose partial signature does not verify, as a JSON array of policy member
     * indexes (empty when all verify). Fails if the round itself does not verify. Public data only;
     * it does not use or consume the one-time nonces, so it is safe to call after a failed `finalize`.
     * @param {string} proposal_json
     * @param {string} receipt_json
     * @param {string} gates_json
     * @param {string} partials_json
     * @param {string} reveals_json
     * @param {string} commitments_json
     * @returns {string}
     */
    badPartials(proposal_json, receipt_json, gates_json, partials_json, reveals_json, commitments_json) {
        let deferred8_0;
        let deferred8_1;
        try {
            const ptr0 = passStringToWasm0(proposal_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(receipt_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(gates_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(partials_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passStringToWasm0(reveals_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passStringToWasm0(commitments_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len5 = WASM_VECTOR_LEN;
            const ret = wasm.wasmvaultassembler_badPartials(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5);
            var ptr7 = ret[0];
            var len7 = ret[1];
            if (ret[3]) {
                ptr7 = 0; len7 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred8_0 = ptr7;
            deferred8_1 = len7;
            return getStringFromWasm0(ptr7, len7);
        } finally {
            wasm.__wbindgen_free(deferred8_0, deferred8_1, 1);
        }
    }
    /**
     * The new vault deposit created by a finished sweep's change output, as
     * `{outputJson, inputMaskHex, valueMicro}`, or nothing if the sweep had no change. The output
     * is verified to be locked to this policy and to open to the session's change terms.
     * @param {string} transaction_json
     * @returns {string | undefined}
     */
    changeDeposit(transaction_json) {
        const ptr0 = passStringToWasm0(transaction_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmvaultassembler_changeDeposit(this.__wbg_ptr, ptr0, len0);
        if (ret[3]) {
            throw takeFromExternrefTable0(ret[2]);
        }
        let v2;
        if (ret[0] !== 0) {
            v2 = getStringFromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v2;
    }
    /**
     * The secret mask nonces for `restore`. Treat as a group secret (see `MaskNonces::to_hex`).
     * @returns {string}
     */
    exportNonces() {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.wasmvaultassembler_exportNonces(this.__wbg_ptr);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * Verifies partials and assembles a validated transaction. Consumes the mask nonces.
     * @param {string} proposal_json
     * @param {string} receipt_json
     * @param {string} gates_json
     * @param {string} partials_json
     * @param {string} reveals_json
     * @param {string} commitments_json
     * @param {bigint} height
     * @returns {string}
     */
    finalize(proposal_json, receipt_json, gates_json, partials_json, reveals_json, commitments_json, height) {
        let deferred8_0;
        let deferred8_1;
        try {
            const ptr0 = passStringToWasm0(proposal_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(receipt_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(gates_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len2 = WASM_VECTOR_LEN;
            const ptr3 = passStringToWasm0(partials_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len3 = WASM_VECTOR_LEN;
            const ptr4 = passStringToWasm0(reveals_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len4 = WASM_VECTOR_LEN;
            const ptr5 = passStringToWasm0(commitments_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len5 = WASM_VECTOR_LEN;
            const ret = wasm.wasmvaultassembler_finalize(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, ptr5, len5, height);
            var ptr7 = ret[0];
            var len7 = ret[1];
            if (ret[3]) {
                ptr7 = 0; len7 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred8_0 = ptr7;
            deferred8_1 = len7;
            return getStringFromWasm0(ptr7, len7);
        } finally {
            wasm.__wbindgen_free(deferred8_0, deferred8_1, 1);
        }
    }
    /**
     * Imports the vault input commitment mask. Stays inside this object.
     * @param {string} mask_hex
     */
    importInputMask(mask_hex) {
        const ptr0 = passStringToWasm0(mask_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmvaultassembler_importInputMask(this.__wbg_ptr, ptr0, len0);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Creates a sweep session and binds the one-time mask nonces inside this object.
     * @param {string} policy_record
     * @param {string} quorum_json
     * @param {string} attempt_hex
     * @param {string} input_json
     * @param {string} recipient
     * @param {bigint} amount_micro
     * @param {bigint} fee_micro
     */
    constructor(policy_record, quorum_json, attempt_hex, input_json, recipient, amount_micro, fee_micro) {
        const ptr0 = passStringToWasm0(policy_record, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(quorum_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(attempt_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(input_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(recipient, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len4 = WASM_VECTOR_LEN;
        const ret = wasm.wasmvaultassembler_new(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, amount_micro, fee_micro);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        WasmVaultAssemblerFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Builds the proposed sweep from both reveals.
     * @param {string} reveals_json
     * @param {string} commitments_json
     * @returns {string}
     */
    propose(reveals_json, commitments_json) {
        let deferred4_0;
        let deferred4_1;
        try {
            const ptr0 = passStringToWasm0(reveals_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(commitments_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ret = wasm.wasmvaultassembler_propose(this.__wbg_ptr, ptr0, len0, ptr1, len1);
            var ptr3 = ret[0];
            var len3 = ret[1];
            if (ret[3]) {
                ptr3 = 0; len3 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred4_0 = ptr3;
            deferred4_1 = len3;
            return getStringFromWasm0(ptr3, len3);
        } finally {
            wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
        }
    }
    /**
     * The payment output of a proposal (the one the recipient must confirm), as output JSON.
     * With change the output order is by commitment, so callers must not assume an index.
     * @param {string} proposal_json
     * @returns {string}
     */
    recipientOutput(proposal_json) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(proposal_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.wasmvaultassembler_recipientOutput(this.__wbg_ptr, ptr0, len0);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * Rebuilds an assembler for an existing session from its exported secret nonces, so that any
     * holder of the group's secrets can finish a sweep whose proposer has gone offline. The
     * nonces must open the mask commitments in the session or the call fails.
     * @param {string} policy_record
     * @param {string} session_json
     * @param {string} nonces_json
     * @returns {WasmVaultAssembler}
     */
    static restore(policy_record, session_json, nonces_json) {
        const ptr0 = passStringToWasm0(policy_record, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(session_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(nonces_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.wasmvaultassembler_restore(ptr0, len0, ptr1, len1, ptr2, len2);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmVaultAssembler.__wrap(ret[0]);
    }
    /**
     * Independently recomputes the session id from reviewed proposal bytes.
     * @param {string} proposal_json
     * @param {string} input_mask_hex
     * @returns {string}
     */
    reviewSessionId(proposal_json, input_mask_hex) {
        let deferred4_0;
        let deferred4_1;
        try {
            const ptr0 = passStringToWasm0(proposal_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(input_mask_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ret = wasm.wasmvaultassembler_reviewSessionId(this.__wbg_ptr, ptr0, len0, ptr1, len1);
            var ptr3 = ret[0];
            var len3 = ret[1];
            if (ret[3]) {
                ptr3 = 0; len3 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred4_0 = ptr3;
            deferred4_1 = len3;
            return getStringFromWasm0(ptr3, len3);
        } finally {
            wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
        }
    }
    /**
     * Session JSON for the signers. Includes only public mask commitments (and, for a sweep with
     * change, the change amount and mask, which every member of the group needs).
     * @returns {string}
     */
    sessionJson() {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.wasmvaultassembler_sessionJson(this.__wbg_ptr);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * Gives the assembler the vault's audit secret. `finalize` re-runs the same review as a signer,
     * including the audit check on change, so it needs the secret for an audit policy.
     * @param {string} secret_hex
     */
    setAuditSecret(secret_hex) {
        const ptr0 = passStringToWasm0(secret_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmvaultassembler_setAuditSecret(this.__wbg_ptr, ptr0, len0);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * @param {string} record
     * @param {string} transaction
     * @param {bigint} height
     */
    static validateFinal(record, transaction, height) {
        const ptr0 = passStringToWasm0(record, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(transaction, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.wasmvaultassembler_validateFinal(ptr0, len0, ptr1, len1, height);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Declares that this payment goes ahead without the recipient wallet's receipt. Must be called
     * before `sessionJson` is shared; it is part of the session id.
     */
    waiveReceipt() {
        wasm.wasmvaultassembler_waiveReceipt(this.__wbg_ptr);
    }
    /**
     * Like the constructor, but spends only part of the deposit: `amount_micro` goes to the
     * recipient and `change_micro` returns to the vault as a new deposit. The deposit's value must
     * be exactly amount + fee + change (the input mask commitment check enforces it).
     * @param {string} policy_record
     * @param {string} quorum_json
     * @param {string} attempt_hex
     * @param {string} input_json
     * @param {string} recipient
     * @param {bigint} amount_micro
     * @param {bigint} fee_micro
     * @param {bigint} change_micro
     * @returns {WasmVaultAssembler}
     */
    static withChange(policy_record, quorum_json, attempt_hex, input_json, recipient, amount_micro, fee_micro, change_micro) {
        const ptr0 = passStringToWasm0(policy_record, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(quorum_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(attempt_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(input_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(recipient, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len4 = WASM_VECTOR_LEN;
        const ret = wasm.wasmvaultassembler_withChange(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, amount_micro, fee_micro, change_micro);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmVaultAssembler.__wrap(ret[0]);
    }
}
if (Symbol.dispose) WasmVaultAssembler.prototype[Symbol.dispose] = WasmVaultAssembler.prototype.free;

/**
 * Collects wallet inputs and funds a policy-script vault UTXO.
 */
export class WasmVaultFundingBuilder {
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmVaultFundingBuilderFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmvaultfundingbuilder_free(ptr, 0);
    }
    /**
     * Adds a spendable wallet output to fund the vault.
     * @param {WasmWalletOutput} input
     */
    addInput(input) {
        _assertClass(input, WasmWalletOutput);
        wasm.wasmvaultfundingbuilder_addInput(this.__wbg_ptr, input.__wbg_ptr);
    }
    /**
     * Returns transaction and deposit JSON, including the input mask needed for future vault spends.
     * @returns {string}
     */
    build() {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.wasmvaultfundingbuilder_build(this.__wbg_ptr);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * Creates a funding builder from a spending wallet and a verified policy record.
     * @param {WasmWallet} wallet
     * @param {string} policy_record
     */
    constructor(wallet, policy_record) {
        _assertClass(wallet, WasmWallet);
        const ptr0 = passStringToWasm0(policy_record, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmvaultfundingbuilder_new(wallet.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        WasmVaultFundingBuilderFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Sets the vault deposit value in micro-Minotari.
     * @param {bigint} amount_micro
     */
    withAmount(amount_micro) {
        wasm.wasmvaultfundingbuilder_withAmount(this.__wbg_ptr, amount_micro);
    }
    /**
     * Gives the builder the vault's audit secret. Needed, and checked against the policy, when the
     * vault has an audit key.
     * @param {string} secret_hex
     */
    withAuditSecret(secret_hex) {
        const ptr0 = passStringToWasm0(secret_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmvaultfundingbuilder_withAuditSecret(this.__wbg_ptr, ptr0, len0);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Sets the total transaction fee in micro-Minotari, not a per-gram rate.
     * @param {bigint} fee_micro
     */
    withFee(fee_micro) {
        wasm.wasmvaultfundingbuilder_withFee(this.__wbg_ptr, fee_micro);
    }
}
if (Symbol.dispose) WasmVaultFundingBuilder.prototype[Symbol.dispose] = WasmVaultFundingBuilder.prototype.free;

/**
 * Per-signer round state. Nonces stay internal; member secrets can be explicitly exported for backup.
 */
export class WasmVaultSigner {
    static __wrap(ptr) {
        const obj = Object.create(WasmVaultSigner.prototype);
        obj.__wbg_ptr = ptr;
        WasmVaultSignerFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmVaultSignerFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmvaultsigner_free(ptr, 0);
    }
    /**
     * Approves the reviewed proposal and produces the TariScript gate signature.
     * @param {string} proposal_json
     * @param {string} receipt_json
     * @param {string} reveals_json
     * @returns {string}
     */
    approve(proposal_json, receipt_json, reveals_json) {
        let deferred5_0;
        let deferred5_1;
        try {
            const ptr0 = passStringToWasm0(proposal_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(receipt_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(reveals_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len2 = WASM_VECTOR_LEN;
            const ret = wasm.wasmvaultsigner_approve(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2);
            var ptr4 = ret[0];
            var len4 = ret[1];
            if (ret[3]) {
                ptr4 = 0; len4 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred5_0 = ptr4;
            deferred5_1 = len4;
            return getStringFromWasm0(ptr4, len4);
        } finally {
            wasm.__wbindgen_free(deferred5_0, deferred5_1, 1);
        }
    }
    /**
     * Round 1: produce the signing commitment. Idempotent for identical request bytes.
     * @param {string} session_json
     * @returns {string}
     */
    beginRound(session_json) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(session_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.wasmvaultsigner_beginRound(this.__wbg_ptr, ptr0, len0);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * Binds this signer to a verified policy record and member slot.
     * @param {string} policy_record
     * @param {number} member_index
     * @returns {string}
     */
    bind(policy_record, member_index) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(policy_record, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.wasmvaultsigner_bind(this.__wbg_ptr, ptr0, len0, member_index);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * Signs a proof of possession over the policy enrollment id.
     * @param {string} members_json
     * @param {number} threshold
     * @returns {string}
     */
    enrollmentProof(members_json, threshold) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(members_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.wasmvaultsigner_enrollmentProof(this.__wbg_ptr, ptr0, len0, threshold);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * A member's proof of possession for a threshold policy: signed with this signer's share over the
     * threshold policy id, which covers the group key and every public share. `audit_key_hex` may be empty.
     * @param {string} shares_json
     * @param {number} threshold
     * @param {string} group_key_hex
     * @param {string} audit_key_hex
     * @returns {string}
     */
    enrollmentProofThreshold(shares_json, threshold, group_key_hex, audit_key_hex) {
        let deferred5_0;
        let deferred5_1;
        try {
            const ptr0 = passStringToWasm0(shares_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(group_key_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(audit_key_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len2 = WASM_VECTOR_LEN;
            const ret = wasm.wasmvaultsigner_enrollmentProofThreshold(this.__wbg_ptr, ptr0, len0, threshold, ptr1, len1, ptr2, len2);
            var ptr4 = ret[0];
            var len4 = ret[1];
            if (ret[3]) {
                ptr4 = 0; len4 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred5_0 = ptr4;
            deferred5_1 = len4;
            return getStringFromWasm0(ptr4, len4);
        } finally {
            wasm.__wbindgen_free(deferred5_0, deferred5_1, 1);
        }
    }
    /**
     * As `enrollmentProof`, for a policy that carries an audit public key.
     * @param {string} members_json
     * @param {number} threshold
     * @param {string} audit_key_hex
     * @returns {string}
     */
    enrollmentProofWithAudit(members_json, threshold, audit_key_hex) {
        let deferred4_0;
        let deferred4_1;
        try {
            const ptr0 = passStringToWasm0(members_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(audit_key_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ret = wasm.wasmvaultsigner_enrollmentProofWithAudit(this.__wbg_ptr, ptr0, len0, threshold, ptr1, len1);
            var ptr3 = ret[0];
            var len3 = ret[1];
            if (ret[3]) {
                ptr3 = 0; len3 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred4_0 = ptr3;
            deferred4_1 = len3;
            return getStringFromWasm0(ptr3, len3);
        } finally {
            wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
        }
    }
    /**
     * This round's state, for sealed storage so the round can continue after the page closes. It holds
     * one-time secrets: store it sealed, and store it BEFORE posting what the step that produced it made,
     * so a restored signer can only ever repeat an output, never make a second, different one. After
     * `sign` it holds no secrets. Fails when no round has started.
     * @returns {string}
     */
    exportRound() {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.wasmvaultsigner_exportRound(this.__wbg_ptr);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * Exports the member secret for sealed backup. Do not leave this value in JS state.
     * @returns {string}
     */
    exportSecretKeyHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmvaultsigner_exportSecretKeyHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Eight-character key fingerprint for display, not proof of identity.
     * @returns {string}
     */
    get fingerprint() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmvaultsigner_fingerprint(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Restores a member key previously exported for sealed backup only.
     * @param {string} network
     * @param {string} secret
     * @returns {WasmVaultSigner}
     */
    static fromSecretKeyHex(network, secret) {
        const ptr0 = passStringToWasm0(network, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(secret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.wasmvaultsigner_fromSecretKeyHex(ptr0, len0, ptr1, len1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmVaultSigner.__wrap(ret[0]);
    }
    /**
     * The signer for this wallet in one vault: the key is calculated from the wallet seed and the
     * vault id, so it can always be re-created from the seed (see `WasmWallet`'s derivation).
     * @param {WasmWallet} wallet
     * @param {string} vault_id_hex
     * @returns {WasmVaultSigner}
     */
    static fromWallet(wallet, vault_id_hex) {
        _assertClass(wallet, WasmWallet);
        const ptr0 = passStringToWasm0(vault_id_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmvaultsigner_fromWallet(wallet.__wbg_ptr, ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmVaultSigner.__wrap(ret[0]);
    }
    /**
     * Imports the vault input commitment mask (deposit record). Stays inside this object.
     * @param {string} mask_hex
     */
    importInputMask(mask_hex) {
        const ptr0 = passStringToWasm0(mask_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmvaultsigner_importInputMask(this.__wbg_ptr, ptr0, len0);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Continues a round from `exportRound`'s record. The signer must be bound (and given its audit
     * secret and the input mask, as for `approve`). Every stored part is checked again: the public
     * shares against the secrets, the commitment against this member's key, and an approval by
     * reviewing the proposal again. Returns the stage reached.
     * @param {string} record
     * @returns {string}
     */
    importRound(record) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(record, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.wasmvaultsigner_importRound(this.__wbg_ptr, ptr0, len0);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * Network this signer is bound to.
     * @returns {string}
     */
    get network() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmvaultsigner_network(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Generates an independent member key. The secret stays inside this object.
     * @param {string} network
     */
    constructor(network) {
        const ptr0 = passStringToWasm0(network, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmvaultsigner_new(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        WasmVaultSignerFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * Member public key encoded as compressed Ristretto hex.
     * @returns {string}
     */
    get publicKeyHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmvaultsigner_publicKeyHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Round 2: open the commitment after both commitments are collected.
     * @param {string} commitments_json
     * @returns {string}
     */
    reveal(commitments_json) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(commitments_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.wasmvaultsigner_reveal(this.__wbg_ptr, ptr0, len0);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * Independently reviews the proposed sweep. Returns display data only.
     * @param {string} session_json
     * @param {string} proposal_json
     * @returns {string}
     */
    review(session_json, proposal_json) {
        let deferred4_0;
        let deferred4_1;
        try {
            const ptr0 = passStringToWasm0(session_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(proposal_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ret = wasm.wasmvaultsigner_review(this.__wbg_ptr, ptr0, len0, ptr1, len1);
            var ptr3 = ret[0];
            var len3 = ret[1];
            if (ret[3]) {
                ptr3 = 0; len3 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred4_0 = ptr3;
            deferred4_1 = len3;
            return getStringFromWasm0(ptr3, len3);
        } finally {
            wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
        }
    }
    /**
     * Gives this signer the vault's audit secret. It must match the audit key in the bound policy.
     * With it the signer checks, before approving, that any change output can be read with the
     * audit key. Without it, a signer refuses any sweep with change under an audit policy.
     * @param {string} secret_hex
     */
    setAuditSecret(secret_hex) {
        const ptr0 = passStringToWasm0(secret_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmvaultsigner_setAuditSecret(this.__wbg_ptr, ptr0, len0);
        if (ret[1]) {
            throw takeFromExternrefTable0(ret[0]);
        }
    }
    /**
     * Produces the script/metadata partial. Consumes the signer's one-time nonces.
     * @param {string} gates_json
     * @returns {string}
     */
    sign(gates_json) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(gates_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.wasmvaultsigner_sign(this.__wbg_ptr, ptr0, len0);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
}
if (Symbol.dispose) WasmVaultSigner.prototype[Symbol.dispose] = WasmVaultSigner.prototype.free;

/**
 * A verified output value and memo, without spending authority. Free the handle after use.
 */
export class WasmViewedOutput {
    static __wrap(ptr) {
        const obj = Object.create(WasmViewedOutput.prototype);
        obj.__wbg_ptr = ptr;
        WasmViewedOutputFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmViewedOutputFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmviewedoutput_free(ptr, 0);
    }
    /**
     * Commitment encoded as lowercase hex.
     * @returns {string}
     */
    get commitmentHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmviewedoutput_commitmentHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Complete serialized memo, including its type and payment ID.
     * @returns {Uint8Array}
     */
    get memoBytes() {
        const ret = wasm.wasmviewedoutput_memoBytes(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Raw payment ID bytes from the memo.
     * @returns {Uint8Array}
     */
    get paymentId() {
        const ret = wasm.wasmviewedoutput_paymentId(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * Payment ID as UTF-8 text, or undefined if decoding fails.
     * @returns {string | undefined}
     */
    get paymentIdText() {
        const ret = wasm.wasmviewedoutput_paymentIdText(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Sender-reported fee in microMinotari, when present in the memo.
     * @returns {bigint | undefined}
     */
    get senderFeeMicro() {
        const ret = wasm.wasmviewedoutput_senderFeeMicro(this.__wbg_ptr);
        return ret[0] === 0 ? undefined : BigInt.asUintN(64, ret[1]);
    }
    /**
     * Transaction type label reported by the memo.
     * @returns {string}
     */
    get txType() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmviewedoutput_txType(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Recovered value in microMinotari, verified against the commitment.
     * @returns {bigint}
     */
    get valueMicro() {
        const ret = wasm.wasmviewedoutput_valueMicro(this.__wbg_ptr);
        return BigInt.asUintN(64, ret);
    }
}
if (Symbol.dispose) WasmViewedOutput.prototype[Symbol.dispose] = WasmViewedOutput.prototype.free;

/**
 * A self-contained Tari wallet capable of building fully-signed L1 transactions entirely in WASM.
 *
 * Keys are derived from a CipherSeed; the seed can be exported/imported as an enciphered hex blob
 * (no passphrase) for persistence. Recipients must be dual ("one-sided") addresses since payments
 * are constructed as stealth one-sided transactions.
 */
export class WasmWallet {
    static __wrap(ptr) {
        const obj = Object.create(WasmWallet.prototype);
        obj.__wbg_ptr = ptr;
        WasmWalletFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmWalletFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmwallet_free(ptr, 0);
    }
    /**
     * @returns {boolean}
     */
    get canSpend() {
        const ret = wasm.wasmwallet_canSpend(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * Confirms recipient recovery only; this does not authorize the vault input.
     * @param {string} session_id_hex
     * @param {string} recipient_address
     * @param {string} output_json
     * @param {bigint} expected_amount_micro
     * @returns {string}
     */
    confirmVaultRecipient(session_id_hex, recipient_address, output_json, expected_amount_micro) {
        let deferred5_0;
        let deferred5_1;
        try {
            const ptr0 = passStringToWasm0(session_id_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(recipient_address, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ptr2 = passStringToWasm0(output_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len2 = WASM_VECTOR_LEN;
            const ret = wasm.wasmwallet_confirmVaultRecipient(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, expected_amount_micro);
            var ptr4 = ret[0];
            var len4 = ret[1];
            if (ret[3]) {
                ptr4 = 0; len4 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred5_0 = ptr4;
            deferred5_1 = len4;
            return getStringFromWasm0(ptr4, len4);
        } finally {
            wasm.__wbindgen_free(deferred5_0, deferred5_1, 1);
        }
    }
    /**
     * Creates a fresh spendable UTXO handle owned by this wallet (useful for testing flows and
     * self-transfer construction before on-chain confirmation).
     * @param {bigint} value_micro
     * @returns {WasmWalletOutput}
     */
    createSelfUtxo(value_micro) {
        const ret = wasm.wasmwallet_createSelfUtxo(this.__wbg_ptr, value_micro);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmWalletOutput.__wrap(ret[0]);
    }
    /**
     * Creates a vault input: a policy-script UTXO plus the commitment mask for the deposit record.
     * The returned `inputMaskHex` is a secret — seal it and do not leave it in JS state.
     * @param {string} policy_record
     * @param {bigint} value_micro
     * @returns {string}
     */
    createVaultInput(policy_record, value_micro) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(policy_record, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.wasmwallet_createVaultInput(this.__wbg_ptr, ptr0, len0, value_micro);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * Debug: hashes range-proof hex with Tari's domain hasher (matches chain rangeproof_hash).
     * @param {string} range_proof_hex
     * @returns {string}
     */
    static debugHashRangeProof(range_proof_hex) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(range_proof_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.wasmwallet_debugHashRangeProof(ptr0, len0);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * @returns {string}
     */
    exportPrivateViewKeyHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmwallet_exportPrivateViewKeyHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Restores a wallet from an enciphered seed blob (see `getBackupHex`).
     * @param {string} backup_hex
     * @param {string} network
     * @returns {WasmWallet}
     */
    static fromBackupHex(backup_hex, network) {
        const ptr0 = passStringToWasm0(backup_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(network, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.wasmwallet_fromBackupHex(ptr0, len0, ptr1, len1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmWallet.__wrap(ret[0]);
    }
    /**
     * @param {string} private_view_key_hex
     * @param {string} address
     * @returns {WasmWallet}
     */
    static fromViewKeyAndAddress(private_view_key_hex, address) {
        const ptr0 = passStringToWasm0(private_view_key_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(address, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.wasmwallet_fromViewKeyAndAddress(ptr0, len0, ptr1, len1);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmWallet.__wrap(ret[0]);
    }
    /**
     * @param {string} private_view_key_hex
     * @param {string} public_spend_key_hex
     * @param {string} network
     * @returns {WasmWallet}
     */
    static fromViewKeyHex(private_view_key_hex, public_spend_key_hex, network) {
        const ptr0 = passStringToWasm0(private_view_key_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(public_spend_key_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(network, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.wasmwallet_fromViewKeyHex(ptr0, len0, ptr1, len1, ptr2, len2);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmWallet.__wrap(ret[0]);
    }
    /**
     * The wallet's own dual one-sided payment address.
     * @returns {WasmTariAddress}
     */
    getAddress() {
        const ret = wasm.wasmwallet_getAddress(this.__wbg_ptr);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmTariAddress.__wrap(ret[0]);
    }
    /**
     * Exports the wallet seed as an enciphered hex blob for persistence.
     * @returns {string}
     */
    getBackupHex() {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.wasmwallet_getBackupHex(this.__wbg_ptr);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * Opens a proof request for `challenge` (the 223 canonical bytes) from `origin`. See
     * `request_ggbp1` for what it rejects.
     * @param {string} origin
     * @param {Uint8Array} challenge
     * @param {bigint} now_unix_seconds
     * @returns {WasmGgbp1Request}
     */
    ggbp1Request(origin, challenge, now_unix_seconds) {
        const ptr0 = passStringToWasm0(origin, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passArray8ToWasm0(challenge, wasm.__wbindgen_malloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.wasmwallet_ggbp1Request(this.__wbg_ptr, ptr0, len0, ptr1, len1, now_unix_seconds);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmGgbp1Request.__wrap(ret[0]);
    }
    /**
     * This wallet's GGBP-1 subject public key for `origin` (hex). A gate puts it in its challenge
     * as `subject_authentication_public_key`.
     * @param {string} origin
     * @returns {string}
     */
    ggbp1SubjectPublicKey(origin) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(origin, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.wasmwallet_ggbp1SubjectPublicKey(this.__wbg_ptr, ptr0, len0);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * Recovers a spendable output owned by this wallet from scanned chain data.
     *
     * The encrypted value/mask are decrypted internally (view-key and DH stealth flows), verified
     * against the commitment, and the resulting UTXO becomes spendable by `WasmTxBuilder`.
     * @param {string} commitment_hex
     * @param {string} encrypted_data_hex
     * @param {string} sender_offset_pub_hex
     * @param {string} script_hex
     * @param {string} metadata_sig_hex
     * @param {bigint} minimum_value_promise_micro
     * @param {bigint} maturity
     * @param {number} output_type_byte
     * @param {number} range_proof_type_byte
     * @param {string} coinbase_extra_hex
     * @param {string} covenant_hex
     * @param {string} range_proof_hex
     * @param {string} output_hash_hex
     * @returns {WasmWalletOutput}
     */
    importScannedOutput(commitment_hex, encrypted_data_hex, sender_offset_pub_hex, script_hex, metadata_sig_hex, minimum_value_promise_micro, maturity, output_type_byte, range_proof_type_byte, coinbase_extra_hex, covenant_hex, range_proof_hex, output_hash_hex) {
        const ptr0 = passStringToWasm0(commitment_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(encrypted_data_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(sender_offset_pub_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(script_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ptr4 = passStringToWasm0(metadata_sig_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len4 = WASM_VECTOR_LEN;
        const ptr5 = passStringToWasm0(coinbase_extra_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len5 = WASM_VECTOR_LEN;
        const ptr6 = passStringToWasm0(covenant_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len6 = WASM_VECTOR_LEN;
        const ptr7 = passStringToWasm0(range_proof_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len7 = WASM_VECTOR_LEN;
        const ptr8 = passStringToWasm0(output_hash_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len8 = WASM_VECTOR_LEN;
        const ret = wasm.wasmwallet_importScannedOutput(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4, minimum_value_promise_micro, maturity, output_type_byte, range_proof_type_byte, ptr5, len5, ptr6, len6, ptr7, len7, ptr8, len8);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmWalletOutput.__wrap(ret[0]);
    }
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
     * @param {string} commitment_hex
     * @param {string} encrypted_data_hex
     * @param {string} sender_offset_pub_hex
     * @returns {boolean}
     */
    isOutputMine(commitment_hex, encrypted_data_hex, sender_offset_pub_hex) {
        const ptr0 = passStringToWasm0(commitment_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(encrypted_data_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(sender_offset_pub_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.wasmwallet_isOutputMine(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return ret[0] !== 0;
    }
    /**
     * @returns {boolean}
     */
    get isViewOnly() {
        const ret = wasm.wasmwallet_isViewOnly(this.__wbg_ptr);
        return ret !== 0;
    }
    /**
     * @param {string} network
     */
    constructor(network) {
        const ptr0 = passStringToWasm0(network, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.wasmwallet_new(ptr0, len0);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        this.__wbg_ptr = ret[0];
        WasmWalletFinalization.register(this, this.__wbg_ptr, this);
        return this;
    }
    /**
     * @returns {string}
     */
    get publicSpendKeyHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmwallet_publicSpendKeyHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * @returns {string}
     */
    get publicViewKeyHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmwallet_publicViewKeyHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * Signs a vault membership message (`purpose` is `item` or `bind`) with the wallet's spend key.
     * @param {string} purpose
     * @param {string} message
     * @returns {string}
     */
    signVaultMember(purpose, message) {
        let deferred4_0;
        let deferred4_1;
        try {
            const ptr0 = passStringToWasm0(purpose, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(message, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ret = wasm.wasmwallet_signVaultMember(this.__wbg_ptr, ptr0, len0, ptr1, len1);
            var ptr3 = ret[0];
            var len3 = ret[1];
            if (ret[3]) {
                ptr3 = 0; len3 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred4_0 = ptr3;
            deferred4_1 = len3;
            return getStringFromWasm0(ptr3, len3);
        } finally {
            wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
        }
    }
    /**
     * The public name of this wallet's `index`-th backup: a hash that links to neither the vault nor the
     * address, so a stored backup cannot be tied to its owner by anyone who lacks the seed. A restoring
     * wallet does not know its vault ids, so it tries index 0, 1, 2 until it finds none.
     * @param {number} index
     * @returns {string}
     */
    vaultBackupId(index) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.wasmwallet_vaultBackupId(this.__wbg_ptr, index);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * The key that encrypts this wallet's `index`-th vault backup. Derived from the seed with a
     * one-way, domain-separated hash, so the same seed always gets the same key back, it is unrelated
     * to every signing key, and it is never stored. Returns 32 bytes as hex.
     * @param {number} index
     * @returns {string}
     */
    vaultBackupKey(index) {
        let deferred2_0;
        let deferred2_1;
        try {
            const ret = wasm.wasmwallet_vaultBackupKey(this.__wbg_ptr, index);
            var ptr1 = ret[0];
            var len1 = ret[1];
            if (ret[3]) {
                ptr1 = 0; len1 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred2_0 = ptr1;
            deferred2_1 = len1;
            return getStringFromWasm0(ptr1, len1);
        } finally {
            wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
        }
    }
    /**
     * The member's relay write token for one vault (32 bytes, hex), calculated from the wallet seed
     * and the vault id. The relay stores only its hash, so it is never handed out and can always be
     * re-created from the seed.
     * @param {string} vault_id_hex
     * @returns {string}
     */
    vaultRelayToken(vault_id_hex) {
        let deferred3_0;
        let deferred3_1;
        try {
            const ptr0 = passStringToWasm0(vault_id_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ret = wasm.wasmwallet_vaultRelayToken(this.__wbg_ptr, ptr0, len0);
            var ptr2 = ret[0];
            var len2 = ret[1];
            if (ret[3]) {
                ptr2 = 0; len2 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred3_0 = ptr2;
            deferred3_1 = len2;
            return getStringFromWasm0(ptr2, len2);
        } finally {
            wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
        }
    }
    /**
     * The shared secret for a payload someone encrypted to this wallet's address with
     * `vaultWrapSecret`. `ephemeral_pub_hex` is the sender's one-time public key.
     * @param {string} ephemeral_pub_hex
     * @param {string} context
     * @returns {string}
     */
    vaultUnwrapSecret(ephemeral_pub_hex, context) {
        let deferred4_0;
        let deferred4_1;
        try {
            const ptr0 = passStringToWasm0(ephemeral_pub_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len0 = WASM_VECTOR_LEN;
            const ptr1 = passStringToWasm0(context, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
            const len1 = WASM_VECTOR_LEN;
            const ret = wasm.wasmwallet_vaultUnwrapSecret(this.__wbg_ptr, ptr0, len0, ptr1, len1);
            var ptr3 = ret[0];
            var len3 = ret[1];
            if (ret[3]) {
                ptr3 = 0; len3 = 0;
                throw takeFromExternrefTable0(ret[2]);
            }
            deferred4_0 = ptr3;
            deferred4_1 = len3;
            return getStringFromWasm0(ptr3, len3);
        } finally {
            wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
        }
    }
    /**
     * Recovers a verified value and memo using the view key; errors if the output is not recoverable.
     * Free the returned handle after use.
     * @param {string} commitment_hex
     * @param {string} encrypted_data_hex
     * @param {string} sender_offset_pub_hex
     * @returns {WasmViewedOutput}
     */
    viewOutput(commitment_hex, encrypted_data_hex, sender_offset_pub_hex) {
        const ptr0 = passStringToWasm0(commitment_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(encrypted_data_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(sender_offset_pub_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.wasmwallet_viewOutput(this.__wbg_ptr, ptr0, len0, ptr1, len1, ptr2, len2);
        if (ret[2]) {
            throw takeFromExternrefTable0(ret[1]);
        }
        return WasmViewedOutput.__wrap(ret[0]);
    }
    /**
     * Debug: build marker to verify the served wasm is current.
     * @returns {string}
     */
    static wasmBuildMarker() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmwallet_wasmBuildMarker();
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
}
if (Symbol.dispose) WasmWallet.prototype[Symbol.dispose] = WasmWallet.prototype.free;

/**
 * A spendable output owned by a `WasmWallet`.
 */
export class WasmWalletOutput {
    static __wrap(ptr) {
        const obj = Object.create(WasmWalletOutput.prototype);
        obj.__wbg_ptr = ptr;
        WasmWalletOutputFinalization.register(obj, obj.__wbg_ptr, obj);
        return obj;
    }
    __destroy_into_raw() {
        const ptr = this.__wbg_ptr;
        this.__wbg_ptr = 0;
        WasmWalletOutputFinalization.unregister(this);
        return ptr;
    }
    free() {
        const ptr = this.__destroy_into_raw();
        wasm.__wbg_wasmwalletoutput_free(ptr, 0);
    }
    /**
     * The chain-stored output hash (if this output was imported from scanned chain data).
     * @returns {string | undefined}
     */
    get chainOutputHash() {
        const ret = wasm.wasmwalletoutput_chainOutputHash(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * @returns {string}
     */
    get commitmentHex() {
        let deferred1_0;
        let deferred1_1;
        try {
            const ret = wasm.wasmwalletoutput_commitmentHex(this.__wbg_ptr);
            deferred1_0 = ret[0];
            deferred1_1 = ret[1];
            return getStringFromWasm0(ret[0], ret[1]);
        } finally {
            wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
        }
    }
    /**
     * The payment id the sender attached, as raw bytes — empty when the output carries no memo.
     * Matching these against a sub-address's payment id is what attributes a received payment.
     * @returns {Uint8Array}
     */
    get paymentId() {
        const ret = wasm.wasmwalletoutput_paymentId(this.__wbg_ptr);
        var v1 = getArrayU8FromWasm0(ret[0], ret[1]).slice();
        wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        return v1;
    }
    /**
     * The payment id as UTF-8 text, when it is valid UTF-8 — sub-addresses created by this wallet
     * use the label itself, so this is normally the human-readable label.
     * @returns {string | undefined}
     */
    get paymentIdText() {
        const ret = wasm.wasmwalletoutput_paymentIdText(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * Error from the last compact-input seeding attempt, if any.
     * @returns {string | undefined}
     */
    get seedError() {
        const ret = wasm.wasmwalletoutput_seedError(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * The sender's base58 address, when their wallet included one in the memo.
     *
     * Absent for anything that did not: coinbase/mining rewards, wallets that do not attach a
     * sender address, and anyone who deliberately stayed anonymous. A one-sided payment is
     * unlinkable to its sender on-chain, so this is a courtesy from the sender, never a
     * guarantee — and never something to treat as proof of who paid.
     * @returns {string | undefined}
     */
    get senderAddress() {
        const ret = wasm.wasmwalletoutput_senderAddress(this.__wbg_ptr);
        let v1;
        if (ret[0] !== 0) {
            v1 = getStringFromWasm0(ret[0], ret[1]).slice();
            wasm.__wbindgen_free(ret[0], ret[1] * 1, 1);
        }
        return v1;
    }
    /**
     * The fee the sender recorded paying for this payment, when the memo carries one.
     * @returns {bigint | undefined}
     */
    get senderFeeMicro() {
        const ret = wasm.wasmwalletoutput_senderFeeMicro(this.__wbg_ptr);
        return ret[0] === 0 ? undefined : BigInt.asUintN(64, ret[1]);
    }
    /**
     * @returns {bigint}
     */
    get valueMicro() {
        const ret = wasm.wasmwalletoutput_valueMicro(this.__wbg_ptr);
        return BigInt.asUintN(64, ret);
    }
}
if (Symbol.dispose) WasmWalletOutput.prototype[Symbol.dispose] = WasmWalletOutput.prototype.free;

/**
 * Formats an amount in micro-Minotari as a human-readable currency string.
 * `separator` is the thousands separator (e.g. ',' or '.').
 * @param {bigint} micro_minotari
 * @param {string} separator
 * @returns {string}
 */
export function amountToCurrencyString(micro_minotari, separator) {
    let deferred2_0;
    let deferred2_1;
    try {
        const char0 = separator.codePointAt(0);
        _assertChar(char0);
        const ret = wasm.amountToCurrencyString(micro_minotari, char0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * BLAKE2b-256 hash of the input bytes, hex encoded. Matches Tari's 256-bit Blake2b usage.
 * @param {Uint8Array} data
 * @returns {string}
 */
export function blake2b256Hex(data) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.blake2b256Hex(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * BLAKE2b-512 hash of the input bytes, hex encoded. This is the digest Tari uses for Schnorr challenges.
 * @param {Uint8Array} data
 * @returns {string}
 */
export function blake2b512Hex(data) {
    let deferred2_0;
    let deferred2_1;
    try {
        const ptr0 = passArray8ToWasm0(data, wasm.__wbindgen_malloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.blake2b512Hex(ptr0, len0);
        deferred2_0 = ret[0];
        deferred2_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred2_0, deferred2_1, 1);
    }
}

/**
 * Computes the absolute transaction fee (in micro-Minotari) using the latest transaction weights.
 * @param {bigint} fee_per_gram_micro
 * @param {number} num_kernels
 * @param {number} num_inputs
 * @param {number} num_outputs
 * @param {number} features_and_scripts_byte_size
 * @returns {bigint}
 */
export function calculateFee(fee_per_gram_micro, num_kernels, num_inputs, num_outputs, features_and_scripts_byte_size) {
    const ret = wasm.calculateFee(fee_per_gram_micro, num_kernels, num_inputs, num_outputs, features_and_scripts_byte_size);
    return BigInt.asUintN(64, ret);
}

/**
 * Creates a compressed Pedersen commitment for `value` (in micro-Minotari) under the given blinding factor.
 * @param {string} blinding_factor_hex
 * @param {bigint} value
 * @returns {string}
 */
export function commitValue(blinding_factor_hex, value) {
    let deferred3_0;
    let deferred3_1;
    try {
        const ptr0 = passStringToWasm0(blinding_factor_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.commitValue(ptr0, len0, value);
        var ptr2 = ret[0];
        var len2 = ret[1];
        if (ret[3]) {
            ptr2 = 0; len2 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * The vault's audit key pair, derived from the sealing key `K` (which every member holds and the
 * relay never sees) and the vault id. Every member derives the same pair, so nothing has to be
 * agreed or delivered. The audit secret cannot be used to recover `K` (one-way hash), and it is a
 * different scalar from every signing key (a separate domain), so it can read amounts and do
 * nothing else. Returns `{secretHex, publicHex}`.
 * @param {string} network
 * @param {string} sealing_key_hex
 * @param {string} vault_id_hex
 * @returns {string}
 */
export function deriveVaultAudit(network, sealing_key_hex, vault_id_hex) {
    let deferred5_0;
    let deferred5_1;
    try {
        const ptr0 = passStringToWasm0(network, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(sealing_key_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(vault_id_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.deriveVaultAudit(ptr0, len0, ptr1, len1, ptr2, len2);
        var ptr4 = ret[0];
        var len4 = ret[1];
        if (ret[3]) {
            ptr4 = 0; len4 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred5_0 = ptr4;
        deferred5_1 = len4;
        return getStringFromWasm0(ptr4, len4);
    } finally {
        wasm.__wbindgen_free(deferred5_0, deferred5_1, 1);
    }
}

/**
 * The commitment-generator fingerprint a challenge must carry (hex).
 * @returns {string}
 */
export function ggbp1GeneratorFingerprint() {
    let deferred1_0;
    let deferred1_1;
    try {
        const ret = wasm.ggbp1GeneratorFingerprint();
        deferred1_0 = ret[0];
        deferred1_1 = ret[1];
        return getStringFromWasm0(ret[0], ret[1]);
    } finally {
        wasm.__wbindgen_free(deferred1_0, deferred1_1, 1);
    }
}

/**
 * `origin_hash` for `origin` (hex), as a gate computes it.
 * @param {string} origin
 * @returns {string}
 */
export function ggbp1OriginHash(origin) {
    let deferred3_0;
    let deferred3_1;
    try {
        const ptr0 = passStringToWasm0(origin, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.ggbp1OriginHash(ptr0, len0);
        var ptr2 = ret[0];
        var len2 = ret[1];
        if (ret[3]) {
            ptr2 = 0; len2 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * Checks a `GGBP1R` v3 response against the challenge it answers (both as canonical bytes).
 * Cryptography only: says nothing about whether the outputs exist or are unspent on chain.
 * @param {Uint8Array} challenge
 * @param {Uint8Array} response
 */
export function ggbp1VerifyResponse(challenge, response) {
    const ptr0 = passArray8ToWasm0(challenge, wasm.__wbindgen_malloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passArray8ToWasm0(response, wasm.__wbindgen_malloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.ggbp1VerifyResponse(ptr0, len0, ptr1, len1);
    if (ret[1]) {
        throw takeFromExternrefTable0(ret[0]);
    }
}

/**
 * Returns true if the blinding factor and value open the given (hex-encoded, compressed) commitment.
 * @param {string} blinding_factor_hex
 * @param {bigint} value
 * @param {string} commitment_hex
 * @returns {boolean}
 */
export function openValue(blinding_factor_hex, value, commitment_hex) {
    const ptr0 = passStringToWasm0(blinding_factor_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passStringToWasm0(commitment_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len1 = WASM_VECTOR_LEN;
    const ret = wasm.openValue(ptr0, len0, value, ptr1, len1);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] !== 0;
}

/**
 * Parses a human-readable Minotari amount string (e.g. "12.345678 T" or "1234567") into micro-Minotari.
 * @param {string} s
 * @returns {bigint}
 */
export function parseAmount(s) {
    const ptr0 = passStringToWasm0(s, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ret = wasm.parseAmount(ptr0, len0);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return BigInt.asUintN(64, ret[0]);
}

/**
 * What the audit secret can read from one vault output: `{valueMicro, maskHex}`, or `null` if the
 * output is not this vault's or was not built for the audit key. It reads the amount and the
 * blinding factor and does nothing else.
 * @param {string} policy_record
 * @param {string} audit_secret_hex
 * @param {string} output_json
 * @returns {string}
 */
export function vaultAuditOpen(policy_record, audit_secret_hex, output_json) {
    let deferred5_0;
    let deferred5_1;
    try {
        const ptr0 = passStringToWasm0(policy_record, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(audit_secret_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(output_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ret = wasm.vaultAuditOpen(ptr0, len0, ptr1, len1, ptr2, len2);
        var ptr4 = ret[0];
        var len4 = ret[1];
        if (ret[3]) {
            ptr4 = 0; len4 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred5_0 = ptr4;
        deferred5_1 = len4;
        return getStringFromWasm0(ptr4, len4);
    } finally {
        wasm.__wbindgen_free(deferred5_0, deferred5_1, 1);
    }
}

/**
 * First step of an audit scan: reads an output from the three fields the chain scan returns
 * (commitment, encrypted data, sender offset key, all hex). Returns the amount in micro-units as a
 * string, or `null` if the output was not built for this audit secret. The caller must confirm
 * every hit against the full output with `vaultAuditOpen`, which also checks the vault script.
 * @param {string} audit_secret_hex
 * @param {string} commitment_hex
 * @param {string} encrypted_data_hex
 * @param {string} sender_offset_hex
 * @returns {string}
 */
export function vaultAuditProbe(audit_secret_hex, commitment_hex, encrypted_data_hex, sender_offset_hex) {
    let deferred6_0;
    let deferred6_1;
    try {
        const ptr0 = passStringToWasm0(audit_secret_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(commitment_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ptr2 = passStringToWasm0(encrypted_data_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len2 = WASM_VECTOR_LEN;
        const ptr3 = passStringToWasm0(sender_offset_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len3 = WASM_VECTOR_LEN;
        const ret = wasm.vaultAuditProbe(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3);
        var ptr5 = ret[0];
        var len5 = ret[1];
        if (ret[3]) {
            ptr5 = 0; len5 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred6_0 = ptr5;
        deferred6_1 = len5;
        return getStringFromWasm0(ptr5, len5);
    } finally {
        wasm.__wbindgen_free(deferred6_0, deferred6_1, 1);
    }
}

/**
 * Whether a deposit record can be spent by this vault: its output carries the vault's policy script, and the
 * record's mask opens the output's commitment to exactly the record's value. Any member can write a deposit
 * record, so a wallet counts, shows and keeps only the records that pass; anything else is junk or a forgery.
 * @param {string} policy_record
 * @param {string} output_json
 * @param {string} mask_hex
 * @param {bigint} value_micro
 * @returns {boolean}
 */
export function vaultDepositValid(policy_record, output_json, mask_hex, value_micro) {
    const ptr0 = passStringToWasm0(policy_record, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passStringToWasm0(output_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passStringToWasm0(mask_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len2 = WASM_VECTOR_LEN;
    const ret = wasm.vaultDepositValid(ptr0, len0, ptr1, len1, ptr2, len2, value_micro);
    return ret !== 0;
}

/**
 * The output hash the chain knows a vault output by: what a base node returns as  and
 * takes in , and what a sweep spends as its input hash. Lets a member check that a
 * deposit is mined before a payment starts.
 * @param {string} network
 * @param {string} output_json
 * @returns {string}
 */
export function vaultOutputHash(network, output_json) {
    let deferred4_0;
    let deferred4_1;
    try {
        const ptr0 = passStringToWasm0(network, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(output_json, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.vaultOutputHash(ptr0, len0, ptr1, len1);
        var ptr3 = ret[0];
        var len3 = ret[1];
        if (ret[3]) {
            ptr3 = 0; len3 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred4_0 = ptr3;
        deferred4_1 = len3;
        return getStringFromWasm0(ptr3, len3);
    } finally {
        wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
    }
}

/**
 * The consensus bytes (hex) of a policy's vault script, so a chain scan can tell a vault output
 * from any other output by comparing the script of the full output it fetched.
 * @param {string} policy_record
 * @returns {string}
 */
export function vaultScriptHex(policy_record) {
    let deferred3_0;
    let deferred3_1;
    try {
        const ptr0 = passStringToWasm0(policy_record, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ret = wasm.vaultScriptHex(ptr0, len0);
        var ptr2 = ret[0];
        var len2 = ret[1];
        if (ret[3]) {
            ptr2 = 0; len2 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred3_0 = ptr2;
        deferred3_1 = len2;
        return getStringFromWasm0(ptr2, len2);
    } finally {
        wasm.__wbindgen_free(deferred3_0, deferred3_1, 1);
    }
}

/**
 * Encrypts to an address: returns `{ephemeralPubHex, sharedHex}`. `sharedHex` is a 256-bit secret
 * only the sender and the address's wallet can compute; use it as a symmetric key for the payload.
 * @param {string} address
 * @param {string} context
 * @returns {string}
 */
export function vaultWrapSecret(address, context) {
    let deferred4_0;
    let deferred4_1;
    try {
        const ptr0 = passStringToWasm0(address, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len0 = WASM_VECTOR_LEN;
        const ptr1 = passStringToWasm0(context, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
        const len1 = WASM_VECTOR_LEN;
        const ret = wasm.vaultWrapSecret(ptr0, len0, ptr1, len1);
        var ptr3 = ret[0];
        var len3 = ret[1];
        if (ret[3]) {
            ptr3 = 0; len3 = 0;
            throw takeFromExternrefTable0(ret[2]);
        }
        deferred4_0 = ptr3;
        deferred4_1 = len3;
        return getStringFromWasm0(ptr3, len3);
    } finally {
        wasm.__wbindgen_free(deferred4_0, deferred4_1, 1);
    }
}

/**
 * Checks a signature made with `signVaultMember` against an address.
 * @param {string} address
 * @param {string} purpose
 * @param {string} message
 * @param {string} nonce_hex
 * @param {string} signature_hex
 * @returns {boolean}
 */
export function verifyVaultMember(address, purpose, message, nonce_hex, signature_hex) {
    const ptr0 = passStringToWasm0(address, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passStringToWasm0(purpose, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passStringToWasm0(message, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passStringToWasm0(nonce_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passStringToWasm0(signature_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len4 = WASM_VECTOR_LEN;
    const ret = wasm.verifyVaultMember(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, ptr4, len4);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] !== 0;
}

/**
 * @param {string} network
 * @param {string} address
 * @param {string} session_id_hex
 * @param {string} output_hash_hex
 * @param {bigint} amount_micro
 * @param {string} nonce_hex
 * @param {string} signature_hex
 * @returns {boolean}
 */
export function verifyVaultRecipientConfirmation(network, address, session_id_hex, output_hash_hex, amount_micro, nonce_hex, signature_hex) {
    const ptr0 = passStringToWasm0(network, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len0 = WASM_VECTOR_LEN;
    const ptr1 = passStringToWasm0(address, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len1 = WASM_VECTOR_LEN;
    const ptr2 = passStringToWasm0(session_id_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len2 = WASM_VECTOR_LEN;
    const ptr3 = passStringToWasm0(output_hash_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len3 = WASM_VECTOR_LEN;
    const ptr4 = passStringToWasm0(nonce_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len4 = WASM_VECTOR_LEN;
    const ptr5 = passStringToWasm0(signature_hex, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len5 = WASM_VECTOR_LEN;
    const ret = wasm.verifyVaultRecipientConfirmation(ptr0, len0, ptr1, len1, ptr2, len2, ptr3, len3, amount_micro, ptr4, len4, ptr5, len5);
    if (ret[2]) {
        throw takeFromExternrefTable0(ret[1]);
    }
    return ret[0] !== 0;
}
export function __wbg___wbindgen_debug_string_c25d447a39f5578f(arg0, arg1) {
    const ret = debugString(arg1);
    const ptr1 = passStringToWasm0(ret, wasm.__wbindgen_malloc, wasm.__wbindgen_realloc);
    const len1 = WASM_VECTOR_LEN;
    getDataViewMemory0().setInt32(arg0 + 4 * 1, len1, true);
    getDataViewMemory0().setInt32(arg0 + 4 * 0, ptr1, true);
}
export function __wbg___wbindgen_is_function_1ff95bcc5517c252(arg0) {
    const ret = typeof(arg0) === 'function';
    return ret;
}
export function __wbg___wbindgen_is_object_a27215656b807791(arg0) {
    const val = arg0;
    const ret = typeof(val) === 'object' && val !== null;
    return ret;
}
export function __wbg___wbindgen_is_string_ea5e6cc2e4141dfe(arg0) {
    const ret = typeof(arg0) === 'string';
    return ret;
}
export function __wbg___wbindgen_is_undefined_c05833b95a3cf397(arg0) {
    const ret = arg0 === undefined;
    return ret;
}
export function __wbg___wbindgen_throw_344f42d3211c4765(arg0, arg1) {
    throw new Error(getStringFromWasm0(arg0, arg1));
}
export function __wbg_call_a6e5c5dce5018821() { return handleError(function (arg0, arg1, arg2) {
    const ret = arg0.call(arg1, arg2);
    return ret;
}, arguments); }
export function __wbg_crypto_38df2bab126b63dc(arg0) {
    const ret = arg0.crypto;
    return ret;
}
export function __wbg_getRandomValues_c44a50d8cfdaebeb() { return handleError(function (arg0, arg1) {
    arg0.getRandomValues(arg1);
}, arguments); }
export function __wbg_getRandomValues_cc7f052a444bb2ce() { return handleError(function (arg0, arg1) {
    globalThis.crypto.getRandomValues(getArrayU8FromWasm0(arg0, arg1));
}, arguments); }
export function __wbg_length_1f0964f4a5e2c6d8(arg0) {
    const ret = arg0.length;
    return ret;
}
export function __wbg_msCrypto_bd5a034af96bcba6(arg0) {
    const ret = arg0.msCrypto;
    return ret;
}
export function __wbg_new_with_length_e6785c33c8e4cce8(arg0) {
    const ret = new Uint8Array(arg0 >>> 0);
    return ret;
}
export function __wbg_node_84ea875411254db1(arg0) {
    const ret = arg0.node;
    return ret;
}
export function __wbg_now_86c0d4ba3fa605b8() {
    const ret = Date.now();
    return ret;
}
export function __wbg_process_44c7a14e11e9f69e(arg0) {
    const ret = arg0.process;
    return ret;
}
export function __wbg_prototypesetcall_4770620bbe4688a0(arg0, arg1, arg2) {
    Uint8Array.prototype.set.call(getArrayU8FromWasm0(arg0, arg1), arg2);
}
export function __wbg_randomFillSync_6c25eac9869eb53c() { return handleError(function (arg0, arg1) {
    arg0.randomFillSync(arg1);
}, arguments); }
export function __wbg_require_b4edbdcf3e2a1ef0() { return handleError(function () {
    const ret = module.require;
    return ret;
}, arguments); }
export function __wbg_static_accessor_GLOBAL_4ef717fb391d88b7() {
    const ret = typeof global === 'undefined' ? null : global;
    return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
}
export function __wbg_static_accessor_GLOBAL_THIS_8d1badc68b5a74f4() {
    const ret = typeof globalThis === 'undefined' ? null : globalThis;
    return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
}
export function __wbg_static_accessor_SELF_146583524fe1469b() {
    const ret = typeof self === 'undefined' ? null : self;
    return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
}
export function __wbg_static_accessor_WINDOW_f2829a2234d7819e() {
    const ret = typeof window === 'undefined' ? null : window;
    return isLikeNone(ret) ? 0 : addToExternrefTable0(ret);
}
export function __wbg_subarray_3ed232c8a6baee09(arg0, arg1, arg2) {
    const ret = arg0.subarray(arg1 >>> 0, arg2 >>> 0);
    return ret;
}
export function __wbg_versions_276b2795b1c6a219(arg0) {
    const ret = arg0.versions;
    return ret;
}
export function __wbindgen_cast_0000000000000001(arg0, arg1) {
    // Cast intrinsic for `Ref(Slice(U8)) -> NamedExternref("Uint8Array")`.
    const ret = getArrayU8FromWasm0(arg0, arg1);
    return ret;
}
export function __wbindgen_cast_0000000000000002(arg0, arg1) {
    // Cast intrinsic for `Ref(String) -> Externref`.
    const ret = getStringFromWasm0(arg0, arg1);
    return ret;
}
export function __wbindgen_init_externref_table() {
    const table = wasm.__wbindgen_externrefs;
    const offset = table.grow(4);
    table.set(0, undefined);
    table.set(offset + 0, undefined);
    table.set(offset + 1, null);
    table.set(offset + 2, true);
    table.set(offset + 3, false);
}
const WasmBurnBuilderFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmburnbuilder_free(ptr, 1));
const WasmDkgFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmdkg_free(ptr, 1));
const WasmGgbp1RequestFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmggbp1request_free(ptr, 1));
const WasmKeyPairFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmkeypair_free(ptr, 1));
const WasmSchnorrSignatureFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmschnorrsignature_free(ptr, 1));
const WasmSignedBurnFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmsignedburn_free(ptr, 1));
const WasmSignedTransactionFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmsignedtransaction_free(ptr, 1));
const WasmTariAddressFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmtariaddress_free(ptr, 1));
const WasmTxBuilderFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmtxbuilder_free(ptr, 1));
const WasmVaultAssemblerFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmvaultassembler_free(ptr, 1));
const WasmVaultFundingBuilderFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmvaultfundingbuilder_free(ptr, 1));
const WasmVaultSignerFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmvaultsigner_free(ptr, 1));
const WasmViewedOutputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmviewedoutput_free(ptr, 1));
const WasmWalletFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmwallet_free(ptr, 1));
const WasmWalletOutputFinalization = (typeof FinalizationRegistry === 'undefined')
    ? { register: () => {}, unregister: () => {} }
    : new FinalizationRegistry(ptr => wasm.__wbg_wasmwalletoutput_free(ptr, 1));

function addToExternrefTable0(obj) {
    const idx = wasm.__externref_table_alloc();
    wasm.__wbindgen_externrefs.set(idx, obj);
    return idx;
}

function _assertChar(c) {
    if (typeof(c) === 'number' && (c >= 0x110000 || (c >= 0xD800 && c < 0xE000))) throw new Error(`expected a valid Unicode scalar value, found ${c}`);
}

function _assertClass(instance, klass) {
    if (!(instance instanceof klass)) {
        throw new Error(`expected instance of ${klass.name}`);
    }
}

function debugString(val) {
    // primitive types
    const type = typeof val;
    if (type == 'number' || type == 'boolean' || val == null) {
        return  `${val}`;
    }
    if (type == 'string') {
        return `"${val}"`;
    }
    if (type == 'symbol') {
        const description = val.description;
        if (description == null) {
            return 'Symbol';
        } else {
            return `Symbol(${description})`;
        }
    }
    if (type == 'function') {
        const name = val.name;
        if (typeof name == 'string' && name.length > 0) {
            return `Function(${name})`;
        } else {
            return 'Function';
        }
    }
    // objects
    if (Array.isArray(val)) {
        const length = val.length;
        let debug = '[';
        if (length > 0) {
            debug += debugString(val[0]);
        }
        for(let i = 1; i < length; i++) {
            debug += ', ' + debugString(val[i]);
        }
        debug += ']';
        return debug;
    }
    // Test for built-in
    const builtInMatches = /\[object ([^\]]+)\]/.exec(toString.call(val));
    let className;
    if (builtInMatches && builtInMatches.length > 1) {
        className = builtInMatches[1];
    } else {
        // Failed to match the standard '[object ClassName]'
        return toString.call(val);
    }
    if (className == 'Object') {
        // we're a user defined class or Object
        // JSON.stringify avoids problems with cycles, and is generally much
        // easier than looping through ownProperties of `val`.
        try {
            return 'Object(' + JSON.stringify(val) + ')';
        } catch (_) {
            return 'Object';
        }
    }
    // errors
    if (val instanceof Error) {
        return `${val.name}: ${val.message}\n${val.stack}`;
    }
    // TODO we could test for more things here, like `Set`s and `Map`s.
    return className;
}

function getArrayJsValueFromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    const mem = getDataViewMemory0();
    const result = [];
    for (let i = ptr; i < ptr + 4 * len; i += 4) {
        result.push(wasm.__wbindgen_externrefs.get(mem.getUint32(i, true)));
    }
    wasm.__externref_drop_slice(ptr, len);
    return result;
}

function getArrayU8FromWasm0(ptr, len) {
    ptr = ptr >>> 0;
    return getUint8ArrayMemory0().subarray(ptr / 1, ptr / 1 + len);
}

let cachedDataViewMemory0 = null;
function getDataViewMemory0() {
    if (cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined && cachedDataViewMemory0.buffer !== wasm.memory.buffer)) {
        cachedDataViewMemory0 = new DataView(wasm.memory.buffer);
    }
    return cachedDataViewMemory0;
}

function getStringFromWasm0(ptr, len) {
    return decodeText(ptr >>> 0, len);
}

let cachedUint8ArrayMemory0 = null;
function getUint8ArrayMemory0() {
    if (cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0) {
        cachedUint8ArrayMemory0 = new Uint8Array(wasm.memory.buffer);
    }
    return cachedUint8ArrayMemory0;
}

function handleError(f, args) {
    try {
        return f.apply(this, args);
    } catch (e) {
        const idx = addToExternrefTable0(e);
        wasm.__wbindgen_exn_store(idx);
    }
}

function isLikeNone(x) {
    return x === undefined || x === null;
}

function passArray8ToWasm0(arg, malloc) {
    const ptr = malloc(arg.length * 1, 1) >>> 0;
    getUint8ArrayMemory0().set(arg, ptr / 1);
    WASM_VECTOR_LEN = arg.length;
    return ptr;
}

function passStringToWasm0(arg, malloc, realloc) {
    if (realloc === undefined) {
        const buf = cachedTextEncoder.encode(arg);
        const ptr = malloc(buf.length, 1) >>> 0;
        getUint8ArrayMemory0().subarray(ptr, ptr + buf.length).set(buf);
        WASM_VECTOR_LEN = buf.length;
        return ptr;
    }

    let len = arg.length;
    let ptr = malloc(len, 1) >>> 0;

    const mem = getUint8ArrayMemory0();

    let offset = 0;

    for (; offset < len; offset++) {
        const code = arg.charCodeAt(offset);
        if (code > 0x7F) break;
        mem[ptr + offset] = code;
    }
    if (offset !== len) {
        if (offset !== 0) {
            arg = arg.slice(offset);
        }
        ptr = realloc(ptr, len, len = offset + arg.length * 3, 1) >>> 0;
        const view = getUint8ArrayMemory0().subarray(ptr + offset, ptr + len);
        const ret = cachedTextEncoder.encodeInto(arg, view);

        offset += ret.written;
        ptr = realloc(ptr, len, offset, 1) >>> 0;
    }

    WASM_VECTOR_LEN = offset;
    return ptr;
}

function takeFromExternrefTable0(idx) {
    const value = wasm.__wbindgen_externrefs.get(idx);
    wasm.__externref_table_dealloc(idx);
    return value;
}

let cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
cachedTextDecoder.decode();
const MAX_SAFARI_DECODE_BYTES = 2146435072;
let numBytesDecoded = 0;
function decodeText(ptr, len) {
    numBytesDecoded += len;
    if (numBytesDecoded >= MAX_SAFARI_DECODE_BYTES) {
        cachedTextDecoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true });
        cachedTextDecoder.decode();
        numBytesDecoded = len;
    }
    return cachedTextDecoder.decode(getUint8ArrayMemory0().subarray(ptr, ptr + len));
}

const cachedTextEncoder = new TextEncoder();

if (!('encodeInto' in cachedTextEncoder)) {
    cachedTextEncoder.encodeInto = function (arg, view) {
        const buf = cachedTextEncoder.encode(arg);
        view.set(buf);
        return {
            read: arg.length,
            written: buf.length
        };
    };
}

let WASM_VECTOR_LEN = 0;


let wasm;
export function __wbg_set_wasm(val) {
    wasm = val;
}
