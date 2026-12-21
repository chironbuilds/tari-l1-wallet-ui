// Generates the SVG diagrams used by docs/vault-design.md  ->  docs/img/*.svg
//   node scripts/vault-diagrams.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "../docs/img");
fs.mkdirSync(out, { recursive: true });

const C = { bg: "#ffffff", ink: "#17171c", mut: "#5d5d6b", line: "#8a8a99", acc: "#6d3ff5", accBg: "#efe9ff", ok: "#117a4a", okBg: "#e3f5ec", bad: "#b42318", badBg: "#fde8e6", warn: "#8a5a00", warnBg: "#fff4d6", box: "#f4f4f8" };
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const FONT = `font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif"`;

function svg(w, h, body, title) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" role="img" aria-label="${esc(title)}" ${FONT}>
<title>${esc(title)}</title>
<defs>
<marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${C.ink}"/></marker>
<marker id="g" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${C.line}"/></marker>
</defs>
<rect width="${w}" height="${h}" rx="12" fill="${C.bg}" stroke="#e3e3ea"/>
${body}
</svg>
`;
}

// text with line breaks (array of lines)
function text(x, y, lines, { size = 13, weight = 400, color = C.ink, anchor = "start", lh = 17 } = {}) {
  const ls = Array.isArray(lines) ? lines : [lines];
  return ls.map((l, i) => `<text x="${x}" y="${y + i * lh}" font-size="${size}" font-weight="${weight}" fill="${color}" text-anchor="${anchor}">${esc(l)}</text>`).join("\n");
}
function box(x, y, w, h, title, lines = [], { fill = C.box, stroke = C.line, tcolor = C.ink, dash = false } = {}) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="9" fill="${fill}" stroke="${stroke}" ${dash ? 'stroke-dasharray="5 4"' : ""}/>
${text(x + 12, y + 22, title, { weight: 700, color: tcolor })}
${text(x + 12, y + 42, lines, { size: 12, color: C.mut })}`;
}
function arrow(x1, y1, x2, y2, label = "", { dashed = false, color = C.ink, both = false, dy = -6, lx } = {}) {
  const m = dashed ? "g" : "a";
  const mx = lx ?? (x1 + x2) / 2;
  const my = (y1 + y2) / 2 + dy;
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${dashed ? C.line : color}" stroke-width="1.6" ${dashed ? 'stroke-dasharray="5 4"' : ""} marker-end="url(#${m})" ${both ? `marker-start="url(#${m})"` : ""}/>
${label ? text(mx, my, label, { size: 11.5, color: C.mut, anchor: "middle" }) : ""}`;
}

// ---------------------------------------------------------------------------------------------
// Sequence diagrams
function sequence({ title, actors, steps, width, gap = 28 }) {
  const n = actors.length;
  const left = 70;
  const colW = (width - left * 2) / (n - 1 || 1);
  const x = (i) => left + i * colW;
  let y = 74;
  let body = "";
  const idx = (name) => actors.indexOf(name);
  for (const s of steps) {
    if (s.sep) {
      body += `<line x1="26" y1="${y}" x2="${width - 26}" y2="${y}" stroke="#d6d6e0"/>`;
      body += `<rect x="${width / 2 - 130}" y="${y - 11}" width="260" height="22" rx="11" fill="#fff" stroke="#d6d6e0"/>`;
      body += text(width / 2, y + 4, s.sep, { size: 11.5, weight: 700, anchor: "middle", color: C.acc });
      y += 30;
    } else if (s.note) {
      const a = idx(s.over[0]);
      const b = idx(s.over[s.over.length - 1]);
      const need = Math.max(...s.note.map((l) => l.length)) * 6.6 + 28;
      const nw = Math.max(x(b) - x(a) + 116, need);
      const mid = (x(a) + x(b)) / 2;
      const nx = Math.min(Math.max(mid - nw / 2, 8), width - nw - 8);
      const nh = 14 + s.note.length * 15;
      body += `<rect x="${nx}" y="${y}" width="${nw}" height="${nh}" rx="7" fill="${s.warn ? C.warnBg : C.okBg}" stroke="${s.warn ? "#d9b155" : "#7cc7a0"}"/>`;
      body += text(nx + nw / 2, y + 19, s.note, { size: 11.5, anchor: "middle", lh: 15, color: s.warn ? C.warn : C.ok });
      y += nh + 8;
    } else {
      const a = idx(s.from);
      const b = idx(s.to);
      const lines = Array.isArray(s.text) ? s.text : [s.text];
      const self = a === b;
      if (!self && lines.length > 1) y += (lines.length - 1) * 14;
      if (self) {
        const xx = x(a);
        const flip = a === n - 1;
        const d = flip ? -34 : 34;
        body += `<path d="M${xx},${y} h${d} v16 h${-d}" fill="none" stroke="${C.ink}" stroke-width="1.5" marker-end="url(#a)"/>`;
        body += text(flip ? xx - 42 : xx + 42, y + 5, lines, { size: 11.5, color: C.mut, lh: 14, anchor: flip ? "end" : "start" });
      } else {
        const dir = b > a ? 1 : -1;
        body += `<line x1="${x(a)}" y1="${y}" x2="${x(b) - dir * 2}" y2="${y}" stroke="${s.dashed ? C.line : C.ink}" stroke-width="1.6" ${s.dashed ? 'stroke-dasharray="5 4"' : ""} marker-end="url(#${s.dashed ? "g" : "a"})"/>`;
        body += text((x(a) + x(b)) / 2, y - 6 - (lines.length - 1) * 14, lines, { size: 11.5, color: C.mut, anchor: "middle", lh: 14 });
      }
      y += gap + (self && lines.length > 1 ? (lines.length - 1) * 14 : 0);
    }
  }
  // The last step leaves a full row gap behind it; end the diagram just below its content.
  const lastWasNote = steps[steps.length - 1]?.note;
  const height = Math.round(y - (lastWasNote ? 12 : gap) + 34);
  let lines = "";
  actors.forEach((a, i) => {
    lines += `<rect x="${x(i) - 62}" y="14" width="124" height="34" rx="8" fill="${C.accBg}" stroke="${C.acc}"/>`;
    lines += text(x(i), 36, a, { weight: 700, anchor: "middle", size: 12.5, color: C.ink });
    lines += `<line x1="${x(i)}" y1="48" x2="${x(i)}" y2="${height - 14}" stroke="#c9c9d6" stroke-dasharray="4 4"/>`;
  });
  return svg(width, height, lines + body, title);
}

