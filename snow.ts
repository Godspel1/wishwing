/**
 * Snow lying on the page: it builds up on the clock's digits, along their own outline, on the search box
 * and on the shortcuts. Typing sends what's on the search box sliding off both ends, pointing at a
 * shortcut shakes it clear, a digit that changes drops what it carried, and the dragon's fire melts it.
 * What comes off falls through the scene behind the page (AnimalEngine.shed and drip).
 */
import { snowColor, type Sky, type WeatherView } from "./src";
import { measureShelves, type Shelf } from "./ui";

/** One cell, px. */
const CW = 6;
const CH = 7;
/** Seconds to build up most of the way, and how much of it lies there on a tab opened in the snow. */
const SETTLE = 24;
const LYING = 0.85;
/** How far it reaches down over the edge it lies on, px. */
const LIP = 2;

interface Pile extends Shelf {
  /** Per column: how much there is and the most that will hold, px, and the edge it lies on, client y. */
  snow: Float32Array;
  hold: Float32Array;
  base: Float32Array;
}

/** A piece on its way off sideways: its columns, moved by (x) px so far. */
interface Slab {
  pile: string;
  from: number;
  snow: Float32Array;
  x: number;
  v: number;
  dir: number;
}

const hash = (a: number, b: number) => {
  const n = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return n - Math.floor(n);
};

export interface SnowHost {
  sky(): Sky;
  /** Let a lump of snow, or a drop of meltwater, fall from here (client px). */
  shed(x: number, y: number, vx: number, size: number): void;
  drip(x: number, y: number): void;
}

