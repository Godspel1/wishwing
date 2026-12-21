/**
 * Weather over whichever sky it is: rain, a storm with lightning, or snow. Independent of the creatures,
 * it keeps going when they change. The sky itself darkens in sky.ts (see weatherSky); this is what's in it.
 *
 *   clouds     two sheets of ASCII cloud along the top, one behind the creatures and a thinner one in
 *              front, painted once each and slid along cell by cell. They roll in from the left.
 *   rain       falls in depth: far drops behind the creatures, near ones in front, which splash on the
 *              ledges, on the creatures' backs and as rings on the ground
 *   lightning  strikes now and then, and wherever it's called down (a click, the dragon's roar): a
 *              forked bolt of glyphs that lights the clouds around it and, faintly, the whole sky
 *   snow       flakes tumble down, stirred by the mouse, and lie in drifts along the ground; fire melts
 *              it (what settles on the clock and the search box is the page's: see snow.ts)
 *
 * Flashes stay gentle on purpose: the sky only brightens a little, strikes keep MIN_GAP apart however
 * much it's clicked, and under reduced motion there are none.
 */
import type { Flock } from "./flock";
import type { RGB } from "./ink";
import { clamp, hash3, lerp, rand, smoothstep, TAU } from "./math";
import type { Sky, WeatherKind } from "./sky";

/** Seconds for the clouds to roll in, and out. */
const ROLL_IN = 6;
const ROLL_OUT = 4;
/** Fewest seconds between strikes, and before the first one that isn't called down. */
const MIN_GAP = 1.7;
const FIRST = 5;
/** Most the whole sky brightens in a flash. */
const FLASH = 0.17;
/** How much of the screen the clouds take up, from the top. */
const DEEP = 0.34;
const CLOUD_GLYPHS = ".:-=+*%#";
const BOLT: RGB = [176, 200, 255];
/** How heavy the clouds are. */
const POWER: Record<WeatherKind, number> = { clear: 0.6, rain: 0.6, storm: 1, snow: 0.5 };
/** Seconds for the drifts to build up most of the way, and how deep they lie on a tab opened in the snow. */
const SETTLE = 40;
const LYING = 0.8;

interface Drop {
  x: number;
  y: number;
  vy: number;
  /** 0 far → 1 near. */
  z: number;
  /** Where it meets the ground, px. */
  ground: number;
}

interface Flake {
  x: number;
  y: number;
  /** A push from the mouse or a gust, px/s; it wears off. */
  vx: number;
  vy: number;
  /** 0 far → 1 near. */
  z: number;
  phase: number;
  age: number;
}

/** A lump of snow falling off something. */
interface Clump {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
}

/** A splash (on something) or a ring (on the ground), by its age in seconds. */
interface Splash {
  c: number;
  r: number;
  age: number;
  ring: boolean;
}

interface Bolt {
  cells: { c: number; r: number; glyph: string; main: boolean; at: number }[];
  /** A few places along it that shed light. */
  lamps: { x: number; y: number }[];
  age: number;
}

/** One sheet of cloud: its shape in white, that in the sky's cloud colour, and how many rows it reaches down. */
interface Sheet {
  shape: HTMLCanvasElement;
  tinted: HTMLCanvasElement;
  rows: number;
}

/** What the weather needs to know about the frame it's drawn into. */
export interface Scene {
  flock: Flock<any>;
  sky: Sky;
  /** What's in a cell: 0 nothing, 1 something solid, 2 something faint. */
  cell(i: number): number;
  /** Shed light, like Pen.glow. */
  glow(x: number, y: number, r: number, color: RGB, core: RGB, a: number): void;
}

const css = (c: RGB, a = 1) => "rgba(" + c.map((v) => clamp(Math.round(v), 0, 255)).join(",") + "," + a.toFixed(3) + ")";
const mix = (a: RGB, b: RGB, k: number): RGB => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];

/** The colour of lying snow under this sky: 0 its crest → 1 deep in it. */
export function snowColor(sky: Sky, deep: number): RGB {
  const crest = mix([255, 255, 255], [236, 243, 255], sky.dark);
  return mix(crest, mix([150, 172, 212], [84, 104, 160], sky.dark), 0.72 * deep);
}

/** Smooth noise that repeats every span across, 0 → 1. */
function noise(x: number, y: number, span: number, sx: number, sy: number, seed: number) {
  const n = Math.max(2, Math.round(span / sx));
  const u = (x / span) * n;
  const v = y / sy;
  const [i, j] = [Math.floor(u), Math.floor(v)];
  const a = smoothstep(0, 1, u - i);
  const b = smoothstep(0, 1, v - j);
  const at = (p: number, q: number) => hash3(((p % n) + n) % n, q, seed);
  return lerp(lerp(at(i, j), at(i + 1, j), a), lerp(at(i, j + 1), at(i + 1, j + 1), a), b);
}

/** How bright a bolt is at this age: two quick pulses, then a fading afterglow. */
function pulse(age: number) {
  const a = Math.exp(-(((age - 0.07) / 0.04) ** 2));
  const b = 0.8 * Math.exp(-(((age - 0.2) / 0.05) ** 2));
  const tail = age > 0.2 ? 0.45 * Math.exp(-(age - 0.2) / 0.17) : 0;
  return Math.min(1, a + Math.max(b, tail));
}

