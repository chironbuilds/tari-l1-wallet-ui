# Vault relay

A mailbox for the shared-vault feature. It stores only sealed (AES-GCM) items, the member
**addresses** the creator listed, and the hash of each member's write token. It cannot read vault
data, holds no keys, and has no accounts: members are identified by their wallet address, and a
member claims their slot with a signature from that address key (checked with the wallet's own
wasm, `verifyVaultMember`). Run it behind the same origin as the wallet at `/api/vault`.

    VAULT_WASM_PKG=/path/to/tari_l1_wasm/pkg-node node server/vault-relay.js
    VAULT_RELAY_PORT=8091 VAULT_RELAY_DATA=/var/lib/vault-relay CORS_ORIGINS=https://universe.tari.mw \
      VAULT_WASM_PKG=... node server/vault-relay.js

`VAULT_WASM_PKG` is the nodejs-target build of `tari_l1_wasm` (`wasm-pack build --target nodejs`).

nginx (inside the wallet's server block):

    location /api/vault/ { proxy_pass http://127.0.0.1:8091; client_max_body_size 128k; }

Anyone can run a relay. A vault is not tied to the operator: the funds sit on-chain under the
m-of-n script, and a new relay only has to be re-seeded with the vault's items.

Tests: `node --test server/vault-relay.test.mjs`
End to end (needs a nodejs-target build of tari_l1_wasm):
`WASM_NODE_PKG=<pkg-node dir> node scripts/vault-e2e.mjs`
