import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { invoke } from "@tauri-apps/api/core";
import { setVisibleInterval } from "../hooks/visibleInterval";

/** The bits of the media info the lyrics and progress need. */
export interface TrackInfo {
  title?: string;
  artist?: string;
  album?: string;
  position_ms?: number;
  duration_ms?: number;
  position_updated_at?: number;
  seek_enabled?: boolean;
}

/* ---- Track position -------------------------------------------------------------------- */

/** Live position in ms: the last position Windows reported, moved on by the time since then.
 *  Ticks only while mounted and playing (4 times a second), so a closed notch costs nothing. */
export function useTrackPosition(info: TrackInfo, isPlaying: boolean) {
  const pos = info.position_ms ?? 0;
  const dur = info.duration_ms ?? 0;
  const at = info.position_updated_at || Date.now();
  const base = useRef({ pos, at });
  const seeking = useRef(false);
  useEffect(() => {
    if (!seeking.current) base.current = { pos, at };
  }, [pos, at]);
  const now = () => Math.min(base.current.pos + (isPlaying ? Date.now() - base.current.at : 0), dur || Infinity);
  const [position, setPosition] = useState(now);
  useEffect(() => {
    const tick = () => { if (!seeking.current) setPosition(now()); };
    tick();
    if (!isPlaying) return;
    const id = setVisibleInterval(tick, 250);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying, dur, pos, at]);

  const seekStart = useCallback(() => { seeking.current = true; }, []);
  const seekMove = useCallback((ms: number) => setPosition(ms), []);
  const seekEnd = useCallback((ms: number) => {
    seeking.current = false;
    base.current = { pos: ms, at: Date.now() };
    invoke("media_seek", { positionMs: ms }).catch(() => {});
  }, []);
  return { position, duration: dur, seekStart, seekMove, seekEnd };
}

const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Elapsed · bar · remaining, with seeking when the player allows it. */
export function ProgressRow({ info, isPlaying }: { info: TrackInfo; isPlaying: boolean }) {
  const { position, duration, seekStart, seekMove, seekEnd } = useTrackPosition(info, isPlaying);
  if (duration <= 0) return null;
  return (
    <div className="cmp-row cmp-row-progress music-progress-row" onPointerDown={(e) => e.stopPropagation()}>
      <span className="cmp-time">{clock(position)}</span>
      <div className="cmp-track-bar">
        <div className="cmp-track-fill" style={{ width: `${(position / duration) * 100}%` }} />
        {info.seek_enabled && (
          <input
            type="range"
            className="cmp-seek"
            min={0}
            max={duration}
            step={100}
            value={position}
            onMouseDown={seekStart}
            onChange={(e) => seekMove(Number(e.target.value))}
            onMouseUp={(e) => seekEnd(Number((e.target as HTMLInputElement).value))}
            onClick={(e) => e.stopPropagation()}
          />
        )}
      </div>
      <span className="cmp-time">-{clock(duration - position)}</span>
    </div>
  );
}

/* ---- Lyrics (LRCLIB: free, open, time-synced; only the song's title/artist/length are sent) ---- */

export interface LyricLine { t: number; text: string }
type LyricsResult =
  | { state: "loading" }
  | { state: "none" }
  | { state: "instrumental" }
  | { state: "ok"; synced: boolean; lines: LyricLine[] };

const API = "https://lrclib.net/api";
const CACHE_KEY = "gizmo-lyrics-cache";
const CACHE_MAX = 40;
const memory = new Map<string, LyricsResult>();

/** YouTube-style titles: "Artist - Song (Official Video) ft. X" with channel names like "ArtistVEVO". */
function cleanTrack(title = "", artist = "") {
  // Bracketed extras ("(Official Video)", "[4K]", "(From the movie ...)") only get in the way of a search.
  let song = title.replace(/\s*[([][^)\]]*[)\]]/g, "").replace(/\s+(ft\.?|feat\.?|featuring)\s.*$/i, "").trim();
  let who = artist.replace(/vevo$/i, "").replace(/\s*-\s*topic$/i, "").trim();
  const dash = song.match(/^(.+?)\s+[-–—]\s+(.+)$/);
  if (dash && (!who || /vevo$/i.test(artist) || dash[1].toLowerCase().includes(who.toLowerCase().split(/[ ,]/)[0]))) {
    who = dash[1].split(/,|&| x /i)[0].trim();
    song = dash[2].trim();
  }
  return { song, who };
}

function parseLrc(lrc: string): LyricLine[] {
  const out: LyricLine[] = [];
  for (const row of lrc.split(/\r?\n/)) {
    const stamps = [...row.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    const text = row.replace(/\[[^\]]*\]/g, "").trim();
    for (const m of stamps) out.push({ t: (Number(m[1]) * 60 + Number(m[2])) * 1000, text });
  }
  return out.sort((a, b) => a.t - b.t);
}

type LrcHit = { syncedLyrics?: string | null; plainLyrics?: string | null; instrumental?: boolean; duration?: number };

function toResult(hit: LrcHit | null): LyricsResult {
  if (!hit) return { state: "none" };
  if (hit.instrumental) return { state: "instrumental" };
  if (hit.syncedLyrics) return { state: "ok", synced: true, lines: parseLrc(hit.syncedLyrics) };
  if (hit.plainLyrics) return { state: "ok", synced: false, lines: hit.plainLyrics.split(/\r?\n/).map((text) => ({ t: 0, text: text.trim() })) };
  return { state: "none" };
}