export class Weather {
  kind: WeatherKind = "clear";
  /** No motion: one frame is all there is, and nothing flashes. */
  still = false;
  /** How much rain is falling, 0 → 1, and how much snow. */
  rain = 0;
  snow = 0;
  /** How bright the flash is right now, 0 → 1. */
  flash = 0;

  /** 0 clear → 1 arrived; how heavy it is (see POWER); and 0 snow → 1 rain. */
  private here = 0;
  private power = 0.6;
  private wet = 1;
  private t = 0;
  /** px across per px down. */
  private slope = 0;

  private w = 0;
  private h = 0;
  private cw = 12;
  private ch = 18;
  private cols = 0;
  private rows = 0;
  private dpr = 1;
  private font = "";

  private sheets: Sheet[] = [];
  /** Cells across a sheet before it repeats, and down it. */
  private wide = 0;
  private deep = 0;
  private tint = "";
  /** The clouds lit up by the last flash, and where from. */
  private lit: HTMLCanvasElement | null = null;
  private glare = { age: 9, strength: 0 };

  private drops: Drop[] = [];
  private splashes: Splash[] = [];
  private flakes: Flake[] = [];
  private clumps: Clump[] = [];
  private steam: { x: number; y: number; age: number }[] = [];
  /** How deep the snow lies on the ground, px, by column; painted on a canvas of its own. */
  private bank = new Float32Array(0);
  private bankShape: HTMLCanvasElement | null = null;
  private bankTop = 0;
  private bankTint = "";
  private bankAge = 9;
  private bolts: Bolt[] = [];
  private sinceStrike = 9;
  private nextStrike = FIRST;
  private nextGlare = 2.5;
  /** Where lightning has been called down, until it may strike again. */
  private called: { x: number; y: number; age: number } | null = null;

  get active() {
    return this.kind !== "clear" || this.here > 0;
  }

  /** Change the weather: it rolls in or clears up, or is just there if `atOnce`. */
  set(kind: WeatherKind, atOnce = false) {
    if (kind !== "clear" && (atOnce || this.here === 0)) {
      this.power = POWER[kind];
      this.wet = kind === "snow" ? 0 : 1;
    }
    this.kind = kind;
    this.nextStrike = Math.max(this.nextStrike, FIRST);
    if (!atOnce) return;
    this.here = kind === "clear" ? 0 : 1;
    this.rain = this.here * this.wet;
    this.snow = this.here * (1 - this.wet);
    this.drops.length = 0;
    this.flakes.length = 0;
    this.bank = new Float32Array(0);
  }

  resize(w: number, h: number, cw: number, ch: number, dpr: number, font: string) {
    const same = w === this.w && h === this.h && cw === this.cw && dpr === this.dpr && font === this.font;
    if (same) return;
    Object.assign(this, { w, h, cw, ch, dpr, font, cols: Math.ceil(w / cw), rows: Math.ceil(h / ch) });
    this.repaint();
    this.drops.length = 0;
    this.splashes.length = 0;
    this.bolts.length = 0;
    this.flakes.length = 0;
    this.bankAge = 9;
  }

  /** Paint the clouds again (the font has loaded, say). */
  repaint() {
    this.sheets = [];
    this.lit = null;
    this.bankAge = 9;
  }

  /** The sky was clicked at (x, y), or roared at: a storm strikes there, and snow is blown away from it. */
  call(x: number, y: number) {
    if (this.kind === "storm") this.called = { x, y, age: 0 };
    for (const f of this.flakes) {
      const d = Math.hypot(f.x - x, f.y - y) || 1;
      const push = 520 * Math.max(0, 1 - d / 230) * (0.4 + 0.6 * f.z);
      f.vx += ((f.x - x) / d) * push;
      f.vy += ((f.y - y) / d) * push;
    }
  }

  /** A drop falls from (x, y): water running off the search box. */
  drip(x: number, y: number) {
    if (this.active && this.drops.length < 900) this.drops.push({ x, y, vy: 30, z: 0.9, ground: this.h * rand(0.95, 0.995) });
  }

  /** A lump of snow this big (px) falls from (x, y). */
  shed(x: number, y: number, vx: number, size: number) {
    if (this.active && this.clumps.length < 260) this.clumps.push({ x, y, vx, vy: rand(-20, 40), size });
  }

  // ── each frame ──────────────────────────────────────────────────────

  update(dt: number, scene: Scene) {
    if (this.still) dt = 0;
    this.t += dt;
    const on = this.kind !== "clear";
    this.here = clamp(this.here + (on ? dt / ROLL_IN : -dt / ROLL_OUT), 0, 1);
    if (on) {
      this.power += (POWER[this.kind] - this.power) * Math.min(1, dt * 0.8);
      this.wet = clamp(this.wet + (this.kind === "snow" ? -dt : dt) / 3, 0, 1);
    }
    const falling = smoothstep(0.4, 1, this.here);
    this.rain = falling * this.wet;
    this.snow = falling * (1 - this.wet);
    const wild = smoothstep(0.6, 1, this.power);
    this.slope = 0.05 + wild * (0.33 + 0.13 * Math.sin(this.t * 0.45) + 0.06 * Math.sin(this.t * 1.3));
    if (!this.active) {
      this.sheets = [];
      this.lit = null;
      for (const gone of [this.drops, this.bolts, this.flakes, this.clumps, this.steam]) gone.length = 0;
      this.bank = new Float32Array(0);
      this.bankShape = null;
      this.flash = 0;
      return;
    }
    if (!this.sheets.length) this.paintSheets();
    this.fall(dt, scene);
    this.drift(dt, scene);
    this.lie(dt, scene);
    this.thunder(dt, scene);
  }