// 1. Setup / membership -----------------------------------------------------------------------
fs.writeFileSync(path.join(out, "setup.svg"), sequence({
  title: "Vault creation and automatic joining",
  width: 980,
  actors: ["Creator wallet", "Relay (untrusted)", "Member wallet"],
  steps: [
    { sep: "CREATE" },
    { from: "Creator wallet", to: "Relay (untrusted)", text: "POST /create {m, n, network, addresses[ ]}" },
    { from: "Relay (untrusted)", to: "Creator wallet", text: "vid (random 256-bit)", dashed: true },
    { from: "Creator wallet", to: "Relay (untrusted)", text: ["POST /claim {slot 0, SHA-256(token), sig}", "sig = address-key Schnorr over claim:vid:slot:H(token)"] },
    { note: ["relay checks sig against addresses[0] with the wallet's own wasm; stores only H(token)"], over: ["Relay (untrusted)"] },
    { from: "Creator wallet", to: "Creator wallet", text: ["K = random AES-256 sealing key", "wrap K to every address (ECDH)"] },
    { from: "Creator wallet", to: "Relay (untrusted)", text: "PUT keys/to-0 .. keys/to-(n-1)  {E, AES-GCM(shared, K)}" },
    { from: "Creator wallet", to: "Relay (untrusted)", text: "PUT setup/slot0/pub {P0, label, bind sig}" },
    { note: ["Creator shares ONE link: #vault=<vid>. No secret in it."], over: ["Creator wallet", "Relay (untrusted)"] },
    { sep: "JOIN (each other member, automatic)" },
    { from: "Member wallet", to: "Relay (untrusted)", text: "GET /meta  ->  addresses[ ], m, n, claimed[ ]" },
    { from: "Member wallet", to: "Member wallet", text: "slot = index where spendKey(address) == my spend key" },
    { from: "Member wallet", to: "Relay (untrusted)", text: "POST /claim {slot, H(token), sig}   (token derived from seed)" },
    { from: "Member wallet", to: "Relay (untrusted)", text: "GET keys/to-slot" },
    { from: "Member wallet", to: "Member wallet", text: ["shared = KDF(s * E);  K = AES-GCM-open(shared)", "k_vault = derive(seed, vid);  P = k_vault * G"] },
    { from: "Member wallet", to: "Relay (untrusted)", text: ["PUT setup/slot/pub {P, label, bind}", "bind = address-key sig over bind:vid:slot:P"] },
    { note: ["every client accepts a P only if bind verifies against addresses[slot]"], over: ["Creator wallet", "Member wallet"] },
    { sep: "ENROL (when all n verified keys are present)" },
    { from: "Member wallet", to: "Relay (untrusted)", text: "PUT setup/slot/proof  (Schnorr proof of possession over policy id)" },
    { from: "Creator wallet", to: "Relay (untrusted)", text: "PUT setup/slot0/proof" },
    { note: ["policy id = Blake2b-256(tag, network, m, n, keys ascending); all PoPs verify;", "every m-subset sums to a non-identity key  ->  VaultPolicy, script is fixed"], over: ["Creator wallet", "Member wallet"] },
  ],
}), "utf8");

