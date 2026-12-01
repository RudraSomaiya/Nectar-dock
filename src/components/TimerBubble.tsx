import { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Bell, Pause, Play, Timer, Watch, X } from "lucide-react";
import { setVisibleInterval } from "../hooks/visibleInterval";

/** A countdown, a reminder (a countdown with a name) or the stopwatch. */
export interface TimerBubbleProps {
  kind: "timer" | "stopwatch";
  seconds: number;          // timer: seconds left; stopwatch: ignored
  total: number;            // timer: full length in seconds
  running: boolean;
  finished: boolean;
  label?: string;
  stopwatch?: { base: number; startedAt: number | null };
  hidden: boolean;          // the notch is hidden (smart / peek): the bubble goes with it
  onToggle: () => void;
  onReset: () => void;
}

const SIZE = 30;
const R = 11.5;
const CIRC = 2 * Math.PI * R;
const BOUNCY = { type: "spring", stiffness: 520, damping: 24 } as const;
const ROLL = { type: "spring", stiffness: 460, damping: 26 } as const;

const clock = (s: number) => {
  s = Math.max(0, Math.round(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
};

/** Digits that roll into place one by one, like an odometer: only the digits that change move. */
export function RollingDigits({ text, up = false }: { text: string; up?: boolean }) {
  const chars = text.split("");
  return (
    <span className="rolling-digits" aria-label={text}>
      {chars.map((c, i) => (
        <span key={chars.length - i} className={`rolling-slot${/\d/.test(c) ? "" : c === ":" ? " sep" : " txt"}`}>
          <AnimatePresence initial={false} mode="popLayout">
            <motion.span
              key={c}
              initial={{ y: up ? "100%" : "-100%", opacity: 0 }}
              animate={{ y: "0%", opacity: 1 }}
              exit={{ y: up ? "-100%" : "100%", opacity: 0 }}
              transition={ROLL}
            >
              {c}
            </motion.span>
          </AnimatePresence>
        </span>
      ))}
    </span>
  );
}

function useElapsed(sw?: { base: number; startedAt: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!sw || sw.startedAt === null) return;
    const id = setVisibleInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [sw?.startedAt]);
  if (!sw) return 0;
  return (sw.base + (sw.startedAt === null ? 0 : Math.max(0, now - sw.startedAt))) / 1000;
}

/** A small black bubble beside the notch with a ring for the time left. Hover it for the numbers. */
export function TimerBubble(p: TimerBubbleProps) {
  const [open, setOpen] = useState(false);
  const elapsed = useElapsed(p.kind === "stopwatch" ? p.stopwatch : undefined);
  const isWatch = p.kind === "stopwatch";
  // Timer: the ring empties as time runs out. Stopwatch: it goes round once a minute.
  const ratio = isWatch ? (elapsed % 60) / 60 : p.finished ? 1 : p.total > 0 ? p.seconds / p.total : 0;
  const text = isWatch ? clock(elapsed) : p.finished ? "0:00" : clock(p.seconds);
  const state = p.finished ? "finished" : p.running ? "running" : "paused";
  const Icon = isWatch ? Watch : p.label ? Bell : Timer;

  return (
    <motion.div
      className={`timer-bubble ${state}${open ? " open" : ""}`}
      layout
      initial={{ scale: 0, opacity: 0, x: -24 }}
      animate={{ scale: 1, opacity: 1, x: 0, y: p.hidden ? -60 : 0 }}
      exit={{ scale: 0, opacity: 0, x: -24, transition: { duration: 0.18 } }}
      transition={{ ...BOUNCY, layout: BOUNCY }}
      style={{ borderRadius: SIZE / 2 }}
      onHoverStart={() => setOpen(true)}
      onHoverEnd={() => setOpen(false)}
      onClick={(e) => { e.stopPropagation(); if (p.finished) p.onReset(); }}
      title={p.label}
    >
      <motion.div layout="position" className="timer-ring">
        <svg className="timer-ring-svg" width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden>
          <circle className="timer-ring-track" cx={SIZE / 2} cy={SIZE / 2} r={R} />
          <circle
            className="timer-ring-fill"
            cx={SIZE / 2}
            cy={SIZE / 2}
            r={R}
            strokeDasharray={CIRC}
            strokeDashoffset={CIRC * (1 - ratio)}
            style={isWatch && ratio < 0.02 ? { transition: "none" } : undefined}
          />
        </svg>
        <Icon className="timer-ring-icon" size={12} strokeWidth={2.4} />
      </motion.div>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="detail"
            className="timer-detail"
            initial={{ opacity: 0, x: -6 }}
            animate={{ opacity: 1, x: 0, transition: { delay: 0.05 } }}
            exit={{ opacity: 0, x: -6, transition: { duration: 0.08 } }}
          >
            {p.label && <span className="timer-label">{p.label}</span>}
            <RollingDigits text={p.finished ? "Done" : text} up={isWatch} />
            {!p.finished && (
              <button className="timer-btn" onClick={(e) => { e.stopPropagation(); p.onToggle(); }} aria-label={p.running ? "Pause" : "Resume"}>
                {p.running ? <Pause size={11} /> : <Play size={11} />}
              </button>
            )}
            <button className="timer-btn" onClick={(e) => { e.stopPropagation(); p.onReset(); }} aria-label="Cancel">
              <X size={11} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