export async function lookup(title: string, artist: string, durationS: number): Promise<LyricsResult> {
  const { song, who } = cleanTrack(title, artist);
  if (!song) return { state: "none" };
  const get = async (path: string) => {
    const r = await fetch(`${API}${path}`);
    return r.ok ? r.json() : null;
  };
  const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
  // 1. Exact match (title + artist + length within 2 s)
  if (who && durationS) {
    const hit = await get(`/get?${q({ track_name: song, artist_name: who, duration: String(durationS) })}`).catch(() => null);
    if (hit && (hit.syncedLyrics || hit.plainLyrics || hit.instrumental)) return toResult(hit);
  }
  // 2. Search, preferring synced lyrics with the closest length
  let list: LrcHit[] = (who ? await get(`/search?${q({ track_name: song, artist_name: who })}`).catch(() => null) : null) ?? [];
  if (!list.length) list = (await get(`/search?${q({ q: `${who} ${song}`.trim() })}`).catch(() => null)) ?? [];
  const score = (h: LrcHit) => (h.syncedLyrics ? 0 : 1000) + (durationS && h.duration ? Math.abs(h.duration - durationS) : 50);
  const best = list.filter((h) => h.syncedLyrics || h.plainLyrics || h.instrumental).sort((a, b) => score(a) - score(b))[0];
  return toResult(best && (!durationS || !best.duration || Math.abs(best.duration - durationS) < 15) ? best : null);
}

function readCache(): Record<string, LyricsResult> {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) || "{}"); } catch { return {}; }
}

/** Lyrics for the current track: looked up once per song, kept in memory and in a small saved cache. */
export function useLyrics(info: TrackInfo, enabled: boolean): LyricsResult {
  const durationS = Math.round((info.duration_ms ?? 0) / 1000);
  const key = `${info.title ?? ""}|${info.artist ?? ""}|${durationS}`;
  const [result, setResult] = useState<LyricsResult>(() => memory.get(key) ?? readCache()[key] ?? { state: "loading" });
  useEffect(() => {
    if (!enabled || !info.title) return;
    const known = memory.get(key) ?? readCache()[key];
    if (known) { memory.set(key, known); setResult(known); return; }
    let live = true;
    setResult({ state: "loading" });
    lookup(info.title, info.artist ?? "", durationS).then((r) => {
      memory.set(key, r);
      const cache = readCache();
      cache[key] = r;
      const keys = Object.keys(cache);
      for (const k of keys.slice(0, Math.max(0, keys.length - CACHE_MAX))) delete cache[k];
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch { /* full: skip saving */ }
      if (live) setResult(r);
    }).catch(() => live && setResult({ state: "none" }));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, enabled]);
  return result;
}

/** Which line is playing. Plain (unsynced) lyrics are spread evenly over the song as a best guess. */
function activeLine(r: LyricsResult, position: number, duration: number) {
  if (r.state !== "ok" || !r.lines.length) return -1;
  if (!r.synced) return duration > 0 ? Math.min(r.lines.length - 1, Math.floor((position / duration) * r.lines.length)) : 0;
  let i = -1;
  for (let k = 0; k < r.lines.length && r.lines[k].t <= position + 250; k++) i = k;
  return i;
}

/** Scrolling lyrics: the playing line sits about a third of the way down, bright; the rest dim and fade
 *  at the edges. Long lines wrap. Moving to the next line is one `transform` transition (GPU). */
export function LyricsPanel({ info, isPlaying }: { info: TrackInfo; isPlaying: boolean }) {
  const lyrics = useLyrics(info, true);
  const { position, duration } = useTrackPosition(info, isPlaying);
  const active = activeLine(lyrics, position, duration);
  const lines = lyrics.state === "ok" ? lyrics.lines : [];
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const [offset, setOffset] = useState(0);
  useLayoutEffect(() => {
    const el = rows.current[Math.max(0, active)];
    setOffset(el ? el.offsetTop + el.offsetHeight / 2 : 0);
  }, [active, lines]);
  if (lyrics.state !== "ok") {
    const msg = lyrics.state === "loading" ? "Finding lyrics…" : lyrics.state === "instrumental" ? "Instrumental ♪" : "No lyrics found for this song";
    return <div className="lyrics-panel lyrics-empty"><span>{msg}</span></div>;
  }
  return (
    <div className="lyrics-panel">
      <div className="lyrics-scroll" style={{ transform: `translateY(${-offset}px)` }}>
        {lines.map((l, i) => (
          <div
            key={i}
            ref={(el) => { rows.current[i] = el; }}
            className={`lyrics-line${i === active ? " active" : i < active ? " past" : ""}${l.text ? "" : " gap"}`}
          >
            {l.text || "♪"}
          </div>
        ))}
      </div>
      {!lyrics.synced && <span className="lyrics-badge">not synced</span>}
    </div>
  );
}

/** One line at a time for the pinned view: the next line slides up into place. */
export function LyricTicker({ info, isPlaying }: { info: TrackInfo; isPlaying: boolean }) {
  const lyrics = useLyrics(info, true);
  const { position, duration } = useTrackPosition(info, isPlaying);
  const active = activeLine(lyrics, position, duration);
  const text = useMemo(() => {
    if (lyrics.state === "loading") return "…";
    if (lyrics.state === "instrumental") return "Instrumental ♪";
    if (lyrics.state !== "ok") return info.title ?? "";
    return active < 0 ? "♪" : lyrics.lines[active].text || "♪";
  }, [lyrics, active, info.title]);
  return (
    <div className="lyric-ticker">
      <AnimatePresence initial={false} mode="popLayout">
        <motion.span
          key={`${active}-${text}`}
          initial={{ y: 14, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          exit={{ y: -14, opacity: 0 }}
          transition={{ type: "spring", stiffness: 380, damping: 32 }}
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </div>
  );
}