  private fall(dt: number, scene: Scene) {
    const { w, h, cw, ch, cols, slope } = this;
    const want = Math.round(Math.min(900, (w * h) / 3100) * this.rain * lerp(0.45, 1, smoothstep(0.6, 1, this.power)));
    const pace = clamp(h / 900, 0.7, 1.5) * (0.7 + 0.3 * this.power);
    const place = (d: Drop, anywhere: boolean) => {
      d.z = Math.random();
      d.x = rand(-Math.max(0, slope) * h, w + 20);
      d.y = anywhere ? rand(0, h) : rand(-0.25, 0) * h;
      d.vy = lerp(620, 1250, d.z) * pace;
      d.ground = h * (0.86 + 0.13 * d.z);
      return d;
    };
    // The first drops of a storm that's already here are spread over the whole screen.
    const fresh = this.drops.length === 0 && this.here === 1;
    while (this.drops.length < want) this.drops.push(place({} as Drop, fresh));

    const ledges = scene.flock.perches;
    let keep = 0;
    for (let k = 0; k < this.drops.length; k++) {
      const d = this.drops[k];
      const y0 = d.y;
      d.vy = Math.min(d.vy + 1500 * dt, lerp(620, 1250, d.z) * pace);
      d.y += d.vy * dt;
      d.x += d.vy * slope * dt;
      let done = d.y > h + ch || d.x > w + 40;
      if (!done && d.z > 0.5) {
        // Near drops land: on a ledge, on whoever is flying below, or on the ground.
        const ledge = ledges.find((l) => y0 < l.y && d.y >= l.y && d.x > l.x0 && d.x < l.x1);
        const c = Math.floor(d.x / cw);
        const r = Math.floor(d.y / ch);
        if (ledge) {
          this.splash(c, Math.floor(ledge.y / ch) - 1);
          done = true;
        } else if (c >= 0 && c < cols && r >= 1 && r < this.rows && r > Math.floor(y0 / ch) && scene.cell(r * cols + c) === 1 && scene.cell((r - 1) * cols + c) !== 1) {
          if (Math.random() < 0.6) {
            this.splash(c, r - 1);
            done = true;
          }
        } else if (d.y > d.ground) {
          if (Math.random() < 0.6) this.splash(c, Math.floor(d.ground / ch), true);
          done = true;
        }
      } else if (d.y > d.ground) done = true;
      if (!done) this.drops[keep++] = d;
      else if (keep < want) this.drops[keep++] = place(d, false);
    }
    this.drops.length = keep;

    for (const s of this.splashes) s.age += dt;
    this.splashes = this.splashes.filter((s) => s.age < (s.ring ? 0.5 : 0.24));
  }

  /** Flakes wander down, melt near fire, and settle on the ledges and the ground. */
  private drift(dt: number, { flock }: Scene) {
    const { w, h, cw, flakes, bank, t } = this;
    const want = Math.round(Math.min(700, (w * h) / 2500) * this.snow);
    const fresh = flakes.length === 0 && this.here === 1;
    // Growing, they fade in all over the sky: at their pace, falling in from the top would take a while.
    while (flakes.length < want) {
      flakes.push({ x: rand(-20, w + 20), y: rand(0, h), vx: 0, vy: 0, z: Math.random(), phase: rand(0, TAU), age: fresh ? 9 : rand(-1.5, 0) });
    }
    const wind = 16 * Math.sin(t * 0.13) + 12 * Math.sin(t * 0.41 + 1);
    const wear = Math.exp(-1.7 * dt);
    const { x: px, y: py, vx: pvx, vy: pvy, stir, inside, covered } = flock.pointer;
    const stirred = inside && !covered && stir > 0.05;
    let keep = 0;
    for (const f of flakes) {
      const y0 = f.y;
      f.age += dt;
      f.vx *= wear;
      f.vy *= wear;
      if (stirred) {
        const near = 1 - Math.hypot(f.x - px, f.y - py) / 150;
        if (near > 0) {
          const k = Math.min(1, 9 * dt * near * stir);
          f.vx += (0.45 * pvx - f.vx) * k;
          f.vy += (0.45 * pvy - f.vy) * k;
        }
      }
      f.x += (wind * lerp(0.5, 1.3, f.z) + Math.sin(t * (0.7 + 0.6 * f.z) + f.phase) * lerp(6, 24, f.z) + f.vx) * dt;
      f.y += (lerp(24, 92, f.z) + f.vy) * dt;
      if (f.x < -30) f.x += w + 50;
      else if (f.x > w + 30) f.x -= w + 50;
      const c = clamp(Math.floor(f.x / cw), 0, bank.length - 1);
      const melted = flock.heat.some((q) => Math.hypot(f.x - q.x, f.y - q.y) < q.r * 1.3);
      if (melted && Math.random() < 0.25) this.puff(f.x, f.y);
      const landed =
        f.y > h - (bank[c] || 0) * lerp(1, 0.6, f.z) ||
        (f.z > 0.5 && flock.perches.some((l) => y0 < l.y && f.y >= l.y && f.x > l.x0 && f.x < l.x1));
      if (melted || landed) {
        if (keep >= want) continue;
        Object.assign(f, { x: rand(-20, w + 20), y: rand(-60, -4), vx: 0, vy: 0, z: Math.random() });
      }
      flakes[keep++] = f;
    }
    flakes.length = keep;

    keep = 0;
    for (const l of this.clumps) {
      l.vy += 760 * dt;
      l.x += l.vx * dt;
      l.y += l.vy * dt;
      const c = Math.floor(l.x / cw);
      if (c < 0 || c >= bank.length) continue;
      if (l.y < h - bank[c]) {
        this.clumps[keep++] = l;
        continue;
      }
      // It lands in the drift with a puff of powder.
      for (let off = -4; off <= 4; off++) if (bank[c + off] !== undefined) bank[c + off] += l.size * 0.1 * (1 - Math.abs(off) / 5);
      if (l.size > 4) this.splash(c, Math.floor((h - bank[c]) / this.ch) - 1);
    }
    this.clumps.length = keep;

    for (const p of this.steam) {
      p.age += dt;
      p.y -= 46 * dt;
      p.x += Math.sin(p.age * 6 + p.x) * 14 * dt;
    }
    this.steam = this.steam.filter((p) => p.age < 1.1);
  }

