import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, Coins, Hourglass, Send, ShieldCheck } from "lucide-react";
import { useStore, isSpendable } from "../../store";
import { Badge, Button, Card, CopyButton, Field, TextInput } from "../ui";
import { useToast } from "../toast";
import { formatMicro, tariToMicro, truncMiddle } from "../../lib/format";
import { FEATURES_AND_SCRIPTS_BYTES, broadcastBaseUrl, parseAddress, submitViaMiddleware } from "../../lib/tari";
import {
  continuePayment, createPaymentRequest, depositMined, forgetFinishedRounds, fundVault, joinPayment, settleFundings, depositsByOutput, markSpentFromChain, recordedOutputs, readBook, recoverFromChain, unusedDeposits,
  type Deposit, type PaymentSummary, type RecipientLink, type Setup,
} from "../../lib/vault/flow";
import { keepKitDeposits, refreshSetup, wasm, type Unlocked } from "../../lib/vault/runtime";
import { inviteFor, linkUrl } from "../../lib/vault/links";
import { rpcFetchOutputJson } from "../../lib/rpc";
import { PaymentCard } from "./PaymentCard";
import { createBackup } from "../../lib/vault/backup";
import { fundingStore, loadShare } from "../../lib/vault/shares";
import { loadVaults, saveVault } from "../../lib/vault/storage";
import { AuditLedger, encodeAuditPackage, type MemberScan } from "./AuditLedger";
import { LinkBox, Note, Step, usePoll } from "./shared";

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
  if (!entry.ctx) {
    return (
      <>
        <SettingUp entry={entry} setup={setup!} onBack={onBack} />
        {error && <div className="mt-4"><Note tone="warn">{error}</Note></div>}
      </>
    );
  }
  return <Ready entry={entry} onBack={onBack} openSid={openSid} />;
}

