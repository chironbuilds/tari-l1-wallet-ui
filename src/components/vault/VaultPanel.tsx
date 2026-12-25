import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, Copy, KeyRound, Plus, ShieldCheck, Users } from "lucide-react";
import { useStore } from "../../store";
import { Badge, Button, Card, CopyButton, Field, Segmented, TextInput } from "../ui";
import { useToast } from "../toast";
import { importSecretKey, newSecretKey } from "../../lib/vault/crypto";
import { adoptedRelayId, createRelayVault, readVaultMeta, VaultRelay } from "../../lib/vault/relay";
import { inviteMatches, linkUrl, parseLink, type VaultLink } from "../../lib/vault/links";
import { claimMySlot, mySlot, publishVaultKey, spendKeyOf } from "../../lib/vault/membership";
import { loadVaults, removeVault, saveVault, type StoredVault } from "../../lib/vault/storage";
import { getUnlocked, relayBase, unlockVault, wasm, type Unlocked } from "../../lib/vault/runtime";
import { Note, NETWORK_FOR_VAULTS } from "./shared";
import { VaultHome } from "./VaultHome";
import { ReceiptPage } from "./ReceiptPage";
import { AuditLedger, decodeAuditPackage, type AuditPackage } from "./AuditLedger";
import { openBackup } from "../../lib/vault/backup";
import { saveShare } from "../../lib/vault/shares";
import { boardMetaText, openBoard, parseBoardMeta } from "../../lib/vault/runtime";
import { moveVaultToRelay, offlineBoard } from "../../lib/vault/move";
import { loadKit, saveKit } from "../../lib/vault/kit";
import { depositValid } from "../../lib/vault/flow";
import { browserEntryCache } from "../../lib/vault/boardCache";
import type { BackupContent } from "../../lib/vault/backup";
import type { OotleVaultRelay } from "../../lib/vault/ootleBoard";
import { L1_NETWORK_BYTE, VAULT_BOARD_TEMPLATE, createBoard, readBoard } from "../../lib/vault/ootleChain";
import { indexerUrlFor, toOotleNetwork, type NetworkName } from "@chironbuilder/ootle-sdk";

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
    // Same vault id somewhere else (another board, or a board link for a relay vault): not this vault. Join refuses it.
    if (mine && !inviteMatches(mine, link)) return { k: "join", link };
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
    return <Unlock vault={vault} onBack={() => setView({ k: "list" })} openSid={view.sid} onMoved={refresh} />;
  }
  return <List vaults={vaults} setView={setView} refresh={refresh} />;
}

// ---------------------------------------------------------------------------------------------

