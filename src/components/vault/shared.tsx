import { useEffect, useRef, type ReactNode } from "react";
import { Check, Loader2 } from "lucide-react";
import { CopyButton, cn } from "../ui";


/** Runs `fn` now and then every `ms` while `active`; ignores overlapping runs and errors. */
export function usePoll(fn: () => Promise<void>, ms: number, active: boolean, deps: unknown[] = []) {
  const busy = useRef(false);
  const latest = useRef(fn);
  latest.current = fn;
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const tick = async () => {
      if (busy.current || stopped) return;
      busy.current = true;
      try {
        await latest.current();
      } catch {
        /* surfaced by the caller's own state; polling just retries */
      } finally {
        busy.current = false;
      }
    };
    void tick();
    const id = setInterval(tick, ms);
    return () => {
      stopped = true;
      clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, ms, ...deps]);
}

export function Step({ done, active, children }: { done?: boolean; active?: boolean; children: ReactNode }) {
  return (
    <li className="flex items-start gap-2.5 text-sm">
      <span
        className={cn(
          "mt-0.5 grid size-5 shrink-0 place-items-center rounded-full border text-[10px]",
          done ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-500" : "border-[var(--tari-border)] text-zinc-500",
        )}
      >
        {done ? <Check size={12} /> : active ? <Loader2 size={11} className="animate-spin" /> : null}
      </span>
      <span className={cn(done ? "text-[var(--tari-text)]" : active ? "text-[var(--tari-text)]" : "text-zinc-500")}>{children}</span>
    </li>
  );
}

export function Note({ tone = "info", children }: { tone?: "info" | "warn" | "danger"; children: ReactNode }) {
  const styles = {
    info: "border-[var(--tari-border)] text-zinc-500",
    warn: "border-amber-500/30 bg-amber-500/10 text-[var(--st-amber)]",
    danger: "border-red-500/30 bg-red-500/10 text-[var(--st-red)]",
  } as const;
  return <div className={cn("rounded-xl border px-3.5 py-3 text-xs leading-relaxed", styles[tone])}>{children}</div>;
}

/** A link or code to hand on: shown whole on focus, with a copy button. */
export function LinkBox({ value }: { value: string }) {
  return (
    <div className="flex items-center gap-2 rounded-xl border p-2.5" style={{ borderColor: "var(--tari-border)" }}>
      <input readOnly value={value} className="min-w-0 flex-1 truncate bg-transparent font-mono text-[11px] text-zinc-500 outline-none" onFocus={(e) => e.currentTarget.select()} />
      <CopyButton text={value} />
    </div>
  );
}

export const NETWORK_FOR_VAULTS = "esmeralda";
export const VAULT_NETWORKS = [NETWORK_FOR_VAULTS];
