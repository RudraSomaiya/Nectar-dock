// macOS-style dock magnification: icons near the pointer grow and push their neighbours apart.
// One animation loop that runs only while the pointer is on the dock (or icons are settling back),
// then stops. Icons grow with the CSS `scale` property and their slot with `width`, so this never
// fights framer-motion, which owns `transform`.

const MAX = 1.6;     // size of the icon right under the pointer
const RANGE = 140;   // how far (in dock pixels) the swell reaches on each side
const SPEED = 16;    // how fast sizes follow the pointer (higher = snappier)

interface Item { el: HTMLElement; icon: HTMLElement | null; base: number; height: number; m: number }

export function attachMagnify(dock: HTMLElement, zoom: () => number) {
  let pointer: number | null = null;
  let items: Item[] = [];
  let raf = 0;
  let last = 0;

  const collect = () => {
    const found = Array.from(dock.querySelectorAll<HTMLElement>(".dock-icon-wrapper"));
    const known = new Map(items.map((i) => [i.el, i]));
    items = found.map((el) => known.get(el) ?? (() => {
      const icon = el.querySelector<HTMLElement>(".dock-icon");
      return { el, icon, base: el.offsetWidth, height: icon?.offsetHeight ?? el.offsetHeight, m: 1 };
    })());
  };

  const reset = (i: Item) => {
    i.el.style.width = "";
    i.el.style.removeProperty("--lift");
    if (i.icon) i.icon.style.scale = "";
  };

  const frame = (t: number) => {
    const dt = last ? Math.min(0.05, (t - last) / 1000) : 1 / 60;
    last = t;
    const k = 1 - Math.exp(-SPEED * dt);
    const z = zoom() || 1;
    // Read every position first, then write, so the browser lays out once per frame.
    const centres = items.map((i) => { const r = i.el.getBoundingClientRect(); return r.left + r.width / 2; });
    let moving = false;
    items.forEach((i, n) => {
      let target = 1;
      if (pointer !== null && i.el.isConnected) {
        const d = Math.abs(pointer - centres[n]) / z;
        if (d < RANGE) target = 1 + (MAX - 1) * (Math.cos((Math.PI * d) / RANGE) + 1) / 2;
      }
      i.m += (target - i.m) * k;
      if (Math.abs(target - i.m) < 0.002) i.m = target;
      if (i.m !== target) moving = true;
      if (i.m === 1) { reset(i); return; }
      i.el.style.width = `${i.base * i.m}px`;
      i.el.style.setProperty("--lift", `${(i.m - 1) * i.height}px`);
      if (i.icon) i.icon.style.scale = String(i.m);
    });
    raf = moving || pointer !== null ? requestAnimationFrame(frame) : 0;
    if (!raf) last = 0;
  };

  const start = () => { if (!raf) raf = requestAnimationFrame(frame); };
  const onMove = (e: PointerEvent) => {
    if ((e.target as Element | null)?.closest?.(".preview-tooltip")) return; // over a window preview
    if (pointer === null) collect();
    pointer = e.clientX;
    start();
  };
  const onLeave = () => { pointer = null; start(); };

  // Apps that open or close while the pointer is on the dock join in.
  const watch = new MutationObserver(() => { if (pointer !== null) collect(); });
  watch.observe(dock, { childList: true, subtree: true });

  dock.addEventListener("pointermove", onMove);
  dock.addEventListener("pointerleave", onLeave);
  return () => {
    dock.removeEventListener("pointermove", onMove);
    dock.removeEventListener("pointerleave", onLeave);
    watch.disconnect();
    cancelAnimationFrame(raf);
    items.forEach(reset);
  };
}

/** The little hop an icon does while its app opens. Stops by itself; restarts on another click. */
export function bounceIcon(dock: HTMLElement | null, key: string) {
  const icon = dock?.querySelector<HTMLElement>(`[data-app-key="${CSS.escape(key)}"] .dock-icon`);
  if (!icon) return;
  icon.classList.remove("launching");
  void icon.offsetWidth; // restart the animation
  icon.classList.add("launching");
  icon.addEventListener("animationend", () => icon.classList.remove("launching"), { once: true });
}
