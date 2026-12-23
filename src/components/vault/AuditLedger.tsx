import { useRef, useState } from "react";
import { Button, Card, Field, TextInput } from "../ui";
import { useToast } from "../toast";
import { formatMicro } from "../../lib/format";
import { rpcBlockBatch, rpcFullOutputs, rpcHeightAtTime, rpcTip } from "../../lib/rpc";
import { auditScan, wasmAuditDeps, type AuditLedger as Ledger } from "../../lib/vault/audit";
import { wasm } from "../../lib/vault/runtime";
import { Note } from "./shared";

/** What an auditor needs: the policy and the audit secret, plus roughly when the vault began. */
export interface AuditPackage {
  record: string;
  secretHex: string;
  createdAt?: number;
}

export function encodeAuditPackage(p: AuditPackage): string {
  return JSON.stringify({ kind: "outruna-vault-audit-v1", ...p });
}

export function decodeAuditPackage(text: string): AuditPackage | null {
  try {
    const v = JSON.parse(text) as Partial<AuditPackage> & { kind?: string };
    if (v.kind !== "outruna-vault-audit-v1" || typeof v.record !== "string" || !/^[0-9a-f]{64}$/.test(String(v.secretHex))) return null;
    return { record: v.record, secretHex: v.secretHex!, createdAt: typeof v.createdAt === "number" ? v.createdAt : undefined };
  } catch {
    return null;
  }
}

/** Incoming and outgoing amounts of a vault, read from the chain with the audit secret. */
export function AuditLedger({ pkg, onRecover }: { pkg: AuditPackage; onRecover?: (hashes: string[]) => Promise<number> }) {
  const toast = useToast();
  const [recovering, setRecovering] = useState(false);

  async function recover(hashes: string[]) {
    if (!onRecover) return;
    setRecovering(true);
    try {
      const n = await onRecover(hashes);
      toast(n > 0
        ? { tone: "success", title: `Added ${n} deposit${n === 1 ? "" : "s"}`, message: "They were on the chain but missing from the vault's records. Every member now sees them." }
        : { tone: "info", title: "Nothing to add", message: "Every vault output found on the chain is already in the vault's records." });
    } catch (e) {
      toast({ tone: "error", title: "Could not add the deposits", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setRecovering(false);
    }
  }
  const [start, setStart] = useState("");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const stop = useRef(false);

  async function run() {
    setBusy(true);
    stop.current = false;
    setLedger(null);
    try {
      const tip = (await rpcTip()).height;
      const from = start.trim()
        ? Math.max(0, Math.floor(Number(start)))
        : pkg.createdAt
          ? Math.max(0, (await rpcHeightAtTime(Math.floor(pkg.createdAt / 1000))) - 30)
          : NaN;
      if (!Number.isFinite(from)) throw new Error("Enter the block height to start from.");
      const deps = wasmAuditDeps(wasm, pkg.record, pkg.secretHex, (h, commitments, hashes) => rpcFullOutputs(h, commitments, hashes));
      const out = await auditScan(
        (a, b) => rpcBlockBatch(a, b),
        deps,
        from,
        tip,
        (h) => setProgress(`Read up to block ${h} of ${tip}`),
        () => stop.current,
      );
      setLedger(out);
      setProgress(stop.current ? "Stopped early. The list below covers only the blocks read." : `Read blocks ${from} to ${tip}.`);
    } catch (e) {
      toast({ tone: "error", title: "Could not read the chain", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-3 p-4">
      <p className="text-xs font-semibold tracking-wider text-zinc-500 uppercase">Audit: money in and out</p>
      <Field label="Start from block" hint={pkg.createdAt ? "Leave empty to start from when the vault was created." : "The block where the vault was first funded, or earlier."}>
        <TextInput value={start} onChange={(e) => setStart(e.target.value)} inputMode="numeric" placeholder={pkg.createdAt ? "automatic" : "e.g. 120000"} />
      </Field>
      <div className="flex gap-2">
        <Button loading={busy} onClick={() => void run()}>Read the chain</Button>
        {busy && <Button variant="ghost" onClick={() => { stop.current = true; }}>Stop</Button>}
      </div>
      {progress && <p className="text-xs text-zinc-500">{progress}</p>}
      {ledger && (
        <div className="space-y-2">
          <p className="text-sm text-[var(--tari-text)]">
            Readable balance: <b>{formatMicro(ledger.balanceMicro)} tXTM</b> in {ledger.unspentCount} output{ledger.unspentCount === 1 ? "" : "s"}
          </p>
          {ledger.entries.length === 0 && <Note>No vault activity found in these blocks.</Note>}
          {onRecover && ledger.unspent.length > 0 && (
            <div className="space-y-1">
              <Button variant="outline" loading={recovering} onClick={() => void recover(ledger.unspent.map((u) => u.hash))}>Add any missing deposits to the vault</Button>
              <p className="text-xs text-zinc-500">
                If the vault's records lost a deposit (a server or board gone, no backup), this rebuilds it from the chain so the vault can spend it again.
                Outputs the records already hold are left as they are.
              </p>
            </div>
          )}
          {ledger.entries.map((e, i) => (
            <div key={i} className="flex items-center justify-between gap-3 text-sm">
              <span className="text-zinc-500">block {e.height} · {e.kind === "in" ? "in" : "out"} · {e.note}{e.verified ? "" : " (script not checked)"}</span>
              <span className={e.kind === "in" ? "font-semibold text-green-600" : "font-semibold text-[var(--tari-text)]"}>
                {e.kind === "in" ? "+" : "−"}{formatMicro(e.valueMicro)}
              </span>
            </div>
          ))}
          <Note>
            This shows amounts only. It does not show who sent or received them. Deposits not made with the audit key are invisible here,
            so the balance can be lower than the real one.
          </Note>
        </div>
      )}
    </Card>
  );
}
