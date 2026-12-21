import { useMemo, useState } from "react";
import { ArrowLeft, CheckCircle2, Coins, Hourglass, Send, ShieldCheck } from "lucide-react";
import { useStore, isSpendable } from "../../store";
import { Badge, Button, Card, CopyButton, Field, TextInput } from "../ui";
import { useToast } from "../toast";
import { formatMicro, tariToMicro, truncMiddle } from "../../lib/format";
import { FEATURES_AND_SCRIPTS_BYTES, broadcastBaseUrl, parseAddress, submitViaMiddleware } from "../../lib/tari";
import {
  changeDepositOf, createPaymentRequest, joinPayment, listDeposits, listPaymentIds, postDeposit, readPayment,
  type Deposit, type PaymentSummary, type RecipientLink, type Setup,
} from "../../lib/vault/flow";
import { refreshSetup, wasm, type Unlocked } from "../../lib/vault/runtime";
import { linkUrl } from "../../lib/vault/links";
import { PaymentCard } from "./PaymentCard";
import { AuditLedger, encodeAuditPackage } from "./AuditLedger";
import { Note, Step, usePoll } from "./shared";

const FEE_PER_GRAM = 5n;

/** A fee estimate for a vault transaction; the real script and signatures are bigger than a plain send. */
function vaultFee(inputs: number, outputs: number, n: number, m: number): bigint {
  const extra = FEATURES_AND_SCRIPTS_BYTES + 40 + 33 * n + 70 * m + 250;
  return (wasm.calculateFee(FEE_PER_GRAM, 1, inputs, outputs, extra) * 3n) / 2n;
}