// 2. Payment ----------------------------------------------------------------------------------
fs.writeFileSync(path.join(out, "payment.svg"), sequence({
  title: "Payment: request, approval and the signing round",
  width: 1040,
  actors: ["Requester", "Signers S1..Sm", "Relay (untrusted)", "Base node"],
  steps: [
    { sep: "REQUEST + APPROVE" },
    { from: "Requester", to: "Relay (untrusted)", text: "PUT pay/pid/terms {deposit, recipient, amount, fee}" },
    { from: "Signers S1..Sm", to: "Signers S1..Sm", text: ["each client re-derives the terms and compares them", "with its own signer's review  (else: refuse)"] },
    { from: "Signers S1..Sm", to: "Relay (untrusted)", text: "PUT pay/pid/join/slot_i     (approving = joining)" },
    { from: "Signers S1..Sm", to: "Relay (untrusted)", text: "PUT sweep/pid/meta  (write-once)  first m joiners = quorum" },
    { sep: "ROUND 1: COMMIT" },
    { from: "Signers S1..Sm", to: "Relay (untrusted)", text: ["PUT slot_i/commit = {H(reveal), sig_i}", "reveal = 3 secret points + DH share + DLEQ proof"] },
    { sep: "ROUND 2: REVEAL (only after all m commitments verify)" },
    { from: "Signers S1..Sm", to: "Relay (untrusted)", text: "PUT slot_i/reveal  {offset_i, script_nonce_i, meta_nonce_i, dh_share_i, proof_i}" },
    { sep: "PROPOSE" },
    { from: "Requester", to: "Requester", text: ["assembler: dh = sum(dh_share_i);  offset = sum(offset_i)", "builds the unsigned tx (1 input, recipient output, opt. change)"] },
    { from: "Requester", to: "Relay (untrusted)", text: "PUT sweep/pid/proposal" },
    { sep: "GATE (approval of exactly this transaction)" },
    { from: "Signers S1..Sm", to: "Signers S1..Sm", text: ["verify_proposal: reveals vs commitments, DLEQ, dh, output opens to amount,", "script = recipient stealth key, input, fee cap, change, quorum, receipt rule"] },
    { from: "Signers S1..Sm", to: "Relay (untrusted)", text: "PUT slot_i/gate = CheckSig_i(policy id)" },
    { sep: "PARTIAL (only after all m gates are present)" },
    { from: "Signers S1..Sm", to: "Relay (untrusted)", text: "PUT slot_i/partial {approval sig, script partial, metadata partial, k_i - o_i}" },
    { sep: "FINALISE + SUBMIT (any member)" },
    { from: "Requester", to: "Requester", text: ["sum partials -> input script_signature, output metadata_signature,", "script_offset;  validate_final (consensus internal-consistency check)"] },
    { from: "Requester", to: "Relay (untrusted)", text: "PUT sweep/pid/final" },
    { from: "Requester", to: "Base node", text: "submit_transaction(tx)" },
    { from: "Base node", to: "Requester", text: "accepted / ORPHAN / rejected", dashed: true },
  ],
}), "utf8");

