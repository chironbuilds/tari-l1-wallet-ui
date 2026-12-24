#!/usr/bin/env bash
# An isolated Tari LocalNet node and miner for scripts/vault-localnet-e2e.mjs.
#   TARI_WS=<tari checkout> scripts/vault-localnet-node.sh start | mine <blocks> <address> | stop
# Build first (Tor is not needed, and its bundled build wants autotools):
#   cargo build --release -p minotari_node --no-default-features --features mimalloc -p minotari_miner
# A fresh node waits a few minutes for its (peerless) startup sync before it mines.
set -euo pipefail
WS=${TARI_WS:?set TARI_WS to the tari checkout}
D=${VAULT_LOCALNET_DIR:-$HOME/vault-localnet}
GRPC=${VAULT_LOCALNET_GRPC:-18142}
HTTP=${VAULT_LOCALNET_HTTP:-18200}
case "${1:-}" in
start)
  rm -rf "$D"; mkdir -p "$D/node" "$D/miner"
  nohup "$WS/target/release/minotari_node" --network localnet --base-path "$D/node" --non-interactive \
    -p base_node.grpc_enabled=true -p base_node.mining_enabled=true \
    -p "base_node.grpc_server_allow_methods=get_version,get_tip_info,get_new_block_template,get_new_block,submit_block" \
    -p "base_node.grpc_address=/ip4/127.0.0.1/tcp/$GRPC" \
    -p base_node.p2p.transport.type=tcp -p "base_node.p2p.transport.tcp.listener_address=/ip4/127.0.0.1/tcp/$((GRPC + 1))" \
    -p base_node.p2p.allow_test_addresses=true \
    -p "base_node.http_wallet_query_service.port=$HTTP" \
    > "$D/node.log" 2>&1 &
  echo $! > "$D/pid"
  echo "node pid $(cat "$D/pid"); wallet API http://127.0.0.1:$HTTP";;
mine)
  "$WS/target/release/minotari_miner" --network localnet --base-path "$D/miner" --non-interactive --max-blocks "${2:?blocks}" \
    -p "miner.base_node_grpc_address=http://127.0.0.1:$GRPC" -p "miner.wallet_payment_address=${3:?address}" \
    -p miner.num_mining_threads=2 -p miner.proof_of_work_algo=sha3x -p miner.mine_on_tip_only=true >> "$D/miner.log" 2>&1;;
stop)
  kill "$(cat "$D/pid")" 2>/dev/null && echo stopped || echo "not running";;
*) echo "usage: $0 start | mine <blocks> <address> | stop" >&2; exit 2;;
esac