export function VaultHome({ entry, onBack, openSid }: { entry: Unlocked; onBack: () => void; openSid?: string }) {
  const { vault } = entry;
  const [setup, setSetup] = useState<Setup | null>(null);
  const [error, setError] = useState<string | null>(null);

  usePoll(
    async () => {
      try {
        const s = await refreshSetup(entry);
        setSetup(s);
        setError(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    3000,
    !entry.ctx,
    [entry],
  );

  if (!setup && !entry.ctx) {
    return (
      <div className="space-y-4">
        <Header vault={vault} onBack={onBack} />
        {error ? <Note tone="danger">{error}</Note> : <Note>Loading…</Note>}
      </div>
    );
  }
  if (!entry.ctx) return <SettingUp entry={entry} setup={setup!} onBack={onBack} />;
  return <Ready entry={entry} onBack={onBack} openSid={openSid} />;
}

function Header({ vault, onBack, badge }: { vault: Unlocked["vault"]; onBack: () => void; badge?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <button onClick={onBack} className="rounded-full p-1.5 text-zinc-500 hover:text-[var(--tari-text)]" aria-label="Back">
        <ArrowLeft size={16} />
      </button>
      <h2 className="min-w-0 flex-1 truncate text-lg font-bold text-[var(--tari-text)]">{vault.label}</h2>
      <Badge tone="violet">{vault.m} of {vault.n}</Badge>
      {badge}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function SettingUp({ entry, setup, onBack }: { entry: Unlocked; setup: Setup; onBack: () => void }) {
  const { vault } = entry;
  const allJoined = setup.joined === vault.n;
  const myProof = setup.proofSlots.includes(vault.slot);
  const link = linkUrl(window.location.origin, { t: "invite", vid: vault.vid });
  return (
    <div className="space-y-5">
      <Header vault={vault} onBack={onBack} badge={<Badge tone="amber">Setting up</Badge>} />
      <ol className="space-y-2">
        <Step done>Your wallet is a member</Step>
        <Step done={!setup.waitingForKey} active={!!setup.waitingForKey}>The vault key reaches you</Step>
        <Step done={allJoined} active={!setup.waitingForKey && !allJoined}>Everyone opens the vault ({setup.joined} of {vault.n})</Step>
        <Step done={setup.proofs === vault.n} active={allJoined && setup.proofs < vault.n}>
          Keys are checked and sealed ({setup.proofs} of {vault.n})
        </Step>
      </ol>
      {setup.waitingForKey && <Note>Waiting for the vault creator's wallet to share the vault key with you. This happens automatically.</Note>}
      {!allJoined && !setup.waitingForKey && (
        <div className="space-y-2">
          <p className="text-sm text-zinc-500">Waiting for the other members to open this link with their own wallet:</p>
          <div className="flex items-center gap-2 rounded-xl border p-2.5" style={{ borderColor: "var(--tari-border)" }}>
            <input readOnly value={link} className="min-w-0 flex-1 truncate bg-transparent font-mono text-[11px] text-zinc-500 outline-none" onFocus={(e) => e.currentTarget.select()} />
            <CopyButton text={link} />
          </div>
        </div>
      )}
      {setup.members.length > 0 && (
        <Card className="space-y-2 p-4">
          <p className="text-xs font-semibold tracking-wider text-zinc-500 uppercase">Members so far</p>
          {setup.members.map((m) => (
            <div key={m.publicKeyHex} className="flex items-center justify-between gap-3 text-sm">
              <span className="text-[var(--tari-text)]">{m.label}{m.slot === vault.slot ? " (you)" : ""}</span>
              <Badge tone="green">verified</Badge>
            </div>
          ))}
        </Card>
      )}
      {myProof && setup.proofs < vault.n && <Note>You are done. Waiting for the others…</Note>}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function Ready({ entry, onBack, openSid }: { entry: Unlocked; onBack: () => void; openSid?: string }) {
  const ctx = entry.ctx!;
  const { vault } = entry;
  const [deposits, setDeposits] = useState<Deposit[]>([]);
  const [payments, setPayments] = useState<PaymentSummary[]>([]);
  const [open, setOpen] = useState<string | null>(openSid ?? null);
  const [mode, setMode] = useState<"home" | "fund" | "pay">("home");
  const [loaded, setLoaded] = useState(false);

  usePoll(
    async () => {
      const [d, ids] = await Promise.all([listDeposits(entry.relay), listPaymentIds(entry.relay)]);
      const list = (await Promise.all(ids.map((id) => readPayment(ctx, id)))).filter((v): v is PaymentSummary => !!v);
      list.sort((a, b) => b.createdAt - a.createdAt);
      // The change of a payment the network accepted is a new deposit the vault can spend.
      const changes = list.map((p) => (p.sweep ? changeDepositOf(ctx, p.sweep) : null)).filter((x): x is Deposit => !!x);
      setDeposits([...d, ...changes]);
      setPayments(list);
      setLoaded(true);
    },
    5000,
    open === null,
    [open],
  );

  const used = new Set(payments.filter((p) => p.phase !== "cancelled").map((p) => p.depositId));
  const free = deposits.filter((d) => !used.has(d.id));
  const total = free.reduce((a, d) => a + BigInt(d.valueMicro), 0n);

  if (open) {
    return <PaymentCard ctx={ctx} vault={vault} sid={open} onBack={() => setOpen(null)} />;
  }
  return (
    <div className="space-y-5">
      <Header vault={vault} onBack={onBack} badge={<Badge tone="green">Ready</Badge>} />
      <Card className="space-y-1 p-5">
        <p className="text-xs font-semibold tracking-wider text-zinc-500 uppercase">Available in this vault</p>
        <p className="text-3xl font-bold text-[var(--tari-text)]">{loaded ? formatMicro(total) : "…"} <span className="text-base font-medium text-zinc-500">tXTM</span></p>
        <p className="text-xs text-zinc-500">{loaded ? `${free.length} deposit${free.length === 1 ? "" : "s"} · pay any amount, the rest stays in the vault` : "Checking the vault…"}</p>
      </Card>

      <Card className="space-y-2 p-4">
        <p className="text-xs font-semibold tracking-wider text-zinc-500 uppercase">Members</p>
        {ctx.setup.members.map((m, i) => (
          <div key={m.publicKeyHex} className="flex items-center justify-between gap-3 text-sm">
            <span className="text-[var(--tari-text)]">{m.label}{i === ctx.myIndex ? " (you)" : ""}</span>
            <code className="rounded bg-[var(--tari-bg-input)] px-2 py-0.5 text-xs">{m.fingerprint}</code>
          </div>
        ))}
      </Card>

      {ctx.audit && <AuditCard audit={ctx.audit} record={ctx.setup.record!} createdAt={vault.createdAt} />}

      {mode === "home" && (
        <div className="flex flex-wrap gap-2.5">
          <Button onClick={() => setMode("fund")}><Coins size={15} /> Add funds</Button>
          <Button variant="outline" disabled={free.length === 0} onClick={() => setMode("pay")}><Send size={15} /> New payment</Button>
        </div>
      )}
      {mode === "fund" && <Fund entry={entry} onDone={() => setMode("home")} />}
      {mode === "pay" && (
        <NewPayment entry={entry} deposits={free} onCancel={() => setMode("home")} onCreated={(sid) => { setMode("home"); setOpen(sid); }} />
      )}

      <div className="space-y-2.5">
        <p className="text-xs font-semibold tracking-wider text-zinc-500 uppercase">Payments</p>
        {loaded && payments.length === 0 && <Note>No payments yet.</Note>}
        {payments.map((s) => (
          <Card key={s.id} className="flex items-center justify-between gap-3 p-4">
            <button className="min-w-0 flex-1 text-left" onClick={() => setOpen(s.id)}>
              <p className="font-semibold text-[var(--tari-text)]">{formatMicro(s.amountMicro)} tXTM</p>
              <p className="truncate font-mono text-xs text-zinc-500">to {truncMiddle(s.recipient, 10, 8)}</p>
            </button>
            <PhaseBadge phase={s.phase} />
          </Card>
        ))}
      </div>
    </div>
  );
}

function AuditCard({ audit, record, createdAt }: { audit: { secretHex: string; publicHex: string }; record: string; createdAt: number }) {
  const [shown, setShown] = useState(false);
  const pkg = { record, secretHex: audit.secretHex, createdAt };
  return (
    <>
    <Card className="space-y-2 p-4">
      <p className="text-xs font-semibold tracking-wider text-zinc-500 uppercase">Audit key</p>
      <p className="text-xs text-zinc-500">
        The audit key reads the amount of every deposit, payment and change in this vault. It does not show who was paid and it cannot
        spend. Sharing it cannot be undone: it covers this vault's whole past and future. Anyone you give it to can read amounts for good.
      </p>
      <div className="flex items-center justify-between gap-2">
        <code className="min-w-0 truncate text-[11px] text-zinc-500">public {audit.publicHex}</code>
        <CopyButton text={audit.publicHex} />
      </div>
      {shown ? (
        <div className="flex items-center justify-between gap-2">
          <code className="min-w-0 truncate text-[11px] text-zinc-500">secret {audit.secretHex}</code>
          <CopyButton text={audit.secretHex} />
        </div>
      ) : (
        <Button variant="outline" onClick={() => setShown(true)}>Show the audit secret</Button>
      )}
      {shown && (
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-zinc-500">Audit package for an auditor (policy + secret)</span>
          <CopyButton text={encodeAuditPackage(pkg)} />
        </div>
      )}
    </Card>
    <AuditLedger pkg={pkg} />
    </>
  );
}

export function PhaseBadge({ phase }: { phase: PaymentSummary["phase"] }) {
  const label: Record<PaymentSummary["phase"], string> = {
    gathering: "Gathering approvers",
    collecting: "Gathering signers", revealing: "Preparing", proposing: "Preparing", "awaiting-receipt": "Waiting for recipient",
    review: "Needs approval", signing: "Signing", assembling: "Finishing", ready: "Ready to send", published: "Sent", cancelled: "Cancelled",
  };
  return <Badge tone={phase === "published" ? "green" : phase === "review" ? "amber" : "slate"}>{phase === "published" ? <CheckCircle2 size={12} /> : <Hourglass size={12} />} {label[phase]}</Badge>;
}

// ---------------------------------------------------------------------------------------------

function Fund({ entry, onDone }: { entry: Unlocked; onDone: () => void }) {
  const ctx = entry.ctx!;
  const store = useStore();
  const toast = useToast();
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const amountMicro = useMemo(() => tariToMicro(amount), [amount]);
  const spendable = store.utxos.filter((u) => isSpendable(u, store.tipHeight));
  const sorted = [...spendable].sort((a, b) => (BigInt(a.valueMicro) > BigInt(b.valueMicro) ? -1 : 1));

  let picked: typeof sorted = [];
  let fee = 0n;
  if (amountMicro && amountMicro > 0n) {
    let acc = 0n;
    for (const u of sorted) {
      picked.push(u);
      acc += BigInt(u.valueMicro);
      fee = vaultFee(picked.length, 3, ctx.n, ctx.m);
      if (acc >= amountMicro + fee) break;
    }
    if (acc < amountMicro + fee) picked = [];
  }
  const wrongNetwork = store.network !== entry.vault.network;
  const ready = !!store.wallet && !wrongNetwork && picked.length > 0 && !!amountMicro;

  async function fund() {
    if (!store.wallet || !amountMicro) return;
    setBusy(true);
    try {
      const builder = new wasm.WasmVaultFundingBuilder(store.wallet, ctx.setup.record!);
      for (const u of picked) {
        const handle = store.getHandle(u.id);
        if (!handle) throw new Error("One of your coins is not ready to spend. Wait for the wallet to finish syncing.");
        builder.addInput(handle);
      }
      // A vault with an audit key is funded so that the audit key can read the deposit.
      if (ctx.audit) builder.withAuditSecret(ctx.audit.secretHex);
      builder.withAmount(amountMicro);
      builder.withFee(fee);
      const built = JSON.parse(builder.build()) as { transactionJson: string; outputJson: string; inputMaskHex: string };
      const out = await submitViaMiddleware(broadcastBaseUrl(store.nodeUrl, store.scannerUrl), built.transactionJson);
      if (!out.accepted) throw new Error(`The network rejected the funding transaction: ${out.result}`);
      store.spendInputs(picked.map((u) => u.id), 0n, null);
      try {
        await postDeposit(entry.relay, entry.token, {
          outputJson: built.outputJson, inputMaskHex: built.inputMaskHex, valueMicro: amountMicro.toString(), fundedAt: Date.now(),
        });
      } catch (e) {
        // The money is already in the vault; without this record nobody can spend it. Keep the user from losing it.
        window.prompt("Funds were sent but could not be recorded. Copy this text and keep it safe, then add it again later.", JSON.stringify(built));
        throw e;
      }
      toast({ tone: "success", title: "Funds sent to the vault", message: "They become spendable once the network confirms (a few minutes)." });
      onDone();
    } catch (e) {
      toast({ tone: "error", title: "Could not fund the vault", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="space-y-3 p-4">
      <p className="font-semibold text-[var(--tari-text)]">Add funds from your wallet</p>
      {wrongNetwork && <Note tone="warn">Switch this wallet to {entry.vault.network} to fund the vault.</Note>}
      <Field label="Amount (tXTM)">
        <TextInput value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="10" />
      </Field>
      {amountMicro && <p className="text-xs text-zinc-500">Network fee about {formatMicro(fee)} tXTM. {picked.length === 0 && "Not enough spendable balance."}</p>}
      <div className="flex gap-2">
        <Button loading={busy} disabled={!ready} onClick={() => void fund()}>Send to vault</Button>
        <Button variant="ghost" onClick={onDone}>Cancel</Button>
      </div>
    </Card>
  );
}

function NewPayment({ entry, deposits, onCancel, onCreated }: { entry: Unlocked; deposits: Deposit[]; onCancel: () => void; onCreated: (pid: string) => void }) {
  const ctx = entry.ctx!;
  const store = useStore();
  const toast = useToast();
  const [depId, setDepId] = useState(deposits[0]?.id ?? "");
  const [recipient, setRecipient] = useState("");
  const [amountText, setAmountText] = useState("");
  const [feeText, setFeeText] = useState(() => formatMicro(vaultFee(1, 2, ctx.n, ctx.m)));
  const [busy, setBusy] = useState(false);
  const dep = deposits.find((d) => d.id === depId);
  const fee = tariToMicro(feeText);
  const amount = tariToMicro(amountText);
  const depValue = dep ? BigInt(dep.valueMicro) : 0n;
  const maxAmount = fee !== null && depValue > fee ? depValue - fee : 0n;
  const change = amount !== null && fee !== null ? depValue - amount - fee : null;
  const parsed = useMemo(() => parseAddress(recipient), [recipient]);
  const addressOk = !!parsed && !parsed.isSingle && parsed.network === entry.vault.network;
  const feeOk = fee !== null && fee > 0n && fee <= 1_000_000n;
  const amountOk = amount !== null && amount > 0n && fee !== null && change !== null && change >= 0n && fee <= amount;
  const ok = !!dep && addressOk && feeOk && amountOk;

  async function create() {
    if (!dep || fee === null || amount === null) return;
    setBusy(true);
    try {
      const { pid, link } = await createPaymentRequest(ctx, { deposit: dep, recipient: recipient.trim(), amountMicro: amount, feeMicro: fee });
      void link; // no recipient step: the output is locked to the address and every signer checks it
      onCreated(pid);
    } catch (e) {
      toast({ tone: "error", title: "Could not create the payment", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="space-y-3 p-4">
      <p className="font-semibold text-[var(--tari-text)]">New payment</p>
      <Field label="Pay from deposit">
        <select className="w-full rounded-xl border bg-[var(--tari-bg-input)] px-3 py-2.5 text-sm text-[var(--tari-text)]" style={{ borderColor: "var(--tari-border)" }} value={depId} onChange={(e) => { setDepId(e.target.value); setAmountText(""); }}>
          {deposits.map((d) => <option key={d.id} value={d.id}>{formatMicro(BigInt(d.valueMicro))} tXTM{d.note === "change" ? " · change" : ""} · {new Date(d.fundedAt).toLocaleString()}</option>)}
        </select>
      </Field>
      <Field label="Pay to (address)" hint={recipient && !addressOk ? "Use a full wallet address on the same network as the vault." : undefined}>
        <TextInput mono value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder="Paste the recipient's address" error={!!recipient && !addressOk} />
      </Field>
      {store.addressInfo && (
        <button className="text-xs text-[var(--st-violet)] underline" onClick={() => setRecipient(store.addressInfo!.base58)}>Use my own wallet address</button>
      )}
      <Field label="Amount (tXTM)" hint={maxAmount > 0n ? `Up to ${formatMicro(maxAmount)} tXTM. Whatever you don't send stays in the vault.` : undefined}>
        <div className="flex gap-2">
          <TextInput value={amountText} onChange={(e) => setAmountText(e.target.value)} inputMode="decimal" placeholder="1.5" />
          <Button variant="outline" disabled={maxAmount === 0n} onClick={() => setAmountText(formatMicro(maxAmount).replace(/,/g, ""))}>Max</Button>
        </div>
      </Field>
      <Field label="Network fee (tXTM)">
        <TextInput value={feeText} onChange={(e) => setFeeText(e.target.value)} inputMode="decimal" />
      </Field>
      {fee !== null && fee > 1_000_000n && <Note tone="danger">Fees above 1 tXTM are blocked for safety.</Note>}
      {amountOk && change !== null && (
        <Note>
          Recipient gets <b>{formatMicro(amount!)}</b> tXTM. {change > 0n ? <><b>{formatMicro(change)}</b> tXTM goes back into the vault.</> : "Nothing is left over."}
        </Note>
      )}
      {amount !== null && change !== null && change < 0n && <Note tone="danger">That is more than the deposit holds after the fee.</Note>}
      <p className="text-xs text-zinc-500">Any {ctx.m} of the {ctx.n} members can approve. The first {ctx.m} to join become the signers.</p>
      <div className="flex gap-2">
        <Button loading={busy} disabled={!ok} onClick={() => void create()}><ShieldCheck size={15} /> Create payment</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </Card>
  );
}

export type { RecipientLink };
export { linkUrl };
