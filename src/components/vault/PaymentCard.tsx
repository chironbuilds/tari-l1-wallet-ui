import { useEffect, useRef, useState } from "react";
import { ArrowLeft, CheckCircle2, ShieldAlert } from "lucide-react";
import { Badge, Button, Card, CopyButton } from "../ui";
import { useToast } from "../toast";
import { formatMicro, truncMiddle } from "../../lib/format";
import { BadPartialError, advanceSweep, cancelSweep, createPaymentRequest, ensureSession, joinPayment, readPayment, resolveDeposit, reviewTerms, stalledSlots, type PaymentSummary, type SweepView, type VaultCtx } from "../../lib/vault/flow";
import { linkUrl } from "../../lib/vault/links";
import type { StoredVault } from "../../lib/vault/storage";
import { PhaseBadge } from "./VaultHome";
import { Note, Step, usePoll } from "./shared";

type Review = Awaited<ReturnType<typeof reviewTerms>>;

export function PaymentCard({ ctx, vault, sid, onBack }: { ctx: VaultCtx; vault: StoredVault; sid: string; onBack: () => void }) {
  const toast = useToast();
  const [view, setView] = useState<SweepView | null>(null);
  const [summary, setSummary] = useState<PaymentSummary | null>(null);
  const [review, setReview] = useState<Review>(null);
  const [error, setError] = useState<string | null>(null);
  const [joined, setJoined] = useState(false);
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const reviewedFor = useRef<string | null>(null);

  // Mid-signing state lives only in memory (by design), so warn before the page is closed or reloaded.
  const signingInFlight = !!view && view.live && view.mine.committed && !view.mine.signed && view.phase !== "published" && view.phase !== "cancelled";
  useEffect(() => {
    if (!signingInFlight) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [signingInFlight]);

  const step = async (opts: { join?: boolean; approve?: boolean; publish?: boolean } = {}) => {
    let current = await readPayment(ctx, sid);
    if (!current) throw new Error("this payment does not exist in this vault");
    // Enough members have joined: any client creates the signing session (one winner, write-once).
    if (!current.sweep && current.request && !current.request.cancelled && current.request.joins.length >= ctx.m) {
      await ensureSession(ctx, sid);
      current = (await readPayment(ctx, sid)) ?? current;
    }
    setSummary(current);
    if (!current.sweep) {
      setError(null);
      return null;
    }
    const req = current.request;
    const iJoined = joined || opts.join || !!req?.iJoined;
    // One click: approving a payment request is joining it. Whoever approved is part of the quorum (the
    // first m to approve), and their signer approves automatically, but only if its own review of the
    // proposal matches the terms in the request exactly.
    const next = await advanceSweep(ctx, sid, {
      assemble: true,
      join: iJoined,
      approve: req ? iJoined : approved || opts.approve,
      expect: req ? { recipient: req.terms.recipient, amountMicro: BigInt(req.terms.amountMicro), feeMicro: BigInt(req.terms.feeMicro) } : undefined,
      publish: opts.publish,
    });
    setView(next);
    setError(null);
    if (next.proposal && next.receipt && reviewedFor.current !== next.proposal && next.mine.revealed && !next.mine.approved) {
      reviewedFor.current = next.proposal;
      try {
        setReview(await reviewTerms(ctx, next));
      } catch (e) {
        setReview(null);
        setError(`This payment failed the safety review and must not be approved: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return next;
  };

  async function joinRequest() {
    setBusy(true);
    try {
      await joinPayment(ctx, sid);
      await step();
    } catch (e) {
      toast({ tone: "error", title: "Could not join", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  usePoll(
    async () => {
      try {
        await step();
      } catch (e) {
        if (e instanceof BadPartialError) setBlamed(e.slots);
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    2500,
    view?.phase !== "published" && view?.phase !== "cancelled" && summary?.phase !== "cancelled",
    [joined, approved],
  );
  useEffect(() => { void step().catch((e) => setError(e instanceof Error ? e.message : String(e))); /* eslint-disable-next-line */ }, []);

  const act = async (opts: { join?: boolean; approve?: boolean; publish?: boolean }, on?: () => void) => {
    setBusy(true);
    try {
      on?.();
      await step(opts);
    } catch (e) {
      toast({ tone: "error", title: "That did not work", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
      setPublishing(false);
    }
  };

  /** Same terms, new payment: cancels the stuck one, asks again, and the person asking joins as before. */
  /** Members whose signature failed to verify in the last attempt. */
  const [blamed, setBlamed] = useState<number[]>([]);
  const stalled = view && view.phase !== "cancelled" && view.phase !== "published" && Date.now() - view.meta.createdAt > 120_000 ? stalledSlots(ctx, view).filter((s) => s !== ctx.slot) : [];
  // Who the current signing step waits for, at any time (the stalled warning above waits two minutes).
  const waitingFor = view ? stalledSlots(ctx, view).filter((s) => s !== ctx.slot) : [];
  const nameOf = (slot: number) => ctx.setup.members.find((m) => m.slot === slot)?.label || `member ${slot + 1}`;

  async function redo() {
    if (!summary) return;
    setBusy(true);
    try {
      const deposit = await resolveDeposit(ctx, summary.depositId);
      if (!deposit) throw new Error("the deposit for this payment is missing");
      // Members who held the last attempt up are left out of the next one, so they cannot do it twice.
      const exclude = new Set<number>(summary.request?.terms.exclude ?? []);
      if (view) for (const slot of stalledSlots(ctx, view)) if (slot !== ctx.slot) exclude.add(slot);
      for (const slot of blamed) if (slot !== ctx.slot) exclude.add(slot);
      await cancelSweep(ctx, sid);
      const { pid, link } = await createPaymentRequest(ctx, { deposit, recipient: summary.recipient, amountMicro: summary.amountMicro, feeMicro: summary.feeMicro, exclude: [...exclude] });
      void link;
      toast({ tone: "success", title: "Payment started again", message: exclude.size ? `${exclude.size} member${exclude.size === 1 ? "" : "s"} who did not respond will be left out. Approve it again to get it moving.` : "Approve it again to get it moving." });
      onBack();
    } catch (e) {
      toast({ tone: "error", title: "Could not start it again", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!window.confirm("Cancel this payment for everyone in the vault? The funds stay in the vault and nothing is sent.")) return;
    setBusy(true);
    try {
      await cancelSweep(ctx, sid);
      await step();
      toast({ tone: "success", title: "Payment cancelled" });
    } catch (e) {
      toast({ tone: "error", title: "Could not cancel", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  if (!view && summary?.request) {
    const r = summary.request;
    const names = r.joins.map((j) => ctx.setup.members[j.index]?.label).filter(Boolean);
    const cancelledReq = r.cancelled;
    return (
      <div className="space-y-5">
        <Back onBack={onBack} badge={<PhaseBadge phase={summary.phase} />} />
        <Card className="space-y-1.5 p-5">
          <p className="text-xs font-semibold tracking-wider text-zinc-500 uppercase">Payment request</p>
          <p className="text-3xl font-bold text-[var(--tari-text)]">{formatMicro(summary.amountMicro)} <span className="text-base font-medium text-zinc-500">tXTM</span></p>
          <p className="break-all font-mono text-xs text-zinc-500">to {summary.recipient}</p>
          <p className="text-xs text-zinc-500">Network fee {formatMicro(summary.feeMicro)} tXTM{summary.changeMicro > 0n ? ` · ${formatMicro(summary.changeMicro)} tXTM stays in the vault` : ""}</p>
        </Card>
        {error && <Note tone="danger">{error}</Note>}
        {cancelledReq ? (
          <Note tone="warn">This payment was cancelled. Nothing was sent.</Note>
        ) : (
          <>
            <ol className="space-y-2">
              <Step done={r.joins.length >= ctx.m} active={r.joins.length < ctx.m}>Approvals ({Math.min(r.joins.length, ctx.m)} of {ctx.m})</Step>
            </ol>
            {names.length > 0 && <p className="text-sm text-zinc-500">Approved by: {names.join(", ")}</p>}
            {!r.iJoined && r.joins.length < ctx.m && (
              <div className="space-y-2">
                <Note>Any {ctx.m} of the {ctx.n} members can approve. Check the address and amount above, then approve.</Note>
                <Button loading={busy} onClick={() => void joinRequest()}><CheckCircle2 size={15} /> Approve this payment</Button>
              </div>
            )}
            {!r.iJoined && r.joins.length >= ctx.m && <Note>Enough members have already approved this payment, so you are not needed for it.</Note>}
            {r.iJoined && r.joins.length < ctx.m && <Note>You approved. Waiting for {ctx.m - r.joins.length} more member{ctx.m - r.joins.length === 1 ? "" : "s"}. Keep this page open.</Note>}
            <Button variant="outline" loading={busy} onClick={() => void cancel()}>Cancel this payment</Button>
          </>
        )}
        {recipientLinkFor(sid) && !cancelledReq && r.terms.requireReceipt && (
          <Card className="space-y-2 p-4">
            <p className="font-semibold text-[var(--tari-text)]">Send this to the recipient</p>
            <p className="text-xs text-zinc-500">They open it in their own wallet to confirm the address is theirs. Until they do, nobody can approve.</p>
            <div className="flex items-center gap-2 rounded-xl border p-2.5" style={{ borderColor: "var(--tari-border)" }}>
              <input readOnly value={recipientLinkFor(sid)!} className="min-w-0 flex-1 truncate bg-transparent font-mono text-[11px] text-zinc-500 outline-none" onFocus={(e) => e.currentTarget.select()} />
              <CopyButton text={recipientLinkFor(sid)!} />
            </div>
          </Card>
        )}
        <Card className="space-y-2 p-4">
          <p className="text-xs font-semibold tracking-wider text-zinc-500 uppercase">Invite members to this payment</p>
          <div className="flex items-center gap-2 rounded-xl border p-2.5" style={{ borderColor: "var(--tari-border)" }}>
            <input readOnly value={linkUrl(window.location.origin, { t: "sweep", vid: vault.vid, sid })} className="min-w-0 flex-1 truncate bg-transparent font-mono text-[11px] text-zinc-500 outline-none" onFocus={(e) => e.currentTarget.select()} />
            <CopyButton text={linkUrl(window.location.origin, { t: "sweep", vid: vault.vid, sid })} />
          </div>
        </Card>
      </div>
    );
  }
  if (!view) return <div className="space-y-4"><Back onBack={onBack} />{error ? <Note tone="danger">{error}</Note> : <Note>Loading…</Note>}</div>;

  const t = view.terms;
  const isSigner = view.myPosition !== null;
  const signerCount = t.quorum.length;
  const names = t.quorum.map((i) => ctx.setup.members[i].label);
  const recipientLink = recipientLinkFor(sid);
  const shareLink = linkUrl(window.location.origin, { t: "sweep", vid: vault.vid, sid });
  const cancelled = view.phase === "cancelled";
  const canCancel = !cancelled && !view.finalTx && view.phase !== "published";
  const stale = !cancelled && isSigner && view.mine.committed && !view.live && !view.mine.signed && view.phase !== "published";

  return (
    <div className="space-y-5">
      <Back onBack={onBack} badge={<PhaseBadge phase={view.phase} />} />
      <Card className="space-y-1.5 p-5">
        <p className="text-xs font-semibold tracking-wider text-zinc-500 uppercase">Payment</p>
        <p className="text-3xl font-bold text-[var(--tari-text)]">{formatMicro(t.amountMicro)} <span className="text-base font-medium text-zinc-500">tXTM</span></p>
        <p className="break-all font-mono text-xs text-zinc-500">to {t.recipient}</p>
        <p className="text-xs text-zinc-500">Network fee {formatMicro(t.feeMicro)} tXTM · approvers: {names.join(", ")}</p>
      </Card>

      {error && <Note tone="danger">{error}</Note>}
      {cancelled && <Note tone="warn">This payment was cancelled. Nothing was sent and the funds are still in the vault.</Note>}

      <ol className="space-y-2">
        {!t.receiptWaived && (
          <>
            <Step done={view.phase !== "collecting"} active={view.phase === "collecting"}>Approvers join ({view.commits.filter(Boolean).length} of {signerCount})</Step>
            <Step done={["awaiting-receipt", "review", "signing", "assembling", "ready", "published"].includes(view.phase)} active={["revealing", "proposing"].includes(view.phase)}>Payment prepared</Step>
            <Step done={!!view.receipt} active={view.phase === "awaiting-receipt"}>Recipient confirms their address</Step>
          </>
        )}
        {t.receiptWaived && <Step done={view.phase !== "collecting" && view.phase !== "revealing"} active={view.phase === "collecting" || view.phase === "revealing"}>Approvers' pages connected ({(view.phase === "collecting" ? view.commits : view.reveals).filter(Boolean).length} of {signerCount})</Step>}
        <Step done={view.gates.every(Boolean)} active={view.phase === "review"}>{summary?.request ? "Each approver's wallet checks the payment" : "Approvals"} ({view.gates.filter(Boolean).length} of {signerCount})</Step>
        <Step done={view.partials.every(Boolean)} active={view.phase === "signing"}>Signing ({view.partials.filter(Boolean).length} of {signerCount})</Step>
        <Step done={!!view.finalTx} active={view.phase === "assembling"}>Transaction assembled</Step>
        <Step done={view.phase === "published"} active={view.phase === "ready"}>Sent to the network</Step>
      </ol>

      {stale && (
        <Note tone="warn">
          This page was reloaded while this payment was in progress, so your signing state for it is gone (it is never saved, for safety). The payment cannot finish. Start it again with the same details: the old one is cancelled and the funds stay in the vault.
        </Note>
      )}
      {stale && (
        <Button loading={busy} onClick={() => void redo()}>
          Start this payment again
        </Button>
      )}
      {!stale && (stalled.length > 0 || blamed.length > 0) && (
        <div className="space-y-2">
          <Note tone="warn">
            {blamed.length > 0
              ? `The signature from ${blamed.map(nameOf).join(" and ")} did not check out. `
              : `${stalled.map(nameOf).join(" and ")} has not responded for over two minutes. `}
            Any {ctx.m} of {ctx.n} members can approve, so you can start the payment again without them.
          </Note>
          <Button loading={busy} onClick={() => void redo()}>Start again without them</Button>
        </div>
      )}

      {isSigner && !cancelled && !view.mine.committed && view.phase === "collecting" && !summary?.request && (
        <div className="space-y-2">
          <Note>You are one of the approvers. Joining starts signing; nothing is approved until you review and approve below.</Note>
          <Button loading={busy} onClick={() => void act({ join: true }, () => setJoined(true))}>Join this payment</Button>
        </div>
      )}
      {isSigner && view.mine.committed && view.live && view.phase !== "published" && !view.mine.approved && view.phase !== "review" && (
        <Note>
          {waitingFor.length > 0
            ? `Your approval is in. Waiting for ${waitingFor.map(nameOf).join(" and ")} to open this payment in their wallet: signing happens live, so every approver's page must be open on it at the same time. Keep this page open.`
            : "Your approval is in. Preparing the payment with the other approvers. Keep this page open."}
        </Note>
      )}

      {view.phase === "review" && isSigner && view.live && !view.mine.approved && !summary?.request && (
        <Card className="space-y-3 p-4">
          <p className="flex items-center gap-2 font-semibold text-[var(--tari-text)]"><ShieldAlert size={16} /> Check before you approve</p>
          {review ? (
            <>
              <dl className="space-y-1.5 text-sm">
                <Row k="Pay to" v={review.recipient} mono />
                <Row k="Amount" v={`${formatMicro(BigInt(review.amountMicro))} tXTM`} />
                <Row k="Fee" v={`${formatMicro(BigInt(review.feeMicro))} tXTM`} />
              </dl>
              {review.recipient !== t.recipient || BigInt(review.amountMicro) !== t.amountMicro ? (
                <Note tone="danger">These details differ from what was requested. Do not approve.</Note>
              ) : (
                <Note>Confirm these match what you agreed with the others (read the address aloud if needed). The recipient has confirmed this address with their own wallet.</Note>
              )}
              <Button
                loading={busy}
                disabled={review.recipient !== t.recipient || BigInt(review.amountMicro) !== t.amountMicro}
                onClick={() => void act({ approve: true }, () => setApproved(true))}
              >
                <CheckCircle2 size={15} /> Approve this payment
              </Button>
            </>
          ) : <Note>Checking the payment…</Note>}
        </Card>
      )}
      {view.mine.approved && view.phase !== "published" && view.phase !== "ready" && <Note>You approved. Waiting for the rest.</Note>}

      {view.phase === "ready" && (
        <div className="space-y-2">
          {view.published && !view.published.accepted && <Note tone="danger">{/ORPHAN/i.test(view.published.result) ? "The network cannot see the vault's deposit yet. The deposit has to be mined into a block first (about 2 minutes on Esmeralda), then try again." : `The network did not accept it: ${view.published.result}. You can try again.`}</Note>}
          <Button loading={busy || publishing} onClick={() => void act({ publish: true }, () => setPublishing(true))}>Send to the network</Button>
          <p className="text-xs text-zinc-500">Any member of the vault can send it. It is already fully signed.</p>
        </div>
      )}
      {view.phase === "published" && <Note>Sent. The recipient will see it once it confirms on the network.</Note>}

      {recipientLink && !view.receipt && !t.receiptWaived && (
        <Card className="space-y-2 p-4">
          <p className="font-semibold text-[var(--tari-text)]">Send this to the recipient</p>
          <p className="text-xs text-zinc-500">They open it in their own wallet to confirm the address is theirs. Until they do, nobody can approve.</p>
          <div className="flex items-center gap-2 rounded-xl border p-2.5" style={{ borderColor: "var(--tari-border)" }}>
            <input readOnly value={recipientLink} className="min-w-0 flex-1 truncate bg-transparent font-mono text-[11px] text-zinc-500 outline-none" onFocus={(e) => e.currentTarget.select()} />
            <CopyButton text={recipientLink} />
          </div>
        </Card>
      )}
      <Card className="space-y-2 p-4">
        <p className="text-xs font-semibold tracking-wider text-zinc-500 uppercase">Invite approvers to this payment</p>
        <div className="flex items-center gap-2 rounded-xl border p-2.5" style={{ borderColor: "var(--tari-border)" }}>
          <input readOnly value={shareLink} className="min-w-0 flex-1 truncate bg-transparent font-mono text-[11px] text-zinc-500 outline-none" onFocus={(e) => e.currentTarget.select()} />
          <CopyButton text={shareLink} />
        </div>
        <p className="text-[11px] text-zinc-500">Safe to share with other vault members: it holds no secrets. They still need to unlock their own vault.</p>
      </Card>
      {canCancel && (
        <Button variant="outline" loading={busy} onClick={() => void cancel()}>Cancel this payment</Button>
      )}
      {!cancelled && view.finalTx && view.phase !== "published" && (
        <p className="text-[11px] text-zinc-500">This payment is fully signed, so it can no longer be cancelled.</p>
      )}
      <p className="text-[11px] text-zinc-500">Payment {truncMiddle(sid, 6, 4)}</p>
    </div>
  );
}

function Back({ onBack, badge }: { onBack: () => void; badge?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <button onClick={onBack} className="rounded-full p-1.5 text-zinc-500 hover:text-[var(--tari-text)]" aria-label="Back"><ArrowLeft size={16} /></button>
      <h2 className="flex-1 text-lg font-bold text-[var(--tari-text)]">Payment</h2>
      {badge ?? <Badge tone="slate">…</Badge>}
    </div>
  );
}

function Row({ k, v, mono }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4">
      <dt className="shrink-0 text-zinc-500">{k}</dt>
      <dd className={`text-right text-[var(--tari-text)] ${mono ? "break-all font-mono text-xs" : ""}`}>{v}</dd>
    </div>
  );
}

/** The recipient link is only known to the browser that created the payment (it holds a secret token). */
function recipientLinkFor(sid: string): string | null {
  try {
    const raw = localStorage.getItem(`vault-rl/${sid}`);
    if (!raw) return null;
    const l = JSON.parse(raw) as { vid: string; sid: string; receiptToken: string; receiptKey: string };
    return linkUrl(window.location.origin, { t: "receipt", vid: l.vid, sid: l.sid, rtoken: l.receiptToken, rkey: l.receiptKey });
  } catch {
    return null;
  }
}