// 3. Architecture ----------------------------------------------------------------------------
{
  let b = "";
  b += `<rect x="16" y="16" width="520" height="300" rx="12" fill="${C.okBg}" fill-opacity="0.55" stroke="#7cc7a0" stroke-dasharray="6 4"/>`;
  b += text(30, 38, "TRUSTED: the member's own browser + wallet", { weight: 700, color: C.ok, size: 12.5 });
  b += box(34, 54, 236, 110, "Wallet (wasm)", ["spend key s, address A", "derives k_vault, relay token", "signs member messages (item/bind)", "unwraps the sealing key K"], { fill: "#fff" });
  b += box(284, 54, 236, 110, "Vault signer (wasm)", ["commit / reveal / gate / partial", "secret nonces: memory only", "verifies every proposal itself", "never signs what it did not review"], { fill: "#fff" });
  b += box(34, 178, 486, 124, "Vault client (TypeScript) + UI", ["flow.ts: protocol driver     membership.ts: claim, key wrap, bind", "relay.ts: HTTP client + AES-GCM seal/open (WebCrypto, aad = vid|key)", "UI compares the request with the signer's own review before approving", "re-derives everything from the seed: no secrets in browser storage"], { fill: "#fff" });
  b += `<rect x="580" y="16" width="270" height="300" rx="12" fill="${C.badBg}" fill-opacity="0.6" stroke="#e6a29b" stroke-dasharray="6 4"/>`;
  b += text(594, 38, "UNTRUSTED: relay + network", { weight: 700, color: C.bad, size: 12.5 });
  b += box(598, 54, 234, 150, "Relay (Node)", ["address registry", "token hashes (SHA-256)", "sealed items, write-once", "rate / size / TTL limits", "no keys, no plaintext"], { fill: "#fff" });
  b += box(598, 216, 234, 86, "nginx / TLS", ["origin allow-list", "reverse proxy /api/vault"], { fill: "#fff" });
  b += `<rect x="890" y="16" width="214" height="300" rx="12" fill="${C.accBg}" fill-opacity="0.6" stroke="${C.acc}" stroke-dasharray="6 4"/>`;
  b += text(904, 38, "CONSENSUS", { weight: 700, color: C.acc, size: 12.5 });
  b += box(906, 54, 182, 150, "Tari L1 base node", ["validates the final tx", "script, signatures,", "offset, range proof", "holds the vault UTXO", "under the m-of-n script"], { fill: "#fff" });
  b += arrow(520, 120, 598, 120, "sealed items", { both: true, dy: -8 });
  b += arrow(520, 250, 598, 250, "claims, GET/PUT", { both: true, dy: -8 });
  b += arrow(520, 292, 906, 292, "", { dashed: true });
  b += text(712, 310, "submit_transaction (JSON-RPC)", { size: 11.5, color: C.mut, anchor: "middle" });
  fs.writeFileSync(path.join(out, "architecture.svg"), svg(1120, 336, b, "Architecture and trust boundaries"), "utf8");
}

// 4. Key hierarchy ----------------------------------------------------------------------------
{
  let b = "";
  b += box(20, 20, 250, 92, "Wallet seed", ["-> spend key s,  address A = s*G", "the only long-lived secret", "(everything below is re-derivable)"], { fill: C.accBg, stroke: C.acc });
  b += box(350, 20, 330, 78, "k_vault  (per vault)", ["Blake2b-512(\"outruna-vault-signer-v1\" | net | s | vid)", "-> from_uniform_bytes.  P = k_vault*G goes in the script"], { fill: "#fff" });
  b += box(350, 112, 330, 78, "relay token t  (per vault)", ["same construction, tag \"...relay-token-v1\"", "relay stores only SHA-256(t)"], { fill: "#fff" });
  b += box(350, 204, 330, 92, "member signatures (per message)", ["spend-key Schnorr over", "\"outruna-vault-member-v1\" | net | purpose | msg", "purpose in {item, bind} (closed whitelist)"], { fill: "#fff" });
  b += box(750, 20, 330, 120, "sealing key K  (per vault, random)", ["made by the creator, AES-256-GCM", "wrapped per member:", "e random;  shared = Blake2b-256(tag|ctx|e*A_i)", "member: shared = Blake2b-256(tag|ctx|s*E)"], { fill: "#fff" });
  b += box(750, 156, 330, 140, "what each secret is NEVER used for", ["s: never signs a vault round, never in the script", "k_vault: never leaves the signer; no address link", "t: only authorises writes; no cryptographic power", "K: confidentiality of metadata only, not authority"], { fill: C.warnBg, stroke: "#d9b155" });
  b += arrow(270, 50, 350, 50, "derive", { dy: -6 });
  b += arrow(270, 72, 350, 150, "derive", { dy: -2 });
  b += arrow(270, 96, 350, 246, "sign", { dy: 4 });
  fs.writeFileSync(path.join(out, "keys.svg"), svg(1100, 316, b, "Key hierarchy and derivations"), "utf8");
}

