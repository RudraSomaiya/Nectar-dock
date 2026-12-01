import { useEffect, useRef, type CSSProperties } from "react";
import { motion } from "framer-motion";

export type VoicePhase = "listening" | "transcribing" | "thinking" | "result" | "error" | "notice";

export interface VoiceState {
  state: VoicePhase;
  mode: "command" | "dictate";
  text: string;
  label?: string;
  icon?: string;
}

export type VoiceEvent =
  | { kind: "claude-usage"; state?: undefined; action?: undefined; [k: string]: unknown }
  | { kind: "level"; values: number[]; state?: undefined; action?: undefined }
  | { kind: "progress"; items: unknown[]; state?: undefined; action?: undefined }
  | { kind: "timer"; action: "start" | "reset" | "pause" | "resume"; seconds?: number; label?: string; state?: undefined }
  | { kind: "stopwatch"; action: "start" | "stop" | "reset"; state?: undefined }
  | { kind?: "state"; state?: VoicePhase | "idle"; mode?: "command" | "dictate"; text?: string; label?: string; icon?: string; hold_ms?: number; action?: undefined };

const LABELS: Record<VoicePhase, string> = {
  listening: "Listening",
  transcribing: "Transcribing",
  thinking: "Working on it",
  result: "Done",
  error: "Couldn't do that",
  notice: "Notification",
};

const LIVE_WIDTH = 440;
const LIVE_LINES = 2;
const CHAR_W = 7.2;
const isLive = (v: VoiceState) => v.state === "listening" || v.state === "transcribing";

/** While you talk: only the newest words that fit in two lines, so the text keeps up with you. */
function liveTail(text: string) {
  const perLine = Math.floor((LIVE_WIDTH - 86) / CHAR_W);
  const max = perLine * LIVE_LINES - 3;
  if (text.length <= max) return text;
  const cut = text.slice(text.length - max);
  return "…" + cut.slice(cut.indexOf(" ") + 1);
}

const MAX_WIDTH = 460;
const MIN_WIDTH = 240;
// Around the text: side padding (16 + 18), the indicator (26) and the gap (12); top + bottom padding.
const CHROME_X = 34 + 26 + 12;
const CHROME_Y = 26;

function labelText(v: VoiceState) {
  const mode = v.state === "notice" ? "" : v.mode === "dictate" ? "Dictate" : "Command";
  const label = v.label || LABELS[v.state];
  return mode ? `${label} · ${mode}` : label;
}

function textClass(v: VoiceState, text: string) {
  return `voice-text ${text ? "" : "placeholder"} ${isLive(v) ? "live" : ""} ${v.state === "notice" ? "notice" : ""} ${v.state === "result" && v.mode === "dictate" ? "dictated" : ""}`;
}

let measurer: HTMLDivElement | null = null;
let lastKey = "";
let lastSize = { width: MIN_WIDTH, height: 60 };

/** The real size of the label + text, measured once per message with the notch's own font and styles
 *  (a hidden copy, so it is exact for any text, line break or font). */
function measure(v: VoiceState, text: string, maxWidth: number) {
  const key = `${v.state}|${v.mode}|${v.label}|${text}|${maxWidth}`;
  if (key === lastKey) return lastSize;
  if (!measurer?.isConnected) {
    measurer = document.createElement("div");
    measurer.className = "voice-body voice-measure";
    measurer.innerHTML = '<div class="voice-label"></div><div></div>';
    const shell = document.querySelector(".nectar");
    if (shell) measurer.style.fontFamily = getComputedStyle(shell).fontFamily;
    document.body.appendChild(measurer);
  }
  measurer.style.maxWidth = `${maxWidth}px`;
  const [label, body] = Array.from(measurer.children) as HTMLDivElement[];
  label.textContent = labelText(v);
  body.className = textClass(v, text);
  body.textContent = text || (v.state === "listening" ? "Speak now…" : "");
  lastKey = key;
  // Exact (fractional) size, plus 2 px so a line that just fits isn't wrapped by rounding.
  const r = measurer.getBoundingClientRect();
  lastSize = { width: Math.ceil(r.width) + 2, height: Math.ceil(r.height) };
  return lastSize;
}

/** Width and height the notch takes while voice is showing: just enough for what it shows. */
export function voiceSize(v: VoiceState) {
  if (isLive(v)) {
    // A steady width while talking, so the notch doesn't jump with every word.
    const m = measure(v, liveTail(v.text), LIVE_WIDTH - CHROME_X);
    return { width: LIVE_WIDTH, height: m.height + CHROME_Y };
  }
  const m = measure(v, v.text || "", MAX_WIDTH - CHROME_X);
  return { width: Math.max(MIN_WIDTH, m.width + CHROME_X), height: m.height + CHROME_Y };
}

const BAR_COLUMNS = 7;