  /** The drifts on the ground: they build up unevenly, slump, melt under fire and thaw when it's over. */
  private lie(dt: number, { flock }: Scene) {
    const { w, h, cw, cols } = this;
    const deep = (c: number) => h * (0.02 + 0.058 * noise(c, 0.5, cols, 250 / cw, 1, 17) + 0.014 * noise(c, 0.5, cols, 60 / cw, 1, 23));
    if (this.bank.length !== cols) {
      const old = this.bank;
      this.bank = Float32Array.from({ length: cols }, (_, c) =>
        old.length ? old[Math.floor((c / cols) * old.length)] : this.kind === "snow" && this.here === 1 ? LYING * deep(c) : 0);
      this.bankAge = 9;
    }
    const { bank } = this;
    this.bankAge += dt;
    for (let c = 0; c < cols; c++) {
      const full = deep(c);
      if (this.snow > 0) bank[c] += ((dt * full) / SETTLE) * this.snow * 1.6 * Math.max(-1, 1 - bank[c] / full);
      if (this.kind !== "snow") bank[c] -= (dt * h) / 90;
      if (bank[c] < 0) bank[c] = 0;
    }
    // Steep sides slump.
    for (let c = 1; c < cols; c++) {
      const over = bank[c] - bank[c - 1];
      const loose = Math.abs(over) - 1.1 * cw;
      if (loose <= 0) continue;
      const move = Math.sign(over) * loose * Math.min(0.5, 2.5 * dt);
      bank[c] -= move;
      bank[c - 1] += move;
    }
    for (const q of flock.heat) {
      const [a, b] = [Math.max(0, Math.floor((q.x - q.r) / cw)), Math.min(cols - 1, Math.floor((q.x + q.r) / cw))];
      for (let c = a; c <= b; c++) {
        const off = Math.hypot((c + 0.5) * cw - q.x, Math.min(0, h - bank[c] - q.y)) / q.r;
        if (off >= 1 || bank[c] <= 0) continue;
        bank[c] = Math.max(0, bank[c] - 90 * q.a * (1 - off * off) * dt);
        this.bankAge = Math.max(this.bankAge, 0.15);
        if (Math.random() < 1.1 * dt) this.puff((c + 0.5) * cw, h - bank[c]);
      }
    }
    if (w && this.clumps.length) this.bankAge = Math.max(this.bankAge, 0.15);
  }

  private puff(x: number, y: number) {
    if (this.steam.length < 90) this.steam.push({ x, y, age: 0 });
  }

  private splash(c: number, r: number, ring = false) {
    if (this.splashes.length < 160) this.splashes.push({ c, r, age: 0, ring });
  }

  private thunder(dt: number, { flock, glow }: Scene) {
    this.sinceStrike += dt;
    this.glare.age += dt;
    for (const b of this.bolts) b.age += dt;
    this.bolts = this.bolts.filter((b) => b.age < 1);
    this.flash = this.bolts.reduce((most, b) => Math.max(most, pulse(b.age)), 0);
    for (const b of this.bolts) {
      const a = pulse(b.age);
      for (const l of b.lamps) glow(l.x, l.y, 0.17 * this.h, BOLT, [226, 236, 255], 0.42 * a);
    }

    if (this.called && (this.called.age += dt) > 1) this.called = null;
    if (this.still || this.kind !== "storm" || this.here < 0.75) return;
    this.nextStrike -= dt;
    this.nextGlare -= dt;
    if (this.sinceStrike < MIN_GAP) return;
    if (this.called) {
      this.strike(this.called.x, this.called.y, flock);
      this.called = null;
    } else if (this.nextStrike <= 0) {
      // The top of the clock or the search box now and then; mostly the ground.
      const ledge = Math.random() < 0.3 ? flock.perches[Math.floor(Math.random() * flock.perches.length)] : undefined;
      if (ledge) this.strike(rand(ledge.x0, ledge.x1), ledge.y, flock);
      else this.strike(rand(0.06, 0.94) * this.w, this.h * rand(0.9, 0.98), flock);
    } else if (this.nextGlare <= 0) {
      // Somewhere inside the clouds, without a bolt.
      this.light(rand(0, this.w), 0.05 * this.h, rand(0.25, 0.4) * this.w, rand(0.35, 0.6));
      this.nextGlare = rand(3, 8);
    }
  }

