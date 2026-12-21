import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Copy, KeyRound, Plus, ShieldCheck, Users } from "lucide-react";
import { useStore } from "../../store";
import { Badge, Button, Card, CopyButton, Field, Segmented, TextInput } from "../ui";
import { useToast } from "../toast";
import { importSecretKey, newSecretKey } from "../../lib/vault/crypto";
import { createRelayVault, readVaultMeta, VaultRelay } from "../../lib/vault/relay";
import { linkUrl, parseLink, type VaultLink } from "../../lib/vault/links";
import { claimMySlot, mySlot, publishVaultKey, spendKeyOf } from "../../lib/vault/membership";
import { loadVaults, removeVault, saveVault, type StoredVault } from "../../lib/vault/storage";
import { getUnlocked, relayBase, unlockVault, wasm, type Unlocked } from "../../lib/vault/runtime";
import { Note, NETWORK_FOR_VAULTS } from "./shared";
import { VaultHome } from "./VaultHome";
import { ReceiptPage } from "./ReceiptPage";
import { AuditLedger, decodeAuditPackage, type AuditPackage } from "./AuditLedger";

type View =
  | { k: "list" }
  | { k: "create" }
  | { k: "audit" }
  | { k: "join"; link: Extract<VaultLink, { t: "invite" }> }
  | { k: "open"; vid: string; sid?: string }
  | { k: "receipt"; link: Extract<VaultLink, { t: "receipt" }> };

function viewForLink(link: VaultLink | null | undefined): View | null {
  if (!link) return null;
  if (link.t === "invite") {
    const mine = loadVaults().find((v) => v.vid === link.vid);
    return mine ? { k: "open", vid: mine.vid } : { k: "join", link };
  }
  if (link.t === "sweep") return { k: "open", vid: link.vid, sid: link.sid };
  return { k: "receipt", link };
}

export function VaultPanel({ initialLink }: { initialLink?: VaultLink | null }) {
  const [view, setView] = useState<View>(() => viewForLink(initialLink) ?? { k: "list" });
  const [vaults, setVaults] = useState<StoredVault[]>(() => loadVaults());
  const refresh = () => setVaults(loadVaults());

  useEffect(() => {
    const next = viewForLink(initialLink);
    if (next) setView(next);
  }, [initialLink]);

  if (view.k === "audit") return <AuditTool onBack={() => setView({ k: "list" })} />;
  if (view.k === "create") return <Create onDone={(vid) => { refresh(); setView({ k: "open", vid }); }} onBack={() => setView({ k: "list" })} />;
  if (view.k === "join")
    return <Join link={view.link} onDone={(vid) => { refresh(); setView({ k: "open", vid }); }} onBack={() => setView({ k: "list" })} />;
  if (view.k === "receipt") return <ReceiptPage link={view.link} onBack={() => setView({ k: "list" })} />;
  if (view.k === "open") {
    const vault = vaults.find((v) => v.vid === view.vid);
    if (!vault) return <List vaults={vaults} setView={setView} refresh={refresh} />;
    return <Unlock vault={vault} onBack={() => setView({ k: "list" })} openSid={view.sid} />;
  }
  return <List vaults={vaults} setView={setView} refresh={refresh} />;
}

// ---------------------------------------------------------------------------------------------