/** Dot-matrix loading bars: columns of dots rise and fall in a wave, blue to purple.
 *  Each column only slides (in whole-dot steps), so it runs on the GPU compositor with no JavaScript. */
function LoadingBars() {
  return (
    <div className="voice-loader" aria-hidden>
      {Array.from({ length: BAR_COLUMNS }, (_, i) => (
        <span key={i} style={{ "--hue": 222 + i * 9, animationDelay: `${-i * 0.13}s` } as CSSProperties}>
          <i style={{ animationDelay: `${-i * 0.13}s` }} />
        </span>
      ))}
    </div>
  );
}

// Points spread evenly over a sphere (Fibonacci lattice), worked out once.
const SPHERE_DOTS = 72;
const SPHERE = Array.from({ length: SPHERE_DOTS }, (_, i) => {
  const y = 1 - (2 * (i + 0.5)) / SPHERE_DOTS;
  const r = Math.sqrt(1 - y * y);
  const a = i * Math.PI * (3 - Math.sqrt(5));
  return [Math.cos(a) * r, y, Math.sin(a) * r, i] as const;
});
const SPHERE_PX = 28;

/** White dot sphere that turns and swells with your voice (the real mic level), while you hold the key.
 *  A small canvas at 30 frames a second; it exists only while listening. */
function ListeningSphere({ levels }: { levels: number[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const level = useRef(0);
  const latest = levels.length ? Math.max(...levels.slice(-2)) : 0;
  level.current = latest;

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const dpr = window.devicePixelRatio || 1;
    el.width = el.height = Math.round(SPHERE_PX * dpr);
    ctx.scale(dpr, dpr);
    ctx.fillStyle = "#fff";
    let raf = 0, last = 0, angle = 0, smooth = 0;
    const draw = (t: number) => {
      raf = requestAnimationFrame(draw);
      if (t - last < 33) return;  // ~30 fps is plenty for 28 px
      const dt = Math.min(0.1, (t - last) / 1000);
      last = t;
      const target = Math.min(1, Math.max(0, (level.current - 0.2) / 0.6));  // room noise ~0.2, speech up to ~0.8
      smooth += (target - smooth) * (target > smooth ? 0.5 : 0.15);  // quick to swell, slow to settle
      angle += dt * (0.7 + smooth * 2.2);
      const cos = Math.cos(angle), sin = Math.sin(angle), tilt = 0.35;
      const c = SPHERE_PX / 2, R = c * (0.62 + smooth * 0.3);
      ctx.clearRect(0, 0, SPHERE_PX, SPHERE_PX);
      for (const [x, y, z, i] of SPHERE) {
        const x1 = x * cos + z * sin, z1 = z * cos - x * sin;           // turn round the vertical axis
        const y2 = y * Math.cos(tilt) - z1 * Math.sin(tilt);           // tip it towards you a little
        const z2 = y * Math.sin(tilt) + z1 * Math.cos(tilt);
        const wobble = 1 + smooth * 0.12 * Math.sin(t / 90 + i * 1.7);  // voice makes the dots ripple
        const depth = (z2 + 1) / 2;                                    // 0 = back, 1 = front
        ctx.globalAlpha = 0.18 + depth * 0.82;
        ctx.beginPath();
        ctx.arc(c + x1 * R * wobble, c + y2 * R * wobble, 0.35 + depth * 0.85, 0, Math.PI * 2);
        ctx.fill();
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);

  return <canvas ref={canvas} className="voice-sphere" aria-hidden />;
}

/** While listening: a dot sphere that follows the real mic level, so a dead or wrong mic is obvious. */
function Indicator({ phase, levels, icon }: { phase: VoicePhase; levels: number[]; icon?: string }) {
  if (phase === "listening") {
    return <ListeningSphere levels={levels} />;
  }
  if (phase === "notice" && icon) {
    return <img className="voice-app-icon" src={icon} alt="" draggable={false} />;
  }
  if (phase === "transcribing" || phase === "thinking") {
    return <LoadingBars />;
  }
  return <div className={`voice-badge ${phase}`} aria-hidden>{phase === "result" ? "✓" : phase === "notice" ? "🔔" : "!"}</div>;
}

export function VoicePanel({ voice, levels = [] }: { voice: VoiceState; levels?: number[] }) {
  const placeholder = voice.state === "listening" ? "Speak now…" : "";
  const text = isLive(voice) ? liveTail(voice.text) : voice.text;
  return (
    <motion.div
      key="voice-content"
      className={`voice-panel ${voice.state}`}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.1 } }}
      transition={{ duration: 0.16 }}
    >
      <Indicator phase={voice.state} levels={levels} icon={voice.icon} />
      <div className="voice-body">
        <div className="voice-label">{labelText(voice)}</div>
        <div className={textClass(voice, text)}>{text || placeholder}</div>
      </div>
    </motion.div>
  );
}