  private strike(x: number, y: number, flock: Flock<any>) {
    const { w, h, cw, ch, cols, rows } = this;
    this.sinceStrike = 0;
    this.nextStrike = rand(8, 20);
    this.nextGlare = Math.max(this.nextGlare, 2.5);
    const top = Math.min(0.09 * h, y - 0.3 * h);
    const from = { x: x + rand(-0.14, 0.14) * w, y: top };
    const seen = new Set<number>();
    const bolt: Bolt = { cells: [], lamps: [], age: 0 };

    /** A crooked line between two points: split in the middle again and again, each time pushed aside. */
    const crooked = (a: { x: number; y: number }, b: { x: number; y: number }, bend: number) => {
      let line = [a, b];
      let push = Math.hypot(b.x - a.x, b.y - a.y) * bend;
      while (push > cw * 0.7) {
        const next = [line[0]];
        for (let i = 1; i < line.length; i++) {
          const [p, q] = [line[i - 1], line[i]];
          const n = Math.hypot(q.x - p.x, q.y - p.y) || 1;
          const off = rand(-push, push);
          next.push({ x: (p.x + q.x) / 2 - ((q.y - p.y) / n) * off, y: (p.y + q.y) / 2 + ((q.x - p.x) / n) * off }, q);
        }
        line = next;
        push *= 0.55;
      }
      return line;
    };
    const lay = (line: { x: number; y: number }[], main: boolean, at0: number, at1: number) => {
      for (let i = 1; i < line.length; i++) {
        const [p, q] = [line[i - 1], line[i]];
        const steps = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / (cw * 0.5)));
        const lean = (q.x - p.x) / (Math.abs(q.y - p.y) + 0.01) * Math.sign(q.y - p.y || 1);
        const glyph = Math.abs(lean) > 2.4 ? "-" : lean > 0.4 ? "\\" : lean < -0.4 ? "/" : "|";
        for (let s = 0; s <= steps; s++) {
          const c = Math.floor(lerp(p.x, q.x, s / steps) / cw);
          const r = Math.floor(lerp(p.y, q.y, s / steps) / ch);
          const key = r * cols + c;
          if (c < 0 || c >= cols || r < 0 || r >= rows || seen.has(key)) continue;
          seen.add(key);
          bolt.cells.push({ c, r, glyph, main, at: lerp(at0, at1, (i - 1) / line.length) });
        }
      }
    };

    const trunk = crooked(from, { x, y }, 0.13);
    lay(trunk, true, 0, 1);
    for (let n = 3 + Math.floor(Math.random() * 3); n > 0; n--) {
      const i = Math.floor(rand(0.12, 0.75) * trunk.length);
      const p = trunk[i];
      const a = Math.PI / 2 + (Math.random() < 0.5 ? -1 : 1) * rand(0.45, 1.05);
      const long = rand(0.12, 0.3) * (y - top);
      const at = i / trunk.length;
      lay(crooked(p, { x: p.x + Math.cos(a) * long, y: p.y + Math.sin(a) * long }, 0.16), false, at, Math.min(1, at + 0.3));
    }
    for (const q of [0.15, 0.5, 1]) bolt.lamps.push(trunk[Math.floor(q * (trunk.length - 1))]);
    this.bolts.push(bolt);
    for (let i = -2; i <= 2; i++) this.splash(Math.floor(x / cw) + i, Math.floor(y / ch) - 1);
    // It leaves a mark on the grid where it hit.
    flock.events.push({ x, y, radius: 3, amount: 1.2 });
    this.light(from.x, top, 0.42 * w, 1);
  }

  // ── clouds ──────────────────────────────────────────────────────────

  private paintSheets() {
    const { cols, rows, cw, ch, dpr, font } = this;
    this.wide = cols + 24;
    this.deep = Math.max(6, Math.ceil(rows * DEEP));
    this.tint = "";
    const { wide, deep } = this;
    this.sheets = [0, 1].map((front) => {
      const shape = document.createElement("canvas");
      const tinted = document.createElement("canvas");
      for (const c of [shape, tinted]) {
        c.width = Math.round(wide * cw * dpr);
        c.height = Math.round(deep * ch * dpr);
      }
      const g = shape.getContext("2d");
      if (!g) return { shape, tinted, rows: 0 };
      let last = 0;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.font = font;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillStyle = "#fff";
      const seed = 61 + front * 37;
      // Sizes in px, so the clouds are the same whatever the cells are. The folded noise makes billows:
      // round tops with dark creases between them.
      const [sx, sy] = [1 / cw, 1 / ch];
      const fold = (n: number) => Math.abs(2 * n - 1);
      const thick = (c: number, r: number) =>
        0.62 * noise(c, r, wide, 330 * sx, 120 * sy, seed) +
        0.34 * fold(noise(c, r, wide, 150 * sx, 62 * sy, seed + 1)) +
        0.18 * fold(noise(c, r, wide, 62 * sx, 30 * sy, seed + 2)) +
        (front ? 0.22 : 0.4) * (1 - r / (deep * (front ? 0.36 : 0.5))) - 0.4;
      const [lx, ly] = [Math.max(1, Math.round(16 * sx)), Math.max(1, Math.round(18 * sy))];
      for (let r = 0; r < deep; r++) {
        for (let c = 0; c < wide; c++) {
          const d = thick(c, r);
          if (d < 0.02) continue;
          last = r + 1;
          const q = clamp(d * 1.5, 0, 1);
          // Lit from above, so the billows stand out from each other.
          const relief = clamp(0.56 + 3.2 * (d - thick(c - lx, r - ly)), 0.16, 1.25);
          if (d > 0.07) {
            g.globalAlpha = Math.min(0.92, 0.7 * Math.min(1, q + 0.3) * relief);
            g.fillRect(c * cw + 1, r * ch + 1, cw - 1, ch - 1);
          }
          g.globalAlpha = clamp((0.3 + 0.5 * q) * relief, 0, 1);
          g.fillText(CLOUD_GLYPHS[Math.min(CLOUD_GLYPHS.length - 1, Math.floor(q * CLOUD_GLYPHS.length))], (c + 0.5) * cw, (r + 0.5) * ch + 1);
        }
      }
      return { shape, tinted, rows: last };
    });
  }

  /** Colour the clouds for this sky, when that has changed enough to see. */
  private tintSheets(sky: Sky) {
    const color = mix(sky.top, [236, 240, 250], lerp(0.62, 0.3, sky.dark)).map((v) => Math.round(v / 3) * 3) as RGB;
    const key = css(color);
    if (key === this.tint) return;
    this.tint = key;
    for (const s of this.sheets) dye(s.tinted, s.shape, key);
  }

  /** Lay a sheet over the sky, rolled in from the left as far as the weather has come. */
  private drawSheet(ctx: CanvasRenderingContext2D, sheet: HTMLCanvasElement, rows: number, speed: number, alpha: number) {
    const { w, cw, ch, dpr, wide, deep, here } = this;
    if (!rows) return;
    const span = wide * cw;
    const tall = rows * ch;
    const at = (Math.floor((this.t * speed) / cw) * cw) % span;
    // Rain has shallower clouds than a storm.
    const up = Math.round((1 - smoothstep(0.2, 1, this.power)) * deep * 0.8) * ch;
    ctx.globalAlpha = alpha;
    ctx.imageSmoothingEnabled = false;
    if (here >= 1) {
      for (let x = at - span; x < w; x += span) {
        if (x + span > 0) ctx.drawImage(sheet, 0, 0, sheet.width, tall * dpr, x, -up, span, tall);
      }
    } else {
      const strip = cw * 3;
      for (let x = 0; x < w; x += strip) {
        const come = smoothstep(0, 1, here * 1.8 - 0.8 * (x / w));
        if (come <= 0) continue;
        const y = -up - Math.round((1 - come) * deep) * ch;
        const sx = (((x - at) % span) + span) % span;
        const first = Math.min(strip, span - sx);
        ctx.drawImage(sheet, sx * dpr, 0, first * dpr, tall * dpr, x, y, first, tall);
        if (first < strip) ctx.drawImage(sheet, 0, 0, (strip - first) * dpr, tall * dpr, x + first, y, strip - first, tall);
      }
    }
    ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = 1;
  }

  /** Light the clouds up around (x, y) for a moment. */
  private light(x: number, y: number, reach: number, strength: number) {
    if (!this.sheets.length) return;
    const lit = (this.lit ??= document.createElement("canvas"));
    lit.width = Math.round(this.w);
    lit.height = this.deep * this.ch;
    const g = lit.getContext("2d");
    if (!g) return;
    this.drawSheet(g, this.sheets[0].shape, this.sheets[0].rows, BACK, 1);
    g.globalCompositeOperation = "source-in";
    const far = g.createRadialGradient(x, y, 0, x, y, reach);
    far.addColorStop(0, "rgba(214,226,255,0.95)");
    far.addColorStop(0.35, "rgba(170,192,255,0.5)");
    far.addColorStop(1, "rgba(140,165,255,0)");
    g.fillStyle = far;
    g.fillRect(0, 0, lit.width, lit.height);
    this.glare = { age: 0, strength };
  }

  // ── drawing ─────────────────────────────────────────────────────────

  /** Behind the creatures: the clouds, lightning, and the far rain. */
  drawBehind(ctx: CanvasRenderingContext2D, sky: Sky) {
    if (!this.sheets.length) return;
    this.tintSheets(sky);
    this.drawSheet(ctx, this.sheets[0].tinted, this.sheets[0].rows, BACK, 1);
    const glare = this.glare.strength * pulse(this.glare.age);
    if (this.lit && glare > 0.01) {
      ctx.globalAlpha = Math.min(1, glare);
      ctx.drawImage(this.lit, 0, 0);
      ctx.globalAlpha = 1;
    }
    for (const b of this.bolts) this.drawBolt(ctx, b);
    this.drawRain(ctx, sky, false);
    this.drawFlakes(ctx, sky, false);
  }

  /** The snow lying on the ground, in front of the creatures but under their lights. */
  drawGround(ctx: CanvasRenderingContext2D, sky: Sky) {
    const { w, h, ch, dpr, bank } = this;
    const most = bank.reduce((a, b) => Math.max(a, b), 0);
    if (most < 1) return;
    const tint = css(snowColor(sky, 0));
    // It changes slowly, so it's only repainted now and then.
    if (!this.bankShape || this.bankAge > 0.3 || tint !== this.bankTint) this.paintBank(sky, Math.floor((h - most) / ch));
    this.bankTint = tint;
    if (this.bankShape) ctx.drawImage(this.bankShape, 0, this.bankTop * ch, w, this.bankShape.height / dpr);
  }

  private paintBank(sky: Sky, top: number) {
    const { w, h, cw, ch, dpr, bank } = this;
    const shape = (this.bankShape ??= document.createElement("canvas"));
    shape.width = Math.round(w * dpr);
    shape.height = Math.ceil((h - top * ch) * dpr);
    this.bankTop = top;
    this.bankAge = 0;
    const g = shape.getContext("2d");
    if (!g) return;
    g.setTransform(dpr, 0, 0, dpr, 0, -top * ch * dpr);
    g.font = this.font;
    g.textAlign = "center";
    g.textBaseline = "middle";
    const shades = [0, 1, 2, 3, 4, 5].map((n) => css(snowColor(sky, n / 5)));
    const marks = [0, 1, 2, 3, 4, 5].map((n) => css(mix(snowColor(sky, n / 5), snowColor(sky, 1.6), 0.55)));
    for (let c = 0; c < bank.length; c++) {
      const crest = h - bank[c];
      for (let r = Math.floor(crest / ch); r * ch < h; r++) {
        const edge = Math.max(crest, r * ch);
        const tall = (r + 1) * ch - edge;
        if (r < 0 || tall < 1.5) continue;
        const shade = Math.min(5, Math.floor(((r * ch - crest) / (0.055 * h)) * 5 + 0.6 * hash3(c, r, 5) + 0.2));
        g.fillStyle = shades[Math.max(0, shade)];
        g.fillRect(c * cw + 0.5, edge + 0.5, cw - 0.5, tall - 0.5);
        const pick = hash3(c, r, 31);
        if (tall < 0.8 * ch || pick < 0.35) continue;
        g.fillStyle = marks[Math.max(0, shade)];
        g.fillText(pick > 0.93 ? "*" : pick > 0.8 ? "+" : pick > 0.6 ? ":" : ".", (c + 0.5) * cw, (r + 0.5) * ch + 1);
      }
    }
  }

  private drawFlakes(ctx: CanvasRenderingContext2D, sky: Sky, near: boolean) {
    const { cw, ch, w, h } = this;
    const shown = smoothstep(0, 0.4, this.snow);
    if (shown > 0) {
      ctx.fillStyle = css(mix([255, 255, 255], [222, 232, 255], sky.dark));
      // The nearest few are bigger.
      const big = this.font.replace(/[\d.]+px/, (size) => Math.round(parseFloat(size) * 1.7) + "px");
      let large = false;
      for (const f of this.flakes) {
        if (f.z > 0.84 !== large) ctx.font = (large = !large) ? big : this.font;
        if (f.z > 0.5 !== near || f.x < 0 || f.x > w || f.y < 0 || f.y > h || f.age <= 0) continue;
        ctx.globalAlpha = shown * Math.min(1, f.age) * lerp(0.35, 1, f.z);
        // The near ones tumble.
        const turn = Math.floor(f.age * 1.6 + f.phase * 3) % 4;
        const glyph = f.z > 0.66 ? "*+**"[turn] : f.z > 0.33 ? "+·"[turn >> 1] : ".";
        ctx.fillText(glyph, (Math.floor(f.x / cw) + 0.5) * cw, (Math.floor(f.y / ch) + 0.5) * ch + 1);
      }
      ctx.font = this.font;
    }
    if (near) {
      ctx.fillStyle = css(snowColor(sky, 0));
      for (const l of this.clumps) {
        ctx.globalAlpha = 1;
        const [x, y] = [Math.floor(l.x / cw) * cw, Math.floor(l.y / ch) * ch];
        if (l.size > 7) ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);
        else ctx.fillText(l.size > 3 ? "*" : "·", x + cw / 2, y + ch / 2 + 1);
      }
      ctx.fillStyle = css(mix([255, 255, 255], [210, 222, 246], sky.dark));
      for (const p of this.steam) {
        ctx.globalAlpha = 0.6 * (1 - p.age / 1.1);
        ctx.fillText(p.age < 0.4 ? "~" : p.age < 0.8 ? "'" : ".", (Math.floor(p.x / cw) + 0.5) * cw, (Math.floor(p.y / ch) + 0.5) * ch + 1);
      }
    }
    ctx.globalAlpha = 1;
  }

  /** In front of them: the thinner clouds, the near rain, and the flash over everything. */
  drawFront(ctx: CanvasRenderingContext2D, sky: Sky, cell: Scene["cell"]) {
    if (!this.sheets.length) return;
    this.drawSheet(ctx, this.sheets[1].tinted, this.sheets[1].rows, FRONT, 0.6);
    this.drawRain(ctx, sky, true);
    this.drawFlakes(ctx, sky, true);
    this.drawSplashes(ctx, sky, cell);
    this.drawFlash(ctx, "lighter");
  }

  /** Brighten what's on a canvas by the flash. */
  drawFlash(ctx: CanvasRenderingContext2D, how: GlobalCompositeOperation) {
    if (this.flash < 0.02) return;
    ctx.globalCompositeOperation = how;
    ctx.fillStyle = css(BOLT, FLASH * this.flash);
    ctx.fillRect(0, 0, this.w, this.h);
    ctx.globalCompositeOperation = "source-over";
  }

  private rainColor(sky: Sky): RGB {
    return mix(mix(sky.ink, [78, 100, 140], 0.6), [190, 212, 246], sky.dark);
  }

  private drawRain(ctx: CanvasRenderingContext2D, sky: Sky, near: boolean) {
    const { cw, ch, w, h, slope } = this;
    const lean = slope > 0.24 ? "\\" : "|";
    ctx.fillStyle = css(mix(this.rainColor(sky), [240, 246, 255], this.flash));
    for (const d of this.drops) {
      if (d.z > 0.5 !== near || d.x < 0 || d.x > w || d.y < 0 || d.y > h) continue;
      const alpha = near ? 0.38 + 0.44 * (d.z - 0.5) * 2 : 0.18 + 0.4 * d.z;
      const long = d.z > 0.8 ? 3 : d.z > 0.3 ? 2 : 1;
      for (let n = 0; n < long; n++) {
        const y = d.y - n * ch;
        const x = d.x - n * ch * slope;
        ctx.globalAlpha = alpha * (1 - n / (long + 1));
        ctx.fillText(d.z > 0.3 ? lean : "'", (Math.floor(x / cw) + 0.5) * cw, (Math.floor(y / ch) + 0.5) * ch + 1);
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawSplashes(ctx: CanvasRenderingContext2D, sky: Sky, cell: Scene["cell"]) {
    const { cw, ch, cols, rows } = this;
    ctx.fillStyle = css(this.rainColor(sky));
    const put = (glyph: string, c: number, r: number) => {
      if (c >= 0 && c < cols && r >= 0 && r < rows && cell(r * cols + c) === 0) ctx.fillText(glyph, (c + 0.5) * cw, (r + 0.5) * ch + 1);
    };
    for (const s of this.splashes) {
      if (s.ring) {
        ctx.globalAlpha = 0.55 * (1 - s.age / 0.5);
        const n = Math.floor(s.age / 0.13);
        if (n === 0) put(".", s.c, s.r);
        else {
          put("(", s.c - n, s.r);
          put(")", s.c + n, s.r);
        }
      } else {
        ctx.globalAlpha = 0.85 * (1 - s.age / 0.3);
        const n = Math.floor(s.age / 0.08);
        if (n === 0) put(",", s.c, s.r);
        else {
          put("'", s.c - n, s.r - (n === 1 ? 1 : 0));
          put("'", s.c + n, s.r - (n === 1 ? 1 : 0));
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  private drawBolt(ctx: CanvasRenderingContext2D, b: Bolt) {
    const { cw, ch } = this;
    const a = pulse(b.age);
    // It reaches down from the clouds first, then flares.
    const reach = b.age / 0.05;
    for (const p of b.cells) {
      if (p.at > reach) continue;
      const x = p.c * cw;
      const y = p.r * ch;
      if (p.main && a > 0.04) {
        ctx.globalAlpha = Math.min(1, a * 1.15);
        ctx.fillStyle = "rgb(232,240,255)";
        ctx.fillRect(x + 1, y + 1, cw - 1, ch - 1);
        ctx.fillStyle = "rgb(96,128,226)";
      } else {
        ctx.globalAlpha = Math.max(p.main ? 0.5 * (1 - b.age) : 0, Math.min(1, a * 0.95));
        ctx.fillStyle = "rgb(206,220,255)";
      }
      ctx.fillText(p.glyph, x + cw / 2, y + ch / 2 + 1);
    }
    ctx.globalAlpha = 1;
  }
}

/** px/s the back and front clouds drift. */
const BACK = 16;
const FRONT = 30;

/** Fill `to` with the shape in `from`, in one colour. */
function dye(to: HTMLCanvasElement, from: HTMLCanvasElement, color: string) {
  const g = to.getContext("2d");
  if (!g || !from.width) return;
  g.globalCompositeOperation = "copy";
  g.drawImage(from, 0, 0);
  g.globalCompositeOperation = "source-in";
  g.fillStyle = color;
  g.fillRect(0, 0, to.width, to.height);
  g.globalCompositeOperation = "source-over";
}