function List({ vaults, setView, refresh }: { vaults: StoredVault[]; setView: (v: View) => void; refresh: () => void }) {
  const toast = useToast();
  const [paste, setPaste] = useState("");
  function openPasted() {
    const link = parseLink(paste.trim());
    if (!link) return toast({ tone: "error", title: "That is not a vault link" });
    const next = viewForLink(link);
    if (next) setView(next);
  }
  return (
    <div className="space-y-5">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-bold text-[var(--tari-text)]">
          <Users size={18} /> Shared vaults
        </h2>
        <p className="mt-1 text-sm text-zinc-500">
          Funds that need several people to approve. Pick how many approvals are needed (for example 2 of 3, or 5 of 7).
          Nobody can move the money alone, and no one has to trust the server.
        </p>
      </div>
      {vaults.length === 0 && <Note>You are not part of any vault yet. Create one, or open an invite link someone sent you.</Note>}
      <div className="space-y-2.5">
        {vaults.map((v) => (
          <Card key={v.vid} className="flex items-center justify-between gap-3 p-4">
            <button className="min-w-0 flex-1 text-left" onClick={() => setView({ k: "open", vid: v.vid })}>
              <p className="truncate font-semibold text-[var(--tari-text)]">{v.label}</p>
              <p className="text-xs text-zinc-500">
                {v.m} of {v.n} approvals · {v.network}
              </p>
            </button>
            <Badge tone="violet">{v.m}/{v.n}</Badge>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                if (window.confirm(`Remove "${v.label}" from this browser? Nothing is lost: open the vault link again with the same wallet to come back.`)) {
                  removeVault(v.vid);
                  refresh();
                }
              }}
            >
              Remove
            </Button>
          </Card>
        ))}
      </div>
      <div className="flex flex-wrap gap-2.5">
        <Button onClick={() => setView({ k: "create" })}>
          <Plus size={15} /> Create a vault
        </Button>
        <Button variant="outline" onClick={() => setView({ k: "audit" })}>
          <ShieldCheck size={15} /> Audit a vault
        </Button>
      </div>
      <div className="space-y-2 border-t pt-4" style={{ borderColor: "var(--tari-border)" }}>
        <Field label="Have an invite or payment link?">
          <div className="flex gap-2">
            <TextInput value={paste} onChange={(e) => setPaste(e.target.value)} placeholder="Paste the link here" />
            <Button variant="outline" onClick={openPasted} disabled={!paste.trim()}>
              Open
            </Button>
          </div>
        </Field>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------

function AuditTool({ onBack }: { onBack: () => void }) {
  const [text, setText] = useState("");
  const pkg: AuditPackage | null = useMemo(() => decodeAuditPackage(text.trim()), [text]);
  return (
    <div className="space-y-4">
      <Button variant="ghost" size="sm" onClick={onBack}><ArrowLeft size={14} /> Back</Button>
      <h2 className="text-lg font-bold text-[var(--tari-text)]">Audit a vault</h2>
      <p className="text-sm text-zinc-500">
        Paste the audit package a member gave you. With it you can read the amount of every deposit and payment of that vault from the chain.
        You cannot spend, and you cannot see who was paid.
      </p>
      <Field label="Audit package">
        <TextInput value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste here" spellCheck={false} />
      </Field>
      {text.trim() && !pkg && <Note tone="warn">That is not an audit package.</Note>}
      {pkg && <AuditLedger pkg={pkg} />}
    </div>
  );
}

const short = (a: string) => `${a.slice(0, 10)}…${a.slice(-6)}`;