// 5. Transaction anatomy ----------------------------------------------------------------------
{
  let b = "";
  b += box(20, 20, 480, 232, "INPUT: the vault UTXO (full output data attached)", [
    "script: CheckMultiSigVerifyAggregatePubKey(m, n, keys, policy id)",
    "commitment C_in = v_in*H + r_in*G",
    "   (r_in is shared with members in a sealed relay item)",
    "input_data: the m gate signatures, CheckSig over policy id",
    "   executing the script yields the quorum key K_S = P_a + P_b + ...",
    "script_signature (ComAndPubSignature):",
    "   key part: sum of the signers' partial Schnorr signatures",
    "   commitment part: made by the assembler (knows v_in, r_in, nonces)",
    "   challenge binds script, stack, K_S, C_in and the aggregate nonce",
  ], { fill: "#fff" });
  b += box(540, 20, 480, 140, "OUTPUT 1: recipient (one-sided stealth)", [
    "script: PushPubkey(stealth key from recipient spend key + mask)",
    "commitment C_out = amount*H + mask*G,  mask = KDF(dh)",
    "dh = sum(o_i)*V   (V = recipient public view key)",
    "encrypted_data opens to (amount, mask, payment id)",
    "sender_offset_public_key = sum(o_i)*G",
    "metadata_signature = sum of partials + assembler part",
  ], { fill: "#fff" });
  b += box(540, 172, 480, 80, "OUTPUT 2 (optional): change to the vault", [
    "script: the same vault script; its mask is carried in the session",
    "metadata signature made by the coordinator; signers verify it",
  ], { fill: "#fff", dash: true });
  b += box(20, 268, 1000, 118, "Balance and offset", [
    "v_in = amount + fee + change",
    "fee <= 1 XTM and fee <= amount, checked by every signer",
    "script_offset = sum_i (k_i - o_i) - o_change      (k_i: member key, o_i: that signer's sender-offset secret)",
    "consensus checks script_offset*G = K_S - sum(sender_offset_public_key), like any other transaction",
  ], { fill: C.okBg, stroke: "#7cc7a0" });
  fs.writeFileSync(path.join(out, "transaction.svg"), svg(1040, 406, b, "Anatomy of a vault sweep transaction"), "utf8");
}

// 6. State machine ---------------------------------------------------------------------------
{
  let b = "";
  const st = (x, y, w, label, fill = C.box, stroke = C.line) => `<rect x="${x}" y="${y}" width="${w}" height="44" rx="22" fill="${fill}" stroke="${stroke}"/>${text(x + w / 2, y + 27, label, { size: 12, anchor: "middle", weight: 600 })}`;
  const row1 = [["Requested", 20], ["Gathering approvals", 150], ["Session (quorum fixed)", 330], ["Committed", 540], ["Revealed", 668], ["Proposed", 790]];
  const row2 = [["Gated", 790], ["Partials in", 668], ["Final (signed)", 500], ["Published", 340]];
  row1.forEach(([l, x], i) => { b += st(x, 30, i === 1 ? 160 : i === 2 ? 190 : 118, l); });
  row2.forEach(([l, x]) => { b += st(x, 140, l === "Final (signed)" ? 140 : 118, l, l === "Published" ? C.okBg : C.box, l === "Published" ? "#7cc7a0" : C.line); });
  const h = (x1, x2, y) => arrow(x1, y, x2, y, "");
  b += h(138, 150, 52) + h(310, 330, 52) + h(520, 540, 52) + h(658, 668, 52) + h(786, 790, 52);
  b += `<path d="M849,74 v66" stroke="${C.ink}" stroke-width="1.6" fill="none" marker-end="url(#a)"/>`;
  b += h(790, 786, 162).replace(/x1="790" y1="162" x2="786"/, 'x1="790" y1="162" x2="786"');
  b += arrow(790, 162, 786, 162, "") + arrow(668, 162, 640, 162, "") + arrow(500, 162, 458, 162, "");
  b += box(20, 214, 380, 86, "Cancelled", ["any member, any time before Final.", "A fully signed payment cannot be cancelled."], { fill: C.badBg, stroke: "#e6a29b" });
  b += box(420, 214, 500, 86, "Stale (signer state lost)", ["a reload discards the secret nonces by design;", "the round cannot resume.  UI: \"Start this payment again\" =", "cancel + re-request with the same terms."], { fill: C.warnBg, stroke: "#d9b155" });
  b += text(20, 124, "gates are published before partials; no partial is released until all m gates are present", { size: 11.5, color: C.mut });
  fs.writeFileSync(path.join(out, "states.svg"), svg(940, 316, b, "Payment states"), "utf8");
}