function List({ vaults, setView, refresh }: { vaults: StoredVault[]; setView: (v: View) => void; refresh: () => void }) {
  const toast = useToast();
  const { wallet, l2 } = useStore();
  const [paste, setPaste] = useState("");
  async function restore(file: File) {
    if (!wallet) return toast({ tone: "error", title: "Unlock your wallet first" });
    try {
      if (file.size > 4 * 1024 * 1024) throw new Error("That file is too large to be a backup.");
      const b = await openBackup(wallet, await file.text());
      const stored: StoredVault = {
        vid: b.vid, label: b.label, network: b.network, m: b.m, n: b.n, slot: b.slot, me: b.me, createdAt: b.createdAt,
        ...(b.share ? { threshold: true, backedUp: true } : {}),
        ...(b.relayId ? { relayId: b.relayId, ...(b.movedFrom ? { movedFrom: b.movedFrom } : {}) } : b.backend === "ootle" && b.board ? { backend: "ootle" as const, board: b.board } : {}),
      };
      // A threshold member's share cannot be recomputed from the seed; the backup is where it comes back from.
      if (b.share) await saveShare(wallet, 0, b.vid, b.share);
      // The recovery kit, so the vault can move off its board later even if that board is gone by then.
      if (b.sealingKey && b.addresses && b.record && b.members && !(await loadKit(wallet, b.vid))) {
        await saveKit(wallet, b.vid, { sealingKey: b.sealingKey, addresses: b.addresses, audit: !!b.audit, threshold: !!b.share, setup: { record: b.record, members: b.members }, deposits: b.deposits.filter((d) => depositValid(wasm, b.record!, d)) });
      }
      saveVault(stored);
      const entry = await unlockVault(stored, wallet, l2.identity ? { account: l2.identity.account } : null);
      if (!entry.relay.hasKey && b.sealingKey) entry.relay.setKey(await importSecretKey(b.sealingKey));
      let restored = 0;
      if (entry.relay.hasKey) {
        for (const d of b.deposits) {
          // Only records this vault can spend go back (a backup made before records were checked may hold a forged one).
          if (!b.record || !depositValid(wasm, b.record, d)) continue;
          try { if (await entry.relay.put(`dep/${d.id}`, entry.token, d)) restored++; } catch { /* already there, or the server refused */ }
        }
      }
      refresh();
      setView({ k: "open", vid: b.vid });
      toast({ tone: "success", title: "Vault restored", message: restored ? `${restored} deposit record${restored === 1 ? "" : "s"} put back on the server.` : "Nothing needed putting back." });
    } catch (e) {
      toast({ tone: "error", title: "Could not restore", message: e instanceof Error ? e.message : String(e) });
    }
  }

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
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border px-3.5 py-2 text-sm font-medium text-[var(--tari-text)]" style={{ borderColor: "var(--tari-border)" }}>
          Restore from a backup
          <input type="file" accept="application/json,.json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void restore(f); }} />
        </label>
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
  const [step, setStep] = useState<string | null>(null);
  const [audit, setAudit] = useState(false);
  const [seedShares, setSeedShares] = useState(false);
  const [kind, setKind] = useState<"multisig" | "threshold">("multisig");
  // A threshold vault always has an audit key. Every deposit's and change's blinding factor then derives
  // from it, so members can rebuild the vault's records from the chain if the relay or board is lost.
  const withAudit = audit || kind === "threshold";
  const [carrier, setCarrier] = useState<"relay" | "ootle">("relay");
  const boardTemplate = VAULT_BOARD_TEMPLATE[NETWORK_FOR_VAULTS] ?? "";
  const l2 = useOotleIdentity(carrier === "ootle");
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
  const ok = !!wallet && name.trim() && me.trim() && !bad && (carrier === "relay" || (!!boardTemplate && !!l2.identity));

  async function create() {
    if (!wallet) return;
    setBusy(true);
    let savedVid: string | null = null;
    try {
      const addresses = [myAddress, ...list];
      const vaultKey = newSecretKey();
      const audit = withAudit;
      let vid: string;
      if (carrier === "ootle") {
        // The board is created by this wallet's Ootle account, which pays the fee. The vault id is the vault's own
        // (its keys are derived from it), so the vault can move to another board later without changing a key.
        if (!l2.identity) throw new Error("Open the Ootle (L2) side of your wallet first.");
        const indexer = indexerUrlFor(toOotleNetwork(NETWORK_FOR_VAULTS as NetworkName));
        const meta = boardMetaText({ m, n, network: NETWORK_FOR_VAULTS, addresses, audit, threshold: kind === "threshold", seedShares: kind === "threshold" && seedShares });
        vid = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
        const members = addresses.map((a) => spendKeyOf(wasm, a));
        if (members.some((k) => !k)) throw new Error("A member address is not valid.");
        setStep("Creating the vault's board on Ootle (about 20 seconds)…");
        const board = await createBoard(l2.identity.account, indexer, boardTemplate, { vaultId: vid, meta, network: L1_NETWORK_BYTE[NETWORK_FOR_VAULTS] ?? -1, members: members as string[] });
        const stored: StoredVault = { vid, label: name.trim(), network: NETWORK_FOR_VAULTS, m, n, slot: 0, me: me.trim(), createdAt: Date.now(), backend: "ootle", board, ...(kind === "threshold" ? { threshold: true } : {}) };
        saveVault(stored);
        savedVid = vid;
        setStep("Joining the board with your wallet key…");
        const entry = await unlockVault(stored, wallet, { account: l2.identity.account });
        entry.relay.setKey(await importSecretKey(vaultKey));
        entry.sealingKey = vaultKey;
        // Each copy is its own Ootle transaction. A failed one is retried; copies already written are skipped.
        for (let attempt = 1; ; attempt++) {
          try {
            await publishVaultKey(wasm, entry.relay, "", addresses, vaultKey, (d, of) => setStep(`Sending the vault key to member ${d + 1} of ${of}…`));
            break;
          } catch (e) {
            if (attempt >= 3) throw e;
            setStep("An Ootle write failed; trying again…");
          }
        }
        entry.keysPublished = true;
        setDone({ vid, link: linkUrl(window.location.origin, { t: "invite", vid, board }) });
        return;
      }
      vid = await createRelayVault(relayBase(), { m, n, network: NETWORK_FOR_VAULTS, addresses, ...(audit ? { audit: true } : {}), ...(kind === "threshold" ? { threshold: true } : {}) });
      const token = await claimMySlot(relayBase(), vid, 0, wallet);
      const relay = new VaultRelay(relayBase(), vid, await importSecretKey(vaultKey));
      await publishVaultKey(wasm, relay, token, addresses, vaultKey);
      const stored: StoredVault = { vid, label: name.trim(), network: NETWORK_FOR_VAULTS, m, n, slot: 0, me: me.trim(), createdAt: Date.now(), ...(kind === "threshold" ? { threshold: true } : {}) };
      saveVault(stored);
      await unlockVault(stored, wallet);
      setDone({ vid, link: linkUrl(window.location.origin, { t: "invite", vid }) });
    } catch (e) {
      const saved = savedVid !== null && loadVaults().some((v) => v.vid === savedVid);
      toast({
        tone: "error",
        title: "Could not create the vault",
        message: (e instanceof Error ? e.message : String(e)) + (saved ? " The vault is saved: open it from your vault list and setup carries on." : ""),
      });
    } finally {
      setBusy(false);
      setStep(null);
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
      <Field label="Vault type" hint={kind === "multisig"
        ? "Each member signs with their own key, derived from their wallet seed, so a lost browser is recovered from the seed alone. The chain shows an m-of-n script with the member keys."
        : "One shared key is created by all members together; nobody ever holds all of it. The chain shows an ordinary single key, with no member list or signer count. Each member's share is random, so it lives in this browser and in a backup file you must keep: the seed alone cannot bring it back."}>
        <Segmented value={kind} onChange={(v) => setKind(v as "multisig" | "threshold")} options={[{ value: "multisig", label: "Multisig" }, { value: "threshold", label: "Threshold (private)" }]} />
      </Field>
      <Field label="Where members' messages go" hint={carrier === "relay"
        ? "Through this site's relay server: fast and free, but the server can delay or drop messages (it can never move funds or read them)."
        : boardTemplate
          ? l2.identity
            ? "Through a contract on Tari Ootle: no server in the path, and only members can write to it. Each member needs a little Ootle TARI (about 0.01 per message; creating the board about 0.02), and the member addresses are public on Ootle. Slower: about 10 seconds per message."
            : l2.error
              ? `Through a contract on Tari Ootle. Your Ootle account could not be opened: ${l2.error}`
              : "Through a contract on Tari Ootle. Opening your Ootle account, which pays the fees…"
          : "Through a contract on Tari Ootle. Not available yet: the contract is not published on this network."}>
        <Segmented value={carrier} onChange={(v) => setCarrier(v as "relay" | "ootle")} options={[{ value: "relay", label: "Relay server" }, { value: "ootle", label: "Ootle contract" }]} />
      </Field>
      <Field label="How many people hold keys?">
        <Segmented
          wrap
          value={String(n)}
          onChange={(v) => { const next = Number(v); setN(next); if (m > next) setM(next); }}
          options={Array.from({ length: 11 }, (_, i) => i + 2).map((x) => ({ value: String(x), label: String(x) }))}
        />
      </Field>
      <Field label="Approvals needed to spend" hint={m === n ? `${m} of ${n}: all ${n} people must approve each payment together; fewer can do nothing.` : `${m} of ${n}: any ${m} of the ${n} people can approve a payment together; fewer than ${m} can do nothing.`}>
        <Segmented wrap value={String(m)} onChange={(v) => setM(Number(v))} options={mChoices.map((x) => ({ value: String(x), label: String(x) }))} />
      </Field>
      {m === n && (
        <Note tone="warn">
          Every one of the {n} people must approve every payment. If any one of them loses their wallet and its backup, or stops answering,
          the money in this vault can never be spent. Fewer approvals than people (for example {n === 2 ? "2 of 3" : `${n - 1} of ${n}`}) leaves room for that.
        </Note>
      )}
      <label className="flex items-start gap-2.5 text-sm text-[var(--tari-text)]">
        <input type="checkbox" className="mt-1" checked={withAudit} disabled={kind === "threshold"} onChange={(e) => setAudit(e.target.checked)} />
        <span>
          Make amounts auditable{kind === "threshold" ? " (always on for a threshold vault)" : ""}
          <span className="block text-xs text-zinc-500">
            Adds an audit key that all members share. Whoever holds it can read every amount that enters or leaves this vault, and nothing
            else: not who was paid, and it cannot spend. It cannot be added or removed later.
            {kind === "threshold" &&
              " A threshold vault always has one: it lets members find the vault's deposits on the chain again if the relay or board is lost. It stays among the members unless one of them shares it."}
          </span>
        </span>
      </label>
      {kind === "threshold" && carrier === "ootle" && (
        <label className="flex items-start gap-2.5 text-sm text-[var(--tari-text)]">
          <input type="checkbox" className="mt-1" checked={seedShares} onChange={(e) => setSeedShares(e.target.checked)} />
          <span>
            Let members rebuild their share from their recovery phrase
            <span className="block text-xs text-zinc-500">
              Each member's share can then be recomputed from their recovery phrase and this vault's Ootle board, without the backup file.
              The trade-off: a member's recovery phrase alone is then enough to get their share, as with a multisig vault. Off, the share
              also needs this browser or the backup file. Either way one member's share cannot spend. It cannot be changed later.
            </span>
          </span>
        </label>
      )}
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
      {busy && step && <p className="text-sm text-zinc-500" aria-live="polite">{step}</p>}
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
  const l2 = useOotleIdentity(!!link.board);
  const [me, setMe] = useState("");
  const [busy, setBusy] = useState(false);
  const [meta, setMeta] = useState<Awaited<ReturnType<typeof readVaultMeta>> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (link.board
      ? readBoard(indexerUrlFor(toOotleNetwork(NETWORK_FOR_VAULTS as NetworkName)), link.board, VAULT_BOARD_TEMPLATE[NETWORK_FOR_VAULTS] ?? "").then((b) => {
          if (b.vaultId !== link.vid) throw new Error("This invite's board belongs to another vault.");
          return parseBoardMeta(b.meta, NETWORK_FOR_VAULTS);
        })
      : link.relay
        ? readVaultMeta(relayBase(), link.relay).then(async (m) => {
            // A vault that moved to the relay: the relay's copy must be this vault, at the id its description gives.
            const id = await adoptedRelayId({ vault: link.vid, m: m.m, n: m.n, network: m.network, addresses: m.addresses, audit: !!m.audit, threshold: !!m.threshold });
            if (m.adoptedFrom !== link.vid || id !== link.relay) throw new Error("This invite's relay place belongs to another vault.");
            return m;
          })
        : readVaultMeta(relayBase(), link.vid).catch((e) => {
            throw /unknown vault/i.test(String(e?.message ?? e))
              ? new Error("The relay does not know this vault. If it runs on Ootle, this link is missing its board: ask for the invite link again (links copied from a vault's page before 23 December 2026 left it out).")
              : e;
          })
    ).then(
      (m) => alive && setMeta(m),
      (e) => alive && setProblem(e instanceof Error ? e.message : String(e)),
    );
    return () => { alive = false; };
  }, [link.vid, link.board, link.relay]);

  const slot = meta && wallet ? mySlot(wasm, wallet, meta) : -1;
  // A vault id this wallet already has, described differently: someone may have copied a real vault's id into
  // a vault of their own. Never joined (the stored vault would be overwritten, and the two would be confused).
  // Read once: a vault this wallet already had when the link was opened, not one a join attempt saves.
  const [clash] = useState(() => loadVaults().find((v) => v.vid === link.vid && !inviteMatches(v, link)));
  const [failed, setFailed] = useState<string | null>(null);
  const ok = !clash && !!meta && !!wallet && slot >= 0 && me.trim() && meta.network === NETWORK_FOR_VAULTS;

  async function join() {
    if (!meta || !wallet) return;
    setBusy(true);
    try {
      if (link.board && !l2.identity) throw new Error(l2.error ? `This vault runs on Ootle and your Ootle account could not be opened: ${l2.error}` : "Your Ootle account is still opening; try again in a moment.");
      if (!link.board) await claimMySlot(relayBase(), link.relay ?? link.vid, slot, wallet);
      const stored: StoredVault = {
        vid: link.vid, label: link.label ?? `Vault ${link.vid.slice(0, 6)}`, network: meta.network, m: meta.m, n: meta.n,
        slot, me: me.trim(), createdAt: Date.now(), ...(meta.threshold ? { threshold: true } : {}), ...(link.board ? { backend: "ootle" as const, board: link.board } : {}),
        ...(link.relay ? { relayId: link.relay } : {}),
      };
      // Saved only once the vault opens: a failed attempt must not leave a half-joined vault behind.
      await unlockVault(stored, wallet, l2.identity ? { account: l2.identity.account } : null);
      saveVault(stored);
      setFailed(null);
      onDone(link.vid);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      setFailed(
        link.board
          ? `${message} Joining a vault on Ootle writes to its board, which needs a little Ootle TARI in this wallet's Ootle account for the fee.`
          : message,
      );
      toast({ tone: "error", title: "Could not join", message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-4">
      <BackTitle onBack={onBack} title="Join a vault" />
      {problem && <Note tone="warn">{problem}</Note>}
      {failed && <Note tone="warn">Could not join: {failed}</Note>}
      {clash && (
        <Note tone="danger">
          You already have a vault with this id ("{clash.label}"), on {clash.backend === "ootle" ? "a different board" : "the relay"}. This link is
          not for that vault and may be a copy made to look like it. It cannot be joined. Open your vault from the list instead.
        </Note>
      )}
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

/** Opens the wallet's Ootle account (derived from the same seed) when a screen needs it, instead of sending the user off to do it. */
function useOotleIdentity(needed: boolean) {
  const { l2, refreshL2 } = useStore();
  useEffect(() => {
    if (needed && !l2.identity && !l2.loading && !l2.error) refreshL2();
  }, [needed, l2.identity, l2.loading, l2.error, refreshL2]);
  return l2;
}

function Unlock({ vault, onBack, openSid, onMoved }: { vault: StoredVault; onBack: () => void; openSid?: string; onMoved: () => void }) {
  const { wallet } = useStore();
  const onOotle = vault.backend === "ootle";
  const l2 = useOotleIdentity(onOotle);
  // Only a vault opened with this wallet: one opened before a lock or a network switch holds another wallet.
  const [opened, setEntry] = useState<Unlocked | null>(() => getUnlocked(vault.vid) ?? null);
  const entry = opened && opened.wallet === wallet ? opened : null;
  const [error, setError] = useState<string | null>(null);
  const [showMove, setShowMove] = useState(false);

  useEffect(() => {
    if (entry || !wallet) return;
    if (onOotle && !l2.identity) {
      // Wait for the Ootle account; say so only if it could not be opened.
      setError(l2.error ? `Could not open your Ootle account: ${l2.error}` : null);
      return;
    }
    setError(null);
    let alive = true;
    unlockVault(vault, wallet, l2.identity ? { account: l2.identity.account } : null).then(
      (u) => alive && setEntry(u),
      (e) => alive && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => { alive = false; };
  }, [entry, wallet, vault, onOotle, l2.identity, l2.error]);

  if (entry) return <VaultHome entry={entry} onBack={onBack} openSid={openSid} />;
  // A network failure reaching Ootle, not a problem with the vault or the account's funds.
  const unreachable = !!error && /^(failed to fetch|networkerror when attempting to fetch resource\.?|load failed)$|^the ootle indexer answered 5\d\d$/i.test(error);
  return (
    <div className="space-y-4">
      <BackTitle onBack={onBack} title={vault.label} />
      {error ? <Note tone="warn">{unreachable ? "Ootle cannot be reached right now (its indexer did not answer), so this vault's board cannot be read. Try again later, or move the vault to the relay below." : error}</Note> : <Note>{onOotle && !l2.identity ? "Opening your Ootle account…" : "Opening the vault with your wallet…"}</Note>}
      {onOotle && error && !unreachable && (
        <Note>
          Opening a vault on Ootle writes to its board the first time on each device, which needs a little Ootle TARI in this wallet's Ootle
          account for the fee.
        </Note>
      )}
      {onOotle && (error || l2.error) && !showMove && (
        <button type="button" className="text-xs text-zinc-500 underline" onClick={() => setShowMove(true)}>
          Ootle not working at all? Move this vault to the relay
        </button>
      )}
      {onOotle && (error || l2.error) && showMove && <MoveCard vault={vault} onMoved={() => { setError(null); onMoved(); }} />}
    </div>
  );
}

/**
 * When a vault's Ootle board cannot be used: move the vault's mailbox to the relay (move.ts). Every member does
 * this on their own and they all arrive at the same place; nothing about the vault's keys or funds changes.
 */
function MoveCard({ vault, onMoved }: { vault: StoredVault; onMoved: () => void }) {
  const { wallet, l2 } = useStore();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<string | null>(null);
  const [backup, setBackup] = useState<BackupContent | null>(null);

  async function pickBackup(file: File) {
    if (!wallet) return;
    try {
      if (file.size > 4 * 1024 * 1024) throw new Error("That file is too large to be a backup.");
      const b = await openBackup(wallet, await file.text());
      if (b.vid !== vault.vid || b.slot !== vault.slot) throw new Error("That backup is for another vault.");
      setBackup(b);
    } catch (e) {
      toast({ tone: "error", title: "Could not use that backup", message: e instanceof Error ? e.message : String(e) });
    }
  }

  async function move() {
    if (!wallet) return;
    setBusy(true);
    try {
      // The board itself if it can still be read; else this browser's copy of it.
      let board: OotleVaultRelay | null = null;
      if (l2.identity) {
        setStep("Trying the board…");
        board = await openBoard(vault, wallet, { account: l2.identity.account }).then((b) => b.relay, () => null);
      }
      if (!board) {
        const kit = await loadKit(wallet, vault.vid);
        const addresses = kit?.addresses ?? backup?.addresses;
        if (addresses) {
          const description = { m: vault.m, n: vault.n, network: vault.network, addresses, audit: kit ? kit.audit : !!backup?.audit, threshold: !!vault.threshold };
          board = await offlineBoard(wasm, vault, description, L1_NETWORK_BYTE[vault.network as NetworkName] ?? -1, browserEntryCache());
        }
      }
      const result = await moveVaultToRelay({ wasm, stored: vault, wallet, base: relayBase(), board, backup, onStep: setStep });
      saveVault(result.vault);
      toast({ tone: "success", title: "Vault moved to the relay", message: `${result.deposits} deposit record${result.deposits === 1 ? "" : "s"} put on the relay. The other members move it from their own browsers.` });
      onMoved();
    } catch (e) {
      toast({ tone: "error", title: "Could not move the vault", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
      setStep(null);
    }
  }

  return (
    <Card className="space-y-3 p-4">
      <p className="text-sm font-semibold text-[var(--tari-text)]">Ootle not working? Move this vault to the relay</p>
      <p className="text-xs text-zinc-500">
        The vault's funds are on the main chain, not on Ootle; the board only carries the members' messages. Moving changes only that: the
        vault, its keys and its funds stay the same. Each member moves it from their own wallet and you all arrive at the same place, so there is
        no new link. What you bring: the vault key, its setup and its deposit records, from this browser, or from your backup file.
      </p>
      <label className="block text-xs text-zinc-500">
        Backup file (needed if this browser never opened the vault after this update, or lost its data)
        <input type="file" accept="application/json,.json" className="mt-1 block text-xs" onChange={(e) => e.target.files?.[0] && pickBackup(e.target.files[0])} />
      </label>
      {backup && <Note>Using the backup file from {new Date(backup.createdAt).toLocaleDateString()}.</Note>}
      {step && <Note>{step}</Note>}
      <Button onClick={move} disabled={busy || !wallet}>{busy ? "Moving…" : "Move to the relay"}</Button>
    </Card>
  );
}

export { Copy };
