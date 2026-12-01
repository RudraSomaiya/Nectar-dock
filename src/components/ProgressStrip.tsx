import { AnimatePresence, motion } from "framer-motion";
import { Check, Copy, Download, Package } from "lucide-react";
import { RollingDigits } from "./TimerBubble";

/** One running download / copy / install, from voice/progress.py. ratio null = no percent known. */
export interface ProgressItem {
  id: string;
  kind: "download" | "copy" | "install";
  label: string;
  ratio: number | null;
  detail?: string;
}

const BOUNCY = { type: "spring", stiffness: 520, damping: 22 } as const;
const ICONS = { download: Download, copy: Copy, install: Package };

/** The thin bar along the bottom of the notch. Without a percent it shimmers instead. */
export function ProgressStrip({ item, done }: { item?: ProgressItem; done: boolean }) {
  const ratio = done ? 1 : item?.ratio ?? null;
  return (
    <motion.div
      className={`progress-strip${done ? " done" : ""}${ratio === null ? " busy" : ""}`}
      title={item ? `${item.label}${item.detail ? ` · ${item.detail}` : ""}` : undefined}
      initial={{ opacity: 0, scaleX: 0.4 }}
      animate={{ opacity: 1, scaleX: 1 }}
      exit={{ opacity: 0, scaleX: 0.4, transition: { duration: 0.25 } }}
      transition={BOUNCY}
    >
      {ratio !== null && (
        <motion.div className="progress-strip-fill" animate={{ scaleX: ratio }} transition={{ type: "spring", stiffness: 120, damping: 20 }} />
      )}
    </motion.div>
  );
}

/** Left of the clock: what's running. A tick pops in when it finishes. */
export function ProgressIcon({ item, done }: { item?: ProgressItem; done: boolean }) {
  const Icon = done ? Check : ICONS[item?.kind ?? "download"];
  return (
    <AnimatePresence mode="popLayout" initial={false}>
      <motion.span
        key={done ? "done" : item?.kind}
        className={`progress-icon${done ? " done" : ""}`}
        initial={{ scale: 0, rotate: -30 }}
        animate={{ scale: 1, rotate: 0 }}
        exit={{ scale: 0, rotate: 30 }}
        transition={BOUNCY}
      >
        <Icon size={13} strokeWidth={2.6} />
      </motion.span>
    </AnimatePresence>
  );
}

/** Right of the clock: the percent (rolling digits), or the size so far for a download. */
export function ProgressValue({ items, done }: { items: ProgressItem[]; done: boolean }) {
  const item = items[0];
  const text = done ? "Done" : item?.ratio != null ? `${Math.round(item.ratio * 100)}%` : (item?.detail ?? "").split(" · ")[0];
  return (
    <span className="progress-value" title={item?.label}>
      <RollingDigits text={text} up />
      {items.length > 1 && !done && <em className="progress-more">+{items.length - 1}</em>}
    </span>
  );
}
