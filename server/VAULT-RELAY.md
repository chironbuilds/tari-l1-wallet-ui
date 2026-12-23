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

    location /api/vault/ {
        proxy_pass http://127.0.0.1:8091;
        client_max_body_size 128k;
        # Behind Cloudflare: only Cloudflare may connect (allow <ranges>; deny all;), so that
        # CF-Connecting-IP is Cloudflare's, and the client address is always set here.
        proxy_set_header X-Client-IP $http_cf_connecting_ip;   # without Cloudflare: $remote_addr
        proxy_set_header X-Forwarded-For "";
    }

The rate limits count requests per client address, and behind a local proxy the relay takes that
address from `X-Client-IP` alone. The proxy must always set that header itself: a header the client
sent and the proxy passed on would let one client pose as any number of addresses. Without the
header every proxied request counts as one client (stricter, never looser). On top of the
per-client limits there are whole-relay caps on the number of vaults and the bytes stored, and
only a bounded number of vaults is kept in memory.

Cloudflare's address ranges change from time to time (https://www.cloudflare.com/ips-v4 and
https://www.cloudflare.com/ips-v6). Refresh the allow list when they do: a range missing from it
refuses the visitors Cloudflare routes through it.

Anyone can run a relay. A vault is not tied to the operator: the funds sit on-chain under the
m-of-n script, and a new relay only has to be re-seeded with the vault's items.

Tests: `node --test server/vault-relay.test.mjs`
End to end (needs a nodejs-target build of tari_l1_wasm):
`WASM_NODE_PKG=<pkg-node dir> node scripts/vault-e2e.mjs`
