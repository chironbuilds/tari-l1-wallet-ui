import { useState } from "react";
import { ArrowLeft, BadgeCheck } from "lucide-react";
import { useStore } from "../../store";
import { Button, Card } from "../ui";
import { useToast } from "../toast";
import { formatMicro } from "../../lib/format";
import { confirmPayment, readPaymentRequest, type PaymentRequest } from "../../lib/vault/flow";
import { importSecretKey } from "../../lib/vault/crypto";
import { VaultRelay } from "../../lib/vault/relay";
import type { VaultLink } from "../../lib/vault/links";
import { relayBase } from "../../lib/vault/runtime";
import { Note, usePoll } from "./shared";

/** The recipient's side: their own wallet signs "this address, this output is mine" for the vault. */
export function ReceiptPage({ link, onBack }: { link: Extract<VaultLink, { t: "receipt" }>; onBack: () => void }) {
  const store = useStore();
  const toast = useToast();
  const [request, setRequest] = useState<PaymentRequest | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const mine = store.addressInfo?.base58;

  const rlink = { vid: link.vid, sid: link.sid, receiptToken: link.rtoken, receiptKey: link.rkey };
  const relay = () => importSecretKey(link.rkey).then((k) => new VaultRelay(relayBase(), link.vid, k));
  usePoll(
    async () => {
      try {
        const r = await readPaymentRequest(await relay(), rlink);
        setRequest(r.request);
        setConfirmed(r.confirmed);
        setErr(null);
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e));
      }
    },
    3000,
    !confirmed,
    [],
  );

  const addressMatches = !!request && !!store.wallet && (request.recipient === mine);

  async function confirm() {
    if (!store.wallet || !request) return;
    setBusy(true);
    try {
      await confirmPayment(await relay(), rlink, request, (a, b, c, d) => store.wallet!.confirmVaultRecipient(a, b, c, d));
      setConfirmed(true);
      toast({ tone: "success", title: "Confirmed", message: "The vault members can now approve this payment." });
    } catch (e) {
      toast({ tone: "error", title: "Could not confirm", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <button onClick={onBack} className="rounded-full p-1.5 text-zinc-500 hover:text-[var(--tari-text)]" aria-label="Back"><ArrowLeft size={16} /></button>
        <h2 className="text-lg font-bold text-[var(--tari-text)]">Incoming vault payment</h2>
      </div>
      {err && <Note tone="danger">{err}</Note>}
      {!request && !err && <Note>Waiting for the payment details…</Note>}
      {request && (
        <Card className="space-y-1.5 p-5">
          <p className="text-3xl font-bold text-[var(--tari-text)]">{formatMicro(BigInt(request.amountMicro))} <span className="text-base font-medium text-zinc-500">tXTM</span></p>
          <p className="break-all font-mono text-xs text-zinc-500">to {request.recipient}</p>
        </Card>
      )}
      {request && !addressMatches && !confirmed && (
        <Note tone="warn">This payment is addressed to an address that is not this wallet's. Only confirm from the wallet that owns the address above.</Note>
      )}
      {confirmed ? (
        <Note><BadgeCheck size={14} className="mr-1 inline" /> You confirmed this payment.</Note>
      ) : (
        <Button loading={busy} disabled={!request || !addressMatches} onClick={() => void confirm()}>
          <BadgeCheck size={15} /> Yes, this is my address
        </Button>
      )}
    </div>
  );
}
