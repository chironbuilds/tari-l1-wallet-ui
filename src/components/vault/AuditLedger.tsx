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
/** What a member of the vault (not an outside auditor) does with a scan: check its records against the chain. */
export interface MemberScan {
  /** Output hashes of the deposits this wallet counts, with the records naming each. */
  watch: () => Promise<Map<string, string[]>>;
  /** Stops counting the deposits seen spent; returns how many. Local to this browser. */
  markSpent: (byOutput: Map<string, string[]>, spent: string[]) => number;
  /** Output hashes the vault's deposit records name. */
  recorded: () => Promise<Set<string>>;
  /** Posts records for unspent vault outputs the records miss; returns how many. */
  recover: (hashes: string[]) => Promise<number>;
}

export function AuditLedger({ pkg, member }: { pkg: AuditPackage; member?: MemberScan }) {
  const toast = useToast();
  const [recovering, setRecovering] = useState(false);
  const [spentNote, setSpentNote] = useState<string | null>(null);
  const [missing, setMissing] = useState<string[]>([]);

  async function recover(hashes: string[]) {
    if (!member) return;
    setRecovering(true);
    try {
      const n = await member.recover(hashes);
      if (n > 0) setMissing([]);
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
    setSpentNote(null);
    setMissing([]);
    try {
      const tip = (await rpcTip()).height;
      const from = start.trim()
        ? Math.max(0, Math.floor(Number(start)))
        : pkg.createdAt
          ? Math.max(0, (await rpcHeightAtTime(Math.floor(pkg.createdAt / 1000))) - 30)
          : NaN;
      if (!Number.isFinite(from)) throw new Error("Enter the block height to start from.");
      const deps = wasmAuditDeps(wasm, pkg.record, pkg.secretHex, (h, commitments, hashes) => rpcFullOutputs(h, commitments, hashes));
      const byOutput = member ? await member.watch() : null;
      if (byOutput) deps.watch = new Set(byOutput.keys());
      const out = await auditScan(
        (a, b) => rpcBlockBatch(a, b),
        deps,
        from,
        tip,
        (h) => setProgress(`Read up to block ${h} of ${tip}`),
        () => stop.current,
      );
      setLedger(out);
      if (member && byOutput) {
        const n = member.markSpent(byOutput, out.spentWatched);
        const recorded = await member.recorded();
        setMissing(out.unspent.map((u) => u.hash).filter((h) => !recorded.has(h)));
        if (n > 0) setSpentNote(`${n} deposit${n === 1 ? " this wallet counted was" : "s this wallet counted were"} already spent on the chain (for example listed by an old backup). This wallet no longer counts ${n === 1 ? "it" : "them"}.`);
      }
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
          {spentNote && <Note tone="warn">{spentNote}</Note>}
          {member && missing.length > 0 && (
            <div className="space-y-1">
              <Note tone="warn">
                {missing.length === 1 ? "1 vault output on the chain is" : `${missing.length} vault outputs on the chain are`} missing from the vault's records,
                so the vault cannot spend {missing.length === 1 ? "it" : "them"} yet (a server or board lost {missing.length === 1 ? "its record" : "their records"}, with no backup).
              </Note>
              <Button variant="outline" loading={recovering} onClick={() => void recover(missing)}>
                Add {missing.length === 1 ? "it" : `all ${missing.length}`} to the vault
              </Button>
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