function Create({ onDone, onBack }: { onDone: (vid: string) => void; onBack: () => void }) {
  const toast = useToast();
  const { wallet } = useStore();
  const [name, setName] = useState("");
  const [n, setN] = useState(3);
  const [m, setM] = useState(2);
  const [me, setMe] = useState("");
  const [others, setOthers] = useState<string[]>(Array(11).fill(""));
  const [busy, setBusy] = useState(false);
  const [audit, setAudit] = useState(false);
  const [done, setDone] = useState<{ vid: string; link: string } | null>(null);

  const mChoices = useMemo(() => Array.from({ length: n - 1 }, (_, i) => i + 2), [n]);
  const myAddress = useMemo(() => {
    try {
      const a = wallet?.getAddress();
      const text = a?.toBase58() ?? "";
      a?.free();
      return text;
    } catch {
      return "";
    }
  }, [wallet]);
  const list = others.slice(0, n - 1).map((x) => x.trim());
  const keys = list.map((a) => (a ? spendKeyOf(wasm, a) : null));
  const bad = keys.some((k) => k === null) || new Set(keys).size !== keys.length || keys.includes(spendKeyOf(wasm, myAddress));
  const ok = !!wallet && name.trim() && me.trim() && !bad;

  async function create() {
    if (!wallet) return;
    setBusy(true);
    try {
      const addresses = [myAddress, ...list];
      const vid = await createRelayVault(relayBase(), { m, n, network: NETWORK_FOR_VAULTS, addresses, ...(audit ? { audit: true } : {}) });
      const token = await claimMySlot(relayBase(), vid, 0, wallet);
      const vaultKey = newSecretKey();
      const relay = new VaultRelay(relayBase(), vid, await importSecretKey(vaultKey));
      await publishVaultKey(wasm, relay, token, addresses, vaultKey);
      const stored: StoredVault = { vid, label: name.trim(), network: NETWORK_FOR_VAULTS, m, n, slot: 0, me: me.trim(), createdAt: Date.now() };
      saveVault(stored);
      await unlockVault(stored, wallet);
      setDone({ vid, link: linkUrl(window.location.origin, { t: "invite", vid }) });
    } catch (e) {
      toast({ tone: "error", title: "Could not create the vault", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <div className="space-y-4">
        <h2 className="text-lg font-bold text-[var(--tari-text)]">Vault created</h2>
        <p className="text-sm text-zinc-500">
          Send this one link to the other members. It holds no secret: each person opens it with their own wallet (the address you
          listed for them), and that wallet is what makes them a member.
        </p>
        <div className="flex items-center gap-2 rounded-xl border p-2.5" style={{ borderColor: "var(--tari-border)" }}>
          <input readOnly value={done.link} className="min-w-0 flex-1 truncate bg-transparent font-mono text-[11px] text-zinc-500 outline-none" onFocus={(e) => e.currentTarget.select()} />
          <CopyButton text={done.link} />
        </div>
        <Button onClick={() => onDone(done.vid)}>Continue</Button>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <BackTitle onBack={onBack} title="Create a vault" />
      <Field label="Vault name">
        <TextInput value={name} onChange={(e) => setName(e.target.value)} placeholder="Family savings" maxLength={40} />
      </Field>
      <Field label="How many people hold keys?">
        <Segmented
          value={String(n)}
          onChange={(v) => { const next = Number(v); setN(next); if (m > next) setM(next); }}
          options={[3, 4, 5, 6, 7, 9, 12].map((x) => ({ value: String(x), label: String(x) }))}
        />
      </Field>
      <Field label="Approvals needed to spend" hint={`${m} of ${n}: any ${m} of the ${n} people can approve a payment together; fewer than ${m} can do nothing.`}>
        <Segmented value={String(m)} onChange={(v) => setM(Number(v))} options={mChoices.map((x) => ({ value: String(x), label: String(x) }))} />
      </Field>
      <label className="flex items-start gap-2.5 text-sm text-[var(--tari-text)]">
        <input type="checkbox" className="mt-1" checked={audit} onChange={(e) => setAudit(e.target.checked)} />
        <span>
          Make amounts auditable
          <span className="block text-xs text-zinc-500">
            Adds an audit key that all members share. Whoever holds it can read every amount that enters or leaves this vault, and nothing
            else: not who was paid, and it cannot spend. It cannot be added or removed later.
          </span>
        </span>
      </label>
      <Field label="Your name in this vault" hint={`You are member 1, using this wallet (${myAddress ? short(myAddress) : "…"}).`}>
        <TextInput value={me} onChange={(e) => setMe(e.target.value)} placeholder="Alex" maxLength={40} />
      </Field>
      {Array.from({ length: n - 1 }, (_, i) => (
        <Field key={i} label={`Member ${i + 2}'s wallet address`} hint={i === 0 ? "Ask them to copy it from Receive in their wallet. Their wallet's own key makes them a member; you never see or hold it." : undefined}>
          <TextInput value={others[i]} onChange={(e) => setOthers((o) => o.map((x, j) => (j === i ? e.target.value : x)))} placeholder="Tari address" spellCheck={false} />
        </Field>
      ))}
      {bad && list.some(Boolean) && <Note tone="warn">Each member needs a different, valid Tari address, and yours is added automatically.</Note>}
      <Note>Test network (Esmeralda) only. Do not use real funds.</Note>
      <Button loading={busy} disabled={!ok} onClick={() => void create()}>
        <ShieldCheck size={15} /> Create vault
      </Button>
    </div>
  );
}

function BackTitle({ onBack, title }: { onBack: () => void; title: string }) {
  return (
    <div className="flex items-center gap-2">
      <button onClick={onBack} className="rounded-full p-1.5 text-zinc-500 hover:text-[var(--tari-text)]" aria-label="Back">
        <ArrowLeft size={16} />
      </button>
      <h2 className="text-lg font-bold text-[var(--tari-text)]">{title}</h2>
    </div>
  );
}

function Join({ link, onDone, onBack }: { link: Extract<VaultLink, { t: "invite" }>; onDone: (vid: string) => void; onBack: () => void }) {
  const toast = useToast();
  const { wallet } = useStore();
  const [me, setMe] = useState("");
  const [busy, setBusy] = useState(false);
  const [meta, setMeta] = useState<Awaited<ReturnType<typeof readVaultMeta>> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    readVaultMeta(relayBase(), link.vid).then(
      (m) => alive && setMeta(m),
      (e) => alive && setProblem(e instanceof Error ? e.message : String(e)),
    );
    return () => { alive = false; };
  }, [link.vid]);

  const slot = meta && wallet ? mySlot(wasm, wallet, meta) : -1;
  const ok = !!meta && !!wallet && slot >= 0 && me.trim() && meta.network === NETWORK_FOR_VAULTS;

  async function join() {
    if (!meta || !wallet) return;
    setBusy(true);
    try {
      await claimMySlot(relayBase(), link.vid, slot, wallet);
      const stored: StoredVault = {
        vid: link.vid, label: link.label ?? `Vault ${link.vid.slice(0, 6)}`, network: meta.network, m: meta.m, n: meta.n,
        slot, me: me.trim(), createdAt: Date.now(),
      };
      saveVault(stored);
      await unlockVault(stored, wallet);
      onDone(link.vid);
    } catch (e) {
      toast({ tone: "error", title: "Could not join", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <BackTitle onBack={onBack} title="Join a vault" />
      {problem && <Note tone="warn">{problem}</Note>}
      {meta && (
        <>
          <p className="text-sm text-zinc-500">
            A {meta.m}-of-{meta.n} vault. Members are the wallets below; yours is recognised by its own key, so there is nothing to
            paste and no secret in the link.
          </p>
          <Card className="space-y-1.5 p-4">
            {meta.addresses.map((a, i) => (
              <div key={a} className="flex items-center justify-between gap-3 text-sm">
                <span className="text-zinc-500">Member {i + 1}</span>
                <code className="rounded bg-[var(--tari-bg-input)] px-2 py-0.5 text-xs">{short(a)}{i === slot ? " (you)" : ""}</code>
              </div>
            ))}
          </Card>
          {slot < 0 && <Note tone="warn">This wallet is not on the member list, so it cannot join. Switch to the wallet whose address the creator listed.</Note>}
          {meta.network !== NETWORK_FOR_VAULTS && <Note tone="warn">This vault is on {meta.network}; vaults currently run on {NETWORK_FOR_VAULTS} only.</Note>}
          <Field label="Your name in this vault">
            <TextInput value={me} onChange={(e) => setMe(e.target.value)} placeholder="Sam" maxLength={40} />
          </Field>
          <Button loading={busy} disabled={!ok} onClick={() => void join()}>
            <KeyRound size={15} /> Join vault
          </Button>
        </>
      )}
    </div>
  );
}

function Unlock({ vault, onBack, openSid }: { vault: StoredVault; onBack: () => void; openSid?: string }) {
  const { wallet } = useStore();
  const [entry, setEntry] = useState<Unlocked | null>(() => getUnlocked(vault.vid) ?? null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (entry || !wallet) return;
    let alive = true;
    unlockVault(vault, wallet).then(
      (u) => alive && setEntry(u),
      (e) => alive && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => { alive = false; };
  }, [entry, wallet, vault]);

  if (entry) return <VaultHome entry={entry} onBack={onBack} openSid={openSid} />;
  return (
    <div className="space-y-4">
      <BackTitle onBack={onBack} title={vault.label} />
      {error ? <Note tone="warn">{error}</Note> : <Note>Opening the vault with your wallet…</Note>}
    </div>
  );
}

export { Copy };
