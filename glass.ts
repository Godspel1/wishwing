/**
 * Rain on the search box: drops bead up on the glass, grow, and once heavy enough run down it in fits
 * and starts, taking the ones in their way along and leaving a wet trail. ASCII like everything else.
 * Lights passing behind (fireflies, the dragon's pearl and its fire, lightning) shine through them.
 */
import type { WeatherView } from "./src";

/** One character cell, px. */
const CW = 7;
const CH = 11;
/** New drops a second in full rain on a full-width box, and the most there can be at once. */
const RATE = 26;
const MOST = 170;

interface Drop {
  c: number;
  /** Its centre, px down the box. */
  y: number;
  /** 0 a speck → 1 heavy enough to run. */
  m: number;
  v: number;
  /** Stuck to the glass until then. */
  hold: number;
}

/**
 * Put rain on a box. Returns the handler to give AnimalEngine.onWeather; onDrip hears about water
 * reaching the bottom edge, in client px.
 */
export function rainGlass(box: HTMLElement, onDrip: (x: number, y: number) => void) {
  const canvas = document.createElement("canvas");
  canvas.className = "composer-rain";
  canvas.setAttribute("aria-hidden", "true");
  box.prepend(canvas);
  const ctx = canvas.getContext("2d");
  const field = box.querySelector("textarea");

  let w = 0;
  let h = 0;
  let cols = 0;
  let rows = 0;
  let dpr = 1;
  let t = 0;
  let drops: Drop[] = [];
  /** How wet each cell still is from a drop running over it. */
  let wet = new Float32Array(0);
  let shown = false;
  /** Time not stepped yet: the drops move cell by cell, so every other frame is plenty. */
  let owed = 0;

  const measure = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = box.clientWidth;
    h = box.clientHeight;
    cols = Math.floor(w / CW);
    rows = Math.ceil(h / CH);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    wet = new Float32Array(cols * rows);
    drops = drops.filter((d) => d.c < cols && d.y < h);
  };
  new ResizeObserver(measure).observe(box);
  measure();

  const wetten = (c: number, y: number, much: number) => {
    const r = Math.floor(y / CH);
    if (c >= 0 && c < cols && r >= 0 && r < rows) wet[r * cols + c] = Math.max(wet[r * cols + c], much);
  };

  function step(dt: number, rain: number, rect: DOMRect | null) {
    t += dt;
    for (let n = RATE * rain * (w / 720) * dt; n > 0; n--) {
      if ((n < 1 && Math.random() > n) || drops.length >= MOST) break;
      drops.push({ c: Math.floor(Math.random() * cols), y: Math.random() * h, m: 0.08 + 0.3 * Math.random() ** 2, v: 0, hold: 0 });
    }
    for (let i = 0; i < wet.length; i++) if (wet[i] > 0) wet[i] = Math.max(0, wet[i] - dt * 0.45);

    for (const d of drops) {
      // More rain feeds it; without any it dries.
      d.m += (rain > 0.1 ? 0.13 * rain * Math.random() * 2 : -0.12) * dt;
      if (d.m < 0.9 && d.v === 0) continue;
      if (t < d.hold) {
        d.v = Math.max(8, d.v - 500 * dt);
      } else {
        d.v = Math.min(60 + 130 * Math.min(1.6, d.m), d.v + 260 * dt);
        if (Math.random() < 1.5 * dt) d.hold = t + 0.1 + 0.45 * Math.random();
        // It doesn't run quite straight.
        if (Math.random() < 1.8 * dt) d.c = Math.max(0, Math.min(cols - 1, d.c + (Math.random() < 0.5 ? -1 : 1)));
      }
      wetten(d.c, d.y, 1);
      d.y += d.v * dt;
      d.m -= dt * 0.16;
      for (const o of drops) {
        if (o === d || o.m <= 0 || Math.abs(o.c - d.c) > (o.m > 0.5 ? 1 : 0) || Math.abs(o.y - d.y) > CH * 0.9) continue;
        d.m = Math.min(1.7, d.m + o.m * 0.5);
        o.m = 0;
      }
      if (d.y > h - 2) {
        d.m = 0;
        if (rect) onDrip(rect.left + (d.c + 0.5) * CW, rect.bottom);
      }
    }
    drops = drops.filter((d) => d.m > 0.02);
  }

  return ({ dt, rain, flash, lights }: WeatherView) => {
    if (!ctx || (rain <= 0 && !drops.length && !shown)) return;
    // Moved to a sharper or blunter screen.
    if (Math.min(window.devicePixelRatio || 1, 2) !== dpr) measure();
    // Raining already when the page opens (or a single still frame): start with a wet pane.
    if (rain >= 1 && !drops.length) for (let i = 0; i < 240; i++) step(1 / 30, rain, null);
    owed += dt;
    if (dt > 0 && owed < 1 / 32 && flash < 0.05) return;
    const rect = box.getBoundingClientRect();
    if (owed > 0) step(Math.min(owed, 0.1), rain, rect);
    owed = 0;
    const left = rect.left + box.clientLeft;
    const top = rect.top + box.clientTop;

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    shown = drops.length > 0 || rain > 0;
    if (!shown) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.font = '600 10px "Geist Mono Variable", "Geist Mono", ui-monospace, monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";

    const base = document.documentElement.dataset.theme === "dark" ? [206, 222, 255] : [44, 62, 104];
    const near = lights.filter((l) => l.x + l.r * 2 > rect.left && l.x - l.r * 2 < rect.right && l.y + l.r * 2 > rect.top && l.y - l.r * 2 < rect.bottom).slice(0, 8);
    // What's typed stays easy to read: the drops behind it fade (and a little behind the empty field).
    const reading = field ? field.offsetTop + field.offsetHeight : 0;
    const faint = field?.value ? 0.3 : 0.6;

    const put = (glyph: string, c: number, y: number, alpha: number) => {
      const x = (c + 0.5) * CW;
      let [r, g, b] = base;
      let a = alpha;
      for (const l of near) {
        const s = l.a * Math.max(0, 1 - Math.hypot(left + x - l.x, top + y - l.y) / (l.r * 1.7)) ** 1.5;
        r += (l.color[0] - r) * Math.min(1, s * 1.6);
        g += (l.color[1] - g) * Math.min(1, s * 1.6);
        b += (l.color[2] - b) * Math.min(1, s * 1.6);
        a += s * 0.7;
      }
      a = Math.min(1, a * (1 + 0.9 * flash)) * (y < reading ? faint : 1);
      if (a < 0.02) return;
      ctx.fillStyle = "rgba(" + Math.round(r) + "," + Math.round(g) + "," + Math.round(b) + "," + a.toFixed(3) + ")";
      ctx.fillText(glyph, x, y);
    };

    for (let i = 0; i < wet.length; i++) {
      if (wet[i] > 0.05) put(wet[i] > 0.75 ? ":" : wet[i] > 0.4 ? "·" : ".", i % cols, (Math.floor(i / cols) + 0.5) * CH, 0.42 * wet[i]);
    }
    for (const d of drops) {
      const glyph = d.m < 0.2 ? "." : d.m < 0.42 ? "·" : d.m < 0.68 ? "°" : d.m < 1 ? "o" : "0";
      put(glyph, d.c, (Math.floor(d.y / CH) + 0.5) * CH, 0.24 + 0.4 * Math.min(1, d.m));
    }
  };
}