function Header({ vault, onBack, badge }: { vault: Unlocked["vault"]; onBack: () => void; badge?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <button onClick={onBack} className="rounded-full p-1.5 text-zinc-500 hover:text-[var(--tari-text)]" aria-label="Back">
        <ArrowLeft size={16} />
      </button>
      <h2 className="min-w-0 flex-1 truncate text-lg font-bold text-[var(--tari-text)]">{vault.label}</h2>
      <Badge tone="violet">{vault.m} of {vault.n}{vault.threshold ? " · threshold" : ""}</Badge>
      {badge}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

/** Key setup for a threshold vault: the members generate one shared key together. */
function SettingUpThreshold({ entry, onBack }: { entry: Unlocked; onBack: () => void }) {
  const { vault } = entry;
  const stage = entry.progress?.stage ?? "round1";
  const rank = { round1: 0, round2: 1, confirm: 2, proofs: 3, done: 4 }[stage];
  const link = linkUrl(window.location.origin, inviteFor(vault));
  const failed = entry.failed;
  const who = (failed?.slots ?? []).map((s) => `member ${s + 1}`).join(", ");
  return (
    <div className="space-y-5">
      <Header vault={vault} onBack={onBack} badge={<Badge tone={failed ? "red" : "amber"}>{failed ? "Failed" : "Setting up"}</Badge>} />
      <ol className="space-y-2">
        <Step done>Your wallet is a member</Step>
        <Step done={rank > 0} active={rank === 0}>Everyone opens the vault{entry.progress && rank === 0 ? ` (${entry.progress.have} of ${entry.progress.of})` : ""}</Step>
        <Step done={rank > 1} active={rank === 1}>Members exchange their parts of the key{entry.progress && rank === 1 ? ` (${entry.progress.have} of ${entry.progress.of})` : ""}</Step>
        <Step done={rank > 2} active={rank === 2}>Every member confirms they computed the same key{entry.progress && rank === 2 ? ` (${entry.progress.have} of ${entry.progress.of})` : ""}</Step>
        <Step done={rank > 3} active={rank === 3}>Shares are proven and sealed{entry.progress && rank === 3 ? ` (${entry.progress.have} of ${entry.progress.of})` : ""}</Step>
      </ol>
      {failed && (
        <Note tone="danger">
          {failed.message}{who ? ` The problem points at ${who}.` : ""} Do not put funds in this vault. Start again with a new vault.
        </Note>
      )}
      {!failed && rank === 0 && (
        <div className="space-y-2">
          <p className="text-sm text-zinc-500">Every member must open this link with their own wallet and keep this page open until the key is ready:</p>
          <LinkBox value={link} />
        </div>
      )}
      {!failed && entry.staleSlots && entry.staleSlots.length > 0 && (
        <Note tone="warn">
          {entry.staleSlots.map((s) => `Member ${s + 1}`).join(", ")} opened this vault with an older version of the wallet. Ask them to reload the page (or clear the site's cache) and open the vault again; setup carries on from where it stopped.
        </Note>
      )}
      {!failed && entry.progress && entry.progress.waitingOn.length > 0 && (
        <p className="text-sm text-zinc-500">
          Waiting for {entry.progress.waitingOn.filter((s) => s !== vault.slot).map((s) => `member ${s + 1}`).join(", ") || "the others"}. They need to open the vault link with their own wallet and keep the page open.
        </p>
      )}
      {!failed && <Note>Keep this page open until setup finishes. If it is closed or reloaded, open the vault again in this browser and setup carries on where it stopped.</Note>}
    </div>
  );
}

function SettingUp({ entry, setup, onBack }: { entry: Unlocked; setup: Setup; onBack: () => void }) {
  const { vault } = entry;
  if (vault.threshold) return <SettingUpThreshold entry={entry} onBack={onBack} />;
  const allJoined = setup.joined === vault.n;
  const myProof = setup.proofSlots.includes(vault.slot);
  const link = linkUrl(window.location.origin, inviteFor(vault));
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
          <LinkBox value={link} />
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
  // A payment link opened while this vault is already on screen (same tab) shows that payment.
  useEffect(() => {
    if (!openSid) return;
    setOpen(openSid);
    setMode("home");
  }, [openSid]);
  const [loaded, setLoaded] = useState(false);
  const [, bump] = useState(0);
  const settledAt = useRef(0);

  usePoll(
    async () => {
      // Funds sent from here whose record did not reach the vault yet (each check asks the node, so not every poll).
      if (Date.now() - settledAt.current > 20_000) {
        settledAt.current = Date.now();
        await settleFundings(ctx, fundingStore(entry.wallet, vault.vid)).catch(() => 0);
      }
      const book = await readBook(ctx);
      // Kept in this browser's recovery kit: what a move off the board carries if the board is gone by then.
      void keepKitDeposits(entry, unusedDeposits(book, (p) => p.phase === "published"));
      const list = book.payments;
      void forgetFinishedRounds(ctx, list);
      // Carry on with every payment this member already approved (signing progress is saved between
      // visits, so approvers do not need to be online together). Never joins or approves anything new.
      for (const p of list) {
        if (p.phase === "published" || p.phase === "cancelled") continue;
        if (!p.request?.iJoined && !p.sweep?.mine.committed) continue;
        try {
          await continuePayment(ctx, p.id);
        } catch {
          /* shown when the payment is opened; retried on the next poll */
        }
      }
      setDeposits(book.deposits);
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
    // Keyed by payment: nothing of one payment's card (its approval above all) may carry over to another.
    return <PaymentCard key={open} ctx={ctx} vault={vault} sid={open} onBack={() => setOpen(null)} onOpen={setOpen} />;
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

      <BackupCard entry={entry} deposits={deposits} onSaved={() => bump((x) => x + 1)} />
      {vault.threshold && !entry.vault.backedUp && (
        <Note tone="warn">Download a backup before you add funds. Your share of this vault's key exists only in this browser until you do.</Note>
      )}

      {ctx.audit && (
        <AuditCard
          audit={ctx.audit}
          record={ctx.setup.record!}
          createdAt={vault.createdAt}
          member={{
            watch: () => depositsByOutput(ctx),
            recorded: () => recordedOutputs(ctx),
            markSpent: (byOutput, spent) => {
              const n = markSpentFromChain(ctx, byOutput, spent);
              if (n > 0) bump((x) => x + 1);
              return n;
            },
            recover: async (hashes) => {
              const added = await recoverFromChain(ctx, hashes, (h) => rpcFetchOutputJson(h));
              bump((x) => x + 1);
              return added.length;
            },
          }}
        />
      )}

      {mode === "home" && (
        <div className="flex flex-wrap gap-2.5">
          <Button disabled={!!vault.threshold && !entry.vault.backedUp} onClick={() => setMode("fund")}><Coins size={15} /> Add funds</Button>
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

function BackupCard({ entry, deposits, onSaved }: { entry: Unlocked; deposits: Deposit[]; onSaved?: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      const { vault } = entry;
      const all = loadVaults();
      const index = vault.backupIndex ?? all.reduce((a, v) => Math.max(a, (v.backupIndex ?? -1) + 1), 0);
      if (vault.backupIndex === undefined) saveVault({ ...vault, backupIndex: index });
      const file = await createBackup(entry.wallet, index, {
        vid: vault.vid, network: vault.network, m: vault.m, n: vault.n, slot: vault.slot, label: vault.label, me: vault.me,
        createdAt: vault.createdAt, sealingKey: entry.sealingKey, record: entry.ctx?.setup.record ?? null,
        // Change is included: it can be recomputed only while the payment's records are on the relay or
        // board, and this file has to outlive both.
        deposits,
        ...(vault.backend === "ootle" && vault.board ? { backend: "ootle" as const, board: vault.board } : {}),
        ...(vault.relayId ? { relayId: vault.relayId, ...(vault.movedFrom ? { movedFrom: vault.movedFrom } : {}) } : {}),
        ...(vault.threshold ? { share: (await loadShare(entry.wallet, vault.vid)) ?? undefined } : {}),
        // Enough to move the vault to a new mailbox from this file alone.
        ...(entry.ctx ? { addresses: (await entry.relay.meta()).addresses, audit: !!entry.audit, members: entry.ctx.setup.members } : {}),
      });
      if (vault.threshold) {
        if (!(await loadShare(entry.wallet, vault.vid))) throw new Error("This wallet has no share for the vault to back up.");
        saveVault({ ...entry.vault, backupIndex: index, backedUp: true });
        entry.vault = { ...entry.vault, backupIndex: index, backedUp: true };
        onSaved?.();
      }
      const url = URL.createObjectURL(new Blob([file], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `vault-backup-${vault.vid.slice(0, 8)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      toast({ tone: "success", title: "Backup saved", message: "Keep the file. It opens only with this wallet's recovery phrase." });
    } catch (e) {
      toast({ tone: "error", title: "Could not make the backup", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="space-y-2 p-4">
      <p className="text-xs font-semibold tracking-wider text-zinc-500 uppercase">Backup</p>
      <p className="text-xs text-zinc-500">
        {entry.vault.backend === "ootle"
          ? "The vault's records stay on its Ootle board, but the board is only as available as Ootle's indexers. The backup file holds them too,"
          : "If you lose this browser and the server loses this vault, deposits cannot be spent without their records. The backup file holds them,"}
        encrypted so that only your wallet's recovery phrase opens it. Make a new one after you add funds.
        {entry.vault.threshold && " In a threshold vault the file also holds your share of the key, which cannot be recomputed from your recovery phrase: without this file and this browser, you are out of the vault."}
      </p>
      <Button variant="outline" loading={busy} onClick={() => void download()}>Download a backup</Button>
    </Card>
  );
}

function AuditCard({ audit, record, createdAt, member }: { audit: { secretHex: string; publicHex: string }; record: string; createdAt: number; member?: MemberScan }) {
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
    <AuditLedger pkg={pkg} member={member} />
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
      const { status, detail } = await fundVault(
        ctx,
        fundingStore(entry.wallet, entry.vault.vid),
        { outputJson: built.outputJson, inputMaskHex: built.inputMaskHex, valueMicro: amountMicro.toString(), fundedAt: Date.now() },
        () => submitViaMiddleware(broadcastBaseUrl(store.nodeUrl, store.scannerUrl), built.transactionJson),
      );
      if (status === "refused") throw new Error(`The network rejected the funding transaction: ${detail}`);
      if (status === "unknown") {
        toast({ tone: "error", title: "No answer from the network", message: "The funds may or may not have been sent. If they were, this wallet adds them to the vault once they are mined, while the vault is open in this browser. Check your balance in a few minutes before you try again." });
        return;
      }
      store.spendInputs(picked.map((u) => u.id), 0n, null);
      toast({ tone: "success", title: "Funds sent to the vault", message: status === "recorded"
        ? "They become spendable once the network confirms (a few minutes)."
        : "The vault's server could not be reached to record them. This wallet does that by itself once they are mined: open the vault in this browser again in a few minutes." });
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
  // Whether the chosen deposit is in a block yet. A node takes a payment chained on a funding transaction still in
  // its mempool (tested on LocalNet), but such a payment stands or falls with that funding, and a node that never
  // saw the funding refuses it after every approver has signed; so a payment waits for the block. null while
  // checking or when the node cannot say.
  const [mined, setMined] = useState<{ id: string; ok: boolean | null } | null>(null);
  // Keyed by id: the deposit list is re-read every few seconds and must not restart the check.
  const depOutput = dep?.outputJson;
  useEffect(() => {
    if (!depId || !depOutput) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      const ok = await depositMined(ctx, { id: depId, outputJson: depOutput } as Deposit);
      if (!live) return;
      setMined({ id: depId, ok });
      if (ok !== true) timer = setTimeout(() => void check(), 20_000); // until it is mined
    };
    void check();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [ctx, depId, depOutput]);
  const minedNow = mined && mined.id === depId ? mined.ok : undefined;
  const fee = tariToMicro(feeText);
  const amount = tariToMicro(amountText);
  const depValue = dep ? BigInt(dep.valueMicro) : 0n;
  const maxAmount = fee !== null && depValue > fee ? depValue - fee : 0n;
  const change = amount !== null && fee !== null ? depValue - amount - fee : null;
  const parsed = useMemo(() => parseAddress(recipient), [recipient]);
  const addressOk = !!parsed && !parsed.isSingle && parsed.network === entry.vault.network;
  const feeOk = fee !== null && fee > 0n && fee <= 1_000_000n;
  const amountOk = amount !== null && amount > 0n && fee !== null && change !== null && change >= 0n && fee <= amount;
  const ok = !!dep && addressOk && feeOk && amountOk && minedNow !== false && minedNow !== undefined;

  async function create() {
    if (!dep || fee === null || amount === null) return;
    setBusy(true);
    try {
      const { pid } = await createPaymentRequest(ctx, { deposit: dep, recipient: recipient.trim(), amountMicro: amount, feeMicro: fee });
      // Whoever asks for a payment approves it: they just typed its details.
      await joinPayment(ctx, pid);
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
      {deposits.length > 1 && <Field label="Pay from deposit">
        <select className="w-full rounded-xl border bg-[var(--tari-bg-input)] px-3 py-2.5 text-sm text-[var(--tari-text)]" style={{ borderColor: "var(--tari-border)" }} value={depId} onChange={(e) => { setDepId(e.target.value); setAmountText(""); }}>
          {deposits.map((d) => <option key={d.id} value={d.id}>{formatMicro(BigInt(d.valueMicro))} tXTM{d.note === "change" ? " · change" : ""} · {new Date(d.fundedAt).toLocaleString()}</option>)}
        </select>
      </Field>}
      {minedNow === undefined && dep && <p className="text-xs text-zinc-500">Checking that this deposit is on chain…</p>}
      {minedNow === false && <Note tone="danger">This deposit is not in a block yet. Wait until it is mined before paying from it (about 2 minutes on Esmeralda): until then a payment could only go through together with its funding transaction, or not at all. If it was added more than a few minutes ago, its funding transaction did not go through.</Note>}
      {minedNow === null && <Note tone="warn">Could not check with the network that this deposit is on chain. You can still create the payment.</Note>}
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
      {amount !== null && amount > 0n && fee !== null && change !== null && change >= 0n && fee > amount && <Note tone="danger">The amount must be at least the network fee ({formatMicro(fee)} tXTM).</Note>}
      <p className="text-xs text-zinc-500">Creating the payment approves it for you. It goes out once {ctx.m - 1} more of the other {ctx.n - 1} members approve{ctx.m === 2 ? "s" : ""}.</p>
      <div className="flex gap-2">
        <Button loading={busy} disabled={!ok} onClick={() => void create()}><ShieldCheck size={15} /> Create and approve</Button>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </Card>
  );
}

export type { RecipientLink };
export { linkUrl };