// 7. How one spend is signed (2-of-3 shown) ------------------------------------------------------
{
  let b = "";
  const ys = [20, 142, 264];
  const names = ["member a", "member b", "member c (not signing)"];
  names.forEach((n, i) => {
    const idle = i === 2;
    b += box(20, ys[i], 330, 108, n, idle ? ["holds k_c; contributes nothing to this spend", "its public key P_c is still in the script"] : ["key k_i  (public P_i = k_i*G), never leaves the wallet", "fresh secrets this round: nonce r_i, offset o_i", "publishes R_i = r_i*G and O_i = o_i*G (committed first)", "after the challenge e: s_i = r_i + e*k_i"], { fill: idle ? "#f4f4f8" : "#fff", dash: idle });
  });
  b += box(420, 20, 330, 134, "Add up (public values only)", [
    "K_S = P_a + P_b          the quorum key",
    "R   = R_a + R_b          the aggregate nonce",
    "s   = s_a + s_b          the aggregate signature",
    "O   = O_a + O_b          sender offset key",
    "script_offset = (k_a - o_a) + (k_b - o_b)",
  ], { fill: C.accBg, stroke: C.acc });
  b += box(420, 176, 330, 162, "What the base node checks", [
    "1. script: each gate signature is by a listed key,",
    "   and the signers' keys add up to K_S",
    "2. s*G = R + e*K_S     (the script signature)",
    "3. script_offset*G = K_S - O     (the balance rule)",
    "4. commitments balance, range proofs, kernel",
    "If any member is missing, s is not a signature",
    "under K_S and step 2 fails.",
  ], { fill: C.okBg, stroke: "#7cc7a0" });
  b += arrow(350, 74, 420, 74);
  b += arrow(350, 196, 420, 120);
  b += arrow(585, 154, 585, 176);
  fs.writeFileSync(path.join(out, "multisig.svg"), svg(780, 392, b, "How one spend is signed"), "utf8");
}

// 8. Alternate design: an Ootle contract replaces the relay ----------------------------------------
{
  let b = "";
  b += box(20, 30, 250, 108, "Member wallets", ["hold keys, derive secrets", "verify every message themselves", "build and check the transaction"], { fill: "#fff" });
  b += box(330, 30, 400, 190, "Ootle contract: the signature board", [
    "holds the sealed items of the round, in block order",
    "lets slot i write only with member i's signature",
    "computes the quorum from the joins; enforces cancel",
    "checks reveals against commitments; barriers between steps",
    "checks each partial and adds them up (public values)",
    "stores no secret and no XTM",
  ], { fill: C.accBg, stroke: C.acc });
  b += box(790, 30, 240, 108, "L1 base node", ["the vault UTXO and its script", "validates the final transaction", "the only thing that moves XTM"], { fill: C.okBg, stroke: "#7cc7a0" });
  b += arrow(270, 84, 330, 84, "", { both: true });
  b += `<path d="M145,138 V250 H910 V142" fill="none" stroke="${C.ink}" stroke-width="1.6" marker-end="url(#a)"/>`;
  b += text(530, 242, "the final transaction goes straight to L1, assembled and submitted by one member", { size: 11.5, color: C.mut, anchor: "middle" });
  b += box(330, 276, 400, 96, "Not decentralised by this design", ["the indexer a wallet reads through (it can withhold, not forge)", "whoever pays the fees, if members hold no Ootle TARI"], { fill: C.warnBg, stroke: "#d9b155", tcolor: C.warn, dash: true });
  fs.writeFileSync(path.join(out, "ootle.svg"), svg(1050, 392, b, "Alternate design: an Ootle contract replaces the relay"), "utf8");
}

console.log("wrote", fs.readdirSync(out).join(", "));
