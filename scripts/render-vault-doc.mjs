// Renders docs/vault-design.md to public/vault/index.html (static, no JavaScript) and copies the
// diagrams next to it.
//   MARKED_DIR=<dir containing node_modules/marked> node scripts/render-vault-doc.mjs
// (marked is not a dependency of the wallet; install it in a scratch directory.)
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..");
const markedDir = process.env.MARKED_DIR;
if (!markedDir) throw new Error("set MARKED_DIR to a directory with node_modules/marked");
const { marked } = await import(pathToFileURL(path.join(markedDir, "node_modules/marked/lib/marked.esm.js")).href);

const md = fs.readFileSync(path.join(root, "docs/vault-design.md"), "utf8").replace(/\r\n/g, "\n");
const body = marked.parse(md, { gfm: true });
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Shared m-of-n vaults for the Tari L1 wallet: design, cryptography and threat model</title>
<meta name="description" content="Design, cryptography and threat model for m-of-n shared vaults on the Tari L1 wallet (Esmeralda).">
<style>
:root{--bg:#fff;--fg:#1b1b21;--mut:#5d5d6b;--line:#e3e3ea;--code:#f3f3f7;--acc:#5b32d6}
@media(prefers-color-scheme:dark){:root{--bg:#0f0f14;--fg:#e8e8ee;--mut:#9a9aab;--line:#2a2a36;--code:#1a1a23;--acc:#a58bff}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.7 Georgia,"Times New Roman",serif}
main{max-width:860px;margin:0 auto;padding:28px 20px 90px}
nav{max-width:860px;margin:0 auto;padding:18px 20px 0;font:14px system-ui,sans-serif}nav a{color:var(--acc);text-decoration:none}
h1{font:700 1.9rem/1.25 system-ui,sans-serif;margin:.5em 0 .2em}
h2,h3{font-family:system-ui,sans-serif}h2{font-size:1.35rem;margin:2.4em 0 .5em;padding-top:.5em;border-top:1px solid var(--line)}h3{font-size:1.08rem;margin:1.8em 0 .3em}
a{color:var(--acc)}hr{border:0;border-top:1px solid var(--line)}
code{background:var(--code);padding:.08em .32em;border-radius:4px;font:0.86em ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
pre{background:var(--code);padding:12px 14px;border-radius:8px;overflow:auto;line-height:1.5}pre code{background:none;padding:0;font-size:.85em}
table{border-collapse:collapse;width:100%;display:block;overflow-x:auto;margin:1em 0;font:.88rem/1.5 system-ui,sans-serif}
th,td{border:1px solid var(--line);padding:7px 10px;text-align:left;vertical-align:top}th{background:var(--code)}
img{display:block;height:auto;margin:1.6em 0;border-radius:10px;width:min(1040px,calc(100vw - 24px));position:relative;left:50%;transform:translateX(-50%);background:#fff}
li{margin:.25em 0}
</style></head><body>
<nav><a href="/">&larr; Tari L1 Wallet</a></nav>
<main>
${body}
</main></body></html>`;
fs.mkdirSync(path.join(root, "public/vault/img"), { recursive: true });
// Diagrams are cached hard by the CDN, so each is requested by a hash of its content.
import crypto from "node:crypto";
const versioned = html.replace(/(src="img\/([a-z-]+\.svg))"/g, (_, whole, name) => {
  const v = crypto.createHash("sha256").update(fs.readFileSync(path.join(root, "docs/img", name))).digest("hex").slice(0, 10);
  return `${whole}?v=${v}"`;
});
fs.writeFileSync(path.join(root, "public/vault/index.html"), versioned);
for (const f of fs.readdirSync(path.join(root, "docs/img"))) fs.copyFileSync(path.join(root, "docs/img", f), path.join(root, "public/vault/img", f));
console.log("rendered", html.length, "bytes");