/** Let snow settle on the page. Returns the handler to give AnimalEngine.onWeather. */
export function settleSnow(host: SnowHost) {
  const canvas = document.createElement("canvas");
  canvas.className = "snow";
  canvas.setAttribute("aria-hidden", "true");
  const over = document.querySelector("canvas.over");
  if (over) over.before(canvas);
  else document.body.append(canvas);
  const ctx = canvas.getContext("2d");

  let piles: Pile[] = [];
  let slabs: Slab[] = [];
  /** Where the page's things were when last measured, and the box around them (client px). */
  let laid = "";
  let stale = true;
  let box = { x: 0, y: 0, w: 0, h: 0, dpr: 1 };
  let t = 0;
  let drawnAt = -1;
  let shown = false;
  /** Still snowing as it was when the page opened: whatever turns up now has been lying there. */
  let opening = true;
  let still = false;

  const clock = document.querySelector(".clock-time");
  const field = document.querySelector<HTMLTextAreaElement>(".composer textarea");
  const pills = document.querySelector(".shortcuts-row");

  /** Measure the page again if anything on it moved, keeping what lies on what's still there. */
  function measure() {
    const rects = [clock, ...document.querySelectorAll(".composer, .shortcut-pill")].map((el) => {
      const r = el?.getBoundingClientRect();
      return r && el ? [r.left, r.top, r.width, 20 * Number(getComputedStyle(el).opacity)].map(Math.round).join(",") : "";
    });
    const now = [clock?.textContent, devicePixelRatio, ...rects].join("|");
    stale = false;
    if (now === laid) return;
    laid = now;

    const old = new Map(piles.map((p) => [p.id, p]));
    piles = measureShelves().map((s) => {
      const cols = Math.max(1, Math.floor(s.tops.length / CW));
      const base = new Float32Array(cols);
      for (let c = 0; c < cols; c++) {
        base[c] = Infinity;
        for (let x = c * CW; x < (c + 1) * CW; x++) if (s.tops[x] < base[c]) base[c] = s.tops[x];
      }
      // Snow slides off steep edges, and lies in uneven heaps on flat ones.
      const seed = [...s.id].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) % 997, 7);
      const hold = base.map((y, c) => {
        if (!Number.isFinite(y)) return 0;
        const a = Number.isFinite(base[c - 1]) ? base[c - 1] : y + 2 * CW;
        const b = Number.isFinite(base[c + 1]) ? base[c + 1] : y + 2 * CW;
        const steep = Math.max(Math.abs(y - a), Math.abs(b - y)) / CW;
        const wave = 0.5 + 0.24 * Math.sin(c * 0.13 + seed) + 0.17 * Math.sin(c * 0.31 + seed * 2) + 0.09 * Math.sin(c * 0.83 + seed * 3);
        return s.deep * Math.max(0, 1 - (steep / 1.15) ** 2) * (0.4 + 0.75 * wave);
      });
      // It rises from its ends no steeper than a heap would, so a narrow top holds only a cap.
      for (let c = 0; c < cols; c++) hold[c] = Math.min(hold[c], (hold[c - 1] ?? 0) + 5);
      for (let c = cols - 1; c >= 0; c--) hold[c] = Math.min(hold[c], (hold[c + 1] ?? 0) + 5);
      for (let c = 0; c < cols; c++) if (hold[c] < 2 || !(hold[c - 1] > 0 || hold[c + 1] >= 2)) hold[c] = 0;
      const before = old.get(s.id);
      old.delete(s.id);
      const snow = before && before.snow.length === cols ? before.snow : hold.map((d, c) => (before ? Math.min(d, before.snow[c] ?? 0) : opening ? d * LYING : 0));
      return { ...s, snow, hold, base };
    });
    // What was on something that's gone (the clock's last minute) falls.
    for (const p of old.values()) if (!opening) drop(p);

    if (!piles.length) return;
    const x0 = Math.floor(Math.min(...piles.map((p) => p.x)) / CW) * CW - CW;
    const x1 = Math.max(...piles.map((p) => p.x + p.tops.length)) + CW;
    const tops = piles.flatMap((p) => [...p.base].filter(Number.isFinite));
    const y0 = Math.floor((Math.min(...tops) - 28) / CH) * CH;
    const y1 = Math.max(...tops) + 14;
    box = { x: x0, y: y0, w: Math.ceil(x1 - x0), h: Math.ceil(y1 - y0), dpr: Math.min(window.devicePixelRatio || 1, 2) };
    canvas.width = Math.round(box.w * box.dpr);
    canvas.height = Math.round(box.h * box.dpr);
    canvas.style.cssText = "left:" + box.x + "px;top:" + box.y + "px;width:" + box.w + "px;height:" + box.h + "px";
    drawnAt = -1;
  }

  /** All of it falls straight off. */
  function drop(p: Pile) {
    p.snow.forEach((s, c) => {
      if (s > 1.5) host.shed(p.x + (c + 0.5) * CW, p.base[c] - s / 2, (Math.random() - 0.5) * 60, s * 0.8);
    });
    p.snow.fill(0);
  }

  /** It breaks somewhere near the middle, and each half slides off its own end. */
  function slide(p: Pile) {
    if (Math.max(...p.snow) < 2) return;
    if (still) {
      p.snow.fill(0);
      return;
    }
    const cut = Math.round(p.snow.length * (0.38 + 0.24 * Math.random()));
    slabs.push(
      { pile: p.id, from: 0, snow: p.snow.slice(0, cut), x: 0, v: 20, dir: -1 },
      { pile: p.id, from: cut, snow: p.snow.slice(cut), x: 0, v: 20, dir: 1 },
    );
    p.snow.fill(0);
    // Powder thrown up along the crack.
    for (let i = 0; i < 5; i++) host.shed(p.x + cut * CW, p.base[cut] - 8, (Math.random() - 0.5) * 200, 2.5);
  }

  field?.addEventListener("input", () => {
    if (!piles.length) return;
    measure();
    for (const p of piles) if (p.id.startsWith("composer")) slide(p);
    if (!still) return;
    draw([]);
    // Again once the shortcuts that don't match have faded.
    setTimeout(() => {
      measure();
      draw([]);
    }, 300);
  });
  pills?.addEventListener("pointerover", (e) => {
    const pill = (e.target as Element).closest?.(".shortcut-pill");
    if (!pill || !piles.length) return;
    const at = [...pills.querySelectorAll(".shortcut-pill")].indexOf(pill);
    for (const p of piles) if (p.id.startsWith("pill " + at + " ")) slide(p);
    if (still) draw([]);
  });
  if (clock) {
    new MutationObserver(() => {
      stale = true;
      if (!still || !shown) return;
      measure();
      draw([]);
    }).observe(clock, { childList: true });
  }

  function step(dt: number, snow: number, wet: number, heat: WeatherView["heat"]) {
    let busy = false;
    for (const p of piles) {
      const { snow: s, hold, base } = p;
      // Fire close by.
      const hot = heat.filter((q) => q.x + q.r > p.x && q.x - q.r < p.x + s.length * CW);
      for (let c = 0; c < s.length; c++) {
        if (!hold[c] && !s[c]) continue;
        if (snow > 0) s[c] += ((dt * hold[c]) / SETTLE) * snow * 1.7 * (1 - s[c] / hold[c]) * (0.3 + 1.4 * hash(c, Math.floor(t * 1.5)));
        if (!(s[c] > 0)) {
          s[c] = 0;
          continue;
        }
        const x = p.x + (c + 0.5) * CW;
        let melt = snow > 0.02 ? 0 : 3 + 7 * wet;
        for (const q of hot) {
          const off = Math.hypot(x - q.x, base[c] - s[c] / 2 - q.y) / (q.r * 1.15);
          if (off < 1) melt += 46 * q.a * (1 - off * off);
        }
        if (!melt) continue;
        busy = true;
        s[c] = Math.max(0, s[c] - melt * dt);
        if (Math.random() < 0.05 * melt * dt) host.drip(x, base[c] + 4);
      }
    }
    for (const b of slabs) {
      const p = piles.find((q) => q.id === b.pile);
      b.v += 780 * dt;
      b.x += b.v * dt;
      if (!p) continue;
      busy = true;
      // Over the end it goes, column by column.
      for (let c = 0; c < b.snow.length; c++) {
        const at = b.from + c + (b.dir * b.x) / CW;
        if (!b.snow[c] || (at > 0.5 && at < p.snow.length - 0.5 && p.hold[Math.floor(at)] > 0)) continue;
        const end = b.dir < 0 ? p.x : p.x + p.snow.length * CW;
        host.shed(end + b.dir * (2 + Math.random() * 8), p.base[b.dir < 0 ? 2 : p.snow.length - 3] - b.snow[c] / 2, b.dir * (40 + 0.35 * b.v * Math.random()), b.snow[c] * 0.8);
        b.snow[c] = 0;
      }
    }
    slabs = slabs.filter((b) => b.snow.some((s) => s > 0) && piles.some((p) => p.id === b.pile));
    return busy;
  }

  function draw(lights: WeatherView["lights"]) {
    if (!ctx) return;
    drawnAt = t;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    shown = slabs.length > 0 || piles.some((p) => p.snow.some((s) => s > 0.4));
    if (!shown) return;
    ctx.setTransform(box.dpr, 0, 0, box.dpr, -box.x * box.dpr, -box.y * box.dpr);
    ctx.font = '600 7px "Geist Mono Variable", "Geist Mono", ui-monospace, monospace';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const sky = host.sky();
    const shades = [0, 0.3, 0.6, 1].map((d) => snowColor(sky, d));
    const mark = snowColor(sky, 1.15);

    /** One column of snow, standing on y. */
    const column = (x: number, y: number, s: number, key: number) => {
      if (s < 0.6) return;
      const left = Math.floor(x / CW) * CW;
      const crest = y - s;
      const foot = y + LIP;
      for (let r = Math.floor(crest / CH); r * CH < foot; r++) {
        const [a, b] = [Math.max(crest, r * CH), Math.min(foot, (r + 1) * CH)];
        if (b - a < 0.8) continue;
        let [red, green, blue] = shades[Math.min(3, Math.max(0, Math.round((r * CH - crest) / CH + 0.3)))];
        for (const l of lights) {
          const near = l.a * 1.5 * Math.max(0, 1 - Math.hypot(left + 3 - l.x, r * CH + 3 - l.y) / (l.r * 1.6));
          if (near <= 0.01) continue;
          const k = Math.min(0.75, near);
          red += (l.color[0] - red) * k;
          green += (l.color[1] - green) * k;
          blue += (l.color[2] - blue) * k;
        }
        ctx.fillStyle = "rgb(" + Math.round(red) + "," + Math.round(green) + "," + Math.round(blue) + ")";
        ctx.fillRect(left + 0.5, a + 0.25, CW - 0.5, b - a - 0.5);
        const pick = hash(key, r);
        if (b - a < 5 || pick < 0.45) continue;
        ctx.fillStyle = "rgba(" + mark.map(Math.round).join(",") + ",0.6)";
        ctx.fillText(pick > 0.9 ? "*" : pick > 0.75 ? "+" : ".", left + CW / 2 + 0.25, r * CH + CH / 2 + 0.5);
      }
    };
    for (const p of piles) {
      ctx.globalAlpha = p.fade;
      p.snow.forEach((s, c) => column(p.x + (c + 0.5) * CW, p.base[c], s, c));
    }
    for (const b of slabs) {
      const p = piles.find((q) => q.id === b.pile);
      if (!p) continue;
      ctx.globalAlpha = p.fade;
      b.snow.forEach((s, c) => {
        const x = (b.from + c + 0.5) * CW + b.dir * b.x;
        const y = p.base[Math.floor(x / CW)];
        if (Number.isFinite(y)) column(p.x + x, y, s, b.from + c);
      });
    }
  }

  let checked = 0;
  return ({ dt, rain, snow, lights, heat }: WeatherView) => {
    still = dt === 0;
    if (snow <= 0 && !shown && !piles.length) {
      opening = false;
      return;
    }
    t += dt;
    // Things move when the window does, a shortcut is added, or the box grows with what's typed.
    if (stale || still || t - checked > 0.2 || t < 1) {
      checked = t;
      measure();
    }
    if (t > 1.5 || snow < 1) opening = false;
    if (snow <= 0 && !shown) {
      piles = [];
      laid = "";
      return;
    }
    const busy = dt > 0 && step(Math.min(dt, 0.1), snow, rain, heat);
    const lit = lights.filter((l) => l.x + l.r * 1.6 > box.x && l.x - l.r * 1.6 < box.x + box.w && l.y + l.r * 1.6 > box.y && l.y - l.r * 1.6 < box.y + box.h);
    // It hardly changes on its own, so mostly a few times a second will do.
    if (still || t - drawnAt > (busy ? 0 : lit.length ? 0.06 : 0.25) || drawnAt < 0) draw(lit.slice(0, 8));
  };
}
