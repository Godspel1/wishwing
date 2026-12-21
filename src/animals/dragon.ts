/**
 * One long dragon, chasing its pearl.
 *
 * The body follows the head's own path exactly: the head leaves a trail of samples every few px, and
 * the spine is read back along it, with a ripple running down it that grows toward the tail. Each
 * sample also remembers how the dragon was banked there, so when it turns back on itself the roll
 * travels down its body behind the turn. The body is shaded as a tube: from where a cell falls across
 * it and how it's banked comes the angle around it, and from that its back, its scales or its belly.
 *
 * The pearl leads. It goes to the mouse pointer while that moves, and the dragon hunts it down and
 * circles it. Left alone it wanders off along a route of its own, and every so often leads the dragon
 * through the clock in a figure of eight: over the lower half of each loop it's in front of the
 * digits, over the upper half behind them (see Pen.front). It slips behind them while the user types.
 * A click on the sky and it turns on the spot that was clicked, breathing fire.
 */
import { SHARED_TUNING, type Animal, type Creature, type Flock, type Hoop } from "../flock";
import { ink, INK_BODY, INK_DARK, INK_LIT, INK_SCALE, INK_SHIMMER, type RGB } from "../ink";
import { angleDiff, clamp, frac, hash3, lerp, rand, smoothstep, TAU } from "../math";
import type { Pen, Pose } from "../renderer";

/** Proportions, as fractions of the head's length (its span). */
const GIRTH = 0.165;
const LENGTH = 10;
/** px between samples of the trail, and how many are kept. */
const STEP = 5;
const KEEP = 1024;
/** px between stops on a route. */
const STRIDE = 8;

interface Coat {
  flank: RGB;
  back: RGB;
  belly: RGB;
  mane: RGB;
}

/** The first dragon is vermilion; company (more Amount) comes in jade, then azure. */
const COATS: Coat[] = [
  { flank: [226, 58, 40], back: [150, 22, 34], belly: [250, 208, 136], mane: [250, 178, 54] },
  { flank: [34, 172, 128], back: [12, 98, 96], belly: [226, 232, 176], mane: [240, 196, 92] },
  { flank: [70, 112, 236], back: [36, 48, 150], belly: [204, 226, 250], mane: [176, 214, 255] },
];
const HORN: RGB = [240, 226, 196];
const FANG: RGB = [255, 251, 238];
const MOUTH: RGB = [96, 12, 26];
const EYE: RGB = [255, 236, 130];
const PEARL: RGB = [150, 226, 255];
const PEARL_GLOW_DARK: RGB = [110, 200, 255];
const PEARL_GLOW_LIGHT: RGB = [60, 140, 230];

/** Where the head has been, newest first, a sample every STEP px. */
class Trail {
  private x = new Float32Array(KEEP);
  private y = new Float32Array(KEEP);
  private bank = new Float32Array(KEEP);
  private front = new Float32Array(KEEP);
  private newest = 0;
  /** The head itself, and how far it is past the newest sample. */
  private now = { x: 0, y: 0, bank: 1, front: 0 };
  private past = 0;

  /** Start over at (x, y), as if it had come there in a straight line. */
  reset(x: number, y: number, heading: number, bank: number) {
    for (let i = 0; i < KEEP; i++) {
      const at = (KEEP - i) % KEEP;
      this.x[at] = x - Math.cos(heading) * i * STEP;
      this.y[at] = y - Math.sin(heading) * i * STEP;
      this.bank[at] = bank;
      this.front[at] = 0;
    }
    this.newest = 0;
    this.past = 0;
    this.now = { x, y, bank, front: 0 };
  }

  push(x: number, y: number, bank: number, front: number) {
    const n = this.now;
    n.x = x;
    n.y = y;
    n.bank = bank;
    n.front = front;
    for (;;) {
      const lx = this.x[this.newest];
      const ly = this.y[this.newest];
      const d = Math.hypot(x - lx, y - ly);
      this.past = d;
      if (!(d >= STEP)) return;
      this.newest = (this.newest + 1) % KEEP;
      this.x[this.newest] = lx + ((x - lx) / d) * STEP;
      this.y[this.newest] = ly + ((y - ly) / d) * STEP;
      this.bank[this.newest] = bank;
      this.front[this.newest] = front;
    }
  }

  /** The point s px behind the head. */
  at(s: number, out: { x: number; y: number; bank: number; front: number }) {
    const { x, y, bank, front, newest, now, past } = this;
    if (s <= past) {
      const k = past > 0 ? s / past : 0;
      out.x = lerp(now.x, x[newest], k);
      out.y = lerp(now.y, y[newest], k);
      out.bank = lerp(now.bank, bank[newest], k);
      out.front = lerp(now.front, front[newest], k);
      return;
    }
    const f = Math.min((s - past) / STEP, KEEP - 2);
    const a = (newest - Math.floor(f) + KEEP) % KEEP;
    const b = (a - 1 + KEEP) % KEEP;
    const k = frac(f);
    out.x = lerp(x[a], x[b], k);
    out.y = lerp(y[a], y[b], k);
    out.bank = lerp(bank[a], bank[b], k);
    out.front = lerp(front[a], front[b], k);
  }
}

/** A point on the way ahead; front marks where it passes in front of the clock. */
interface Stop {
  x: number;
  y: number;
  front: boolean;
}

interface Ember {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
}

interface Dragon extends Creature {
  coat: number;
  trail: Trail;
  /** Under way: the first flight waits a moment for the page to say where the clock is. */
  begun: boolean;
  /** The way ahead, the stop nearest the head, the one it steers for, and the direction the route ends in. */
  route: Stop[];
  near: number;
  ahead: number;
  end: number;
  /** The route leads through the clock; no more of that before weaveAt. */
  weaving: boolean;
  weaveAt: number;
  /** Turning, rad/s; pace, px/s. */
  spin: number;
  pace: number;
  /** Which way up: 1 back to its left (upright, flying right) → −1 back to its right (upright, flying left). */
  side: number;
  bank: number;
  /** 0 behind the page → 1 in front. */
  front: number;
  /** 1 while the user is typing: all of it slips behind the clock, wherever it was. */
  hush: number;
  jaw: number;
  /** Which way round it circles the pointer; 0 when it isn't. */
  orbit: number;
  pearlX: number;
  pearlY: number;
  /** What it's breathing fire at: gives up at until, breathing until blow. */
  prey: { x: number; y: number; until: number; blow: number } | null;
  embers: Ember[];
}

type Flock$ = Flock<Dragon>;

const DEFAULTS = {
  ...SHARED_TUNING,
  farthest: 1,
  detail: 1.7,
  grid: 0.75,
  shimmer: 0.22,
  sparkle: 0.05,
  trail: 1,
  trailFade: 0.9,
  chase: 1,
  weave: 1,
  length: 1,
  ripple: 1,
};

const tuningOf = (flock: Flock$) => flock.tuning as typeof DEFAULTS;

// ── finding the way ─────────────────────────────────────────────────

const routeEnd = (d: Dragon) => d.route[d.route.length - 1] ?? { x: d.x, y: d.y, front: false };

function clearRoute(d: Dragon) {
  d.route.length = 0;
  d.near = 0;
  d.ahead = 0;
  d.end = d.heading;
  d.weaving = false;
}

/** Add a smooth curve from the end of the route to (x, y), arriving in direction dir. */
function curveTo(d: Dragon, x: number, y: number, dir: number) {
  const a = routeEnd(d);
  const dist = Math.hypot(x - a.x, y - a.y);
  const m = dist * 1.1;
  const n = Math.max(2, Math.ceil((dist * 1.15) / STRIDE));
  const [ax, ay] = [Math.cos(d.end) * m, Math.sin(d.end) * m];
  const [bx, by] = [Math.cos(dir) * m, Math.sin(dir) * m];
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const t2 = t * t;
    const t3 = t2 * t;
    const h0 = 2 * t3 - 3 * t2 + 1;
    const h1 = t3 - 2 * t2 + t;
    const h2 = 3 * t2 - 2 * t3;
    const h3 = t3 - t2;
    d.route.push({ x: h0 * a.x + h1 * ax + h2 * x + h3 * bx, y: h0 * a.y + h1 * ay + h2 * y + h3 * by, front: false });
  }
  d.end = dir;
}

/** Wander on to somewhere else on the screen, without doubling back sharply. */
function roam(d: Dragon, flock: Flock$) {
  const { width: W, height: H } = flock;
  const a = routeEnd(d);
  const reach = 0.5 * Math.min(W, H);
  let best = { x: W / 2, y: H / 2 };
  let bestCost = Infinity;
  for (let i = 0; i < 12; i++) {
    const x = rand(0.1, 0.9) * W;
    const y = rand(0.14, 0.88) * H;
    const turn = Math.abs(angleDiff(d.end, Math.atan2(y - a.y, x - a.x)));
    const cost = Math.abs(Math.hypot(x - a.x, y - a.y) - reach) / reach + turn * 0.7;
    if (cost < bestCost) {
      bestCost = cost;
      best = { x, y };
    }
  }
  const straight = Math.atan2(best.y - a.y, best.x - a.x);
  curveTo(d, best.x, best.y, straight + rand(-0.9, 0.9));
}

/** Lead through the clock two or three times in a figure of eight. False if there's no room for that. */
function weave(d: Dragon, flock: Flock$, hoop: Hoop) {
  const cx = (hoop.x0 + hoop.x1) / 2;
  const cy = (hoop.y0 + hoop.y1) / 2;
  const half = (hoop.x1 - hoop.x0) / 2;
  const A = Math.min(half + 1.15 * d.span, cx - 0.3 * d.span, flock.width - cx - 0.3 * d.span);
  if (A < half + 0.5 * d.span) return false;
  const B = Math.min(0.54 * d.span, cy - 0.3 * d.span);
  if (B < 0.2 * d.span) return false;
  // Start from the side it's coming from.
  const m = routeEnd(d).x < cx ? 1 : -1;
  const until = (Math.random() < 0.3 ? 2 : 1) * Math.PI + 0.9;
  let first = true;
  for (let q = -0.9; q < until; ) {
    const x = cx + m * A * Math.sin(q);
    const y = cy - B * Math.sin(2 * q);
    const dx = m * A * Math.cos(q);
    const dy = -2 * B * Math.cos(2 * q);
    if (first) curveTo(d, x, y, Math.atan2(dy, dx));
    else d.route.push({ x, y, front: y > cy });
    first = false;
    d.end = Math.atan2(dy, dx);
    q += STRIDE / Math.max(20, Math.hypot(dx, dy));
  }
  d.weaving = true;
  return true;
}

/** Keep enough route ahead, and move the head's place on it along. */
function follow(d: Dragon, flock: Flock$) {
  const t = flock.time;
  const quiet = t < flock.quietUntil;
  // The user is typing (or the window changed): out of the clock.
  if (quiet && d.weaving) clearRoute(d);
  const hoop = flock.hoops[0];
  while (d.route.length - d.ahead < (3 * d.span) / STRIDE) {
    const free = hoop && !quiet && t >= d.weaveAt && tuningOf(flock).weave > 0 && !flock.creatures.some((o) => o !== d && o.weaving);
    if (free && weave(d, flock, hoop)) {
      d.weaveAt = t + rand(16, 34) / tuningOf(flock).weave;
      break;
    }
    d.weaving &&= d.route.slice(d.near).some((s) => s.front);
    roam(d, flock);
  }
  const off = (i: number) => Math.hypot(d.route[i].x - d.x, d.route[i].y - d.y);
  // Steer for the first stop half a head away, skipping any it has overshot (it could circle those for ever).
  const missed = (i: number) => off(i) < 1.2 * d.span && Math.cos(Math.atan2(d.route[i].y - d.y, d.route[i].x - d.x) - d.heading) < 0;
  while (d.ahead < d.route.length - 1 && (off(d.ahead) < 0.5 * d.span || missed(d.ahead))) d.ahead++;
  // Its place on the route is the nearest stop from the last one up to there.
  let near = Math.max(d.near, d.ahead - Math.ceil((1.5 * d.span) / STRIDE));
  for (let i = near + 1; i <= d.ahead; i++) if (off(i) <= off(near)) near = i;
  d.near = near;
  if (d.near > 200) {
    d.route.splice(0, 150);
    d.near -= 150;
    d.ahead -= 150;
  }
}

function fly(d: Dragon, flock: Flock$, dt: number) {
  const k = tuningOf(flock);
  const t = flock.time;
  const H = d.span;
  const cruise = flock.cruise(d);
  const p = flock.pointer;
  if (d.prey && t > d.prey.until) d.prey = null;
  const prey = d.prey;
  // Its interest outlasts the pointer's last move by a few seconds, longer the keener it is.
  const held = !prey && p.inside && !p.covered && k.chase > 0 && p.stir > 0.09 / k.chase;

  let want = d.heading;
  let pace = cruise;
  /** Tightest turn it may fly, px. */
  let tight = 0.45 * H;
  let front = 0;
  let jaw = 0.12 + 0.08 * Math.sin(t * 1.1 + d.id);
  let px: number;
  let py: number;

  if (prey) {
    clearRoute(d);
    const D = Math.hypot(prey.x - d.x, prey.y - d.y);
    // Right on top of it: fly on a little before turning round.
    if (D > 1.4 * H) want = Math.atan2(prey.y - d.y, prey.x - d.x);
    const aimed = Math.abs(angleDiff(d.heading, want)) < 0.35 && D > 1.4 * H;
    if (!prey.blow && aimed && D < 5 * H) {
      prey.blow = t + 1.3;
      prey.until = prey.blow;
      flock.calls.push({ x: prey.x, y: prey.y });
    }
    pace = prey.blow ? 0.45 * cruise : cruise * (1 + 1.2 * smoothstep(2 * H, 6 * H, D));
    jaw = prey.blow ? 1 : 0.4;
    px = d.x + Math.cos(d.heading + 0.5) * 1.6 * H;
    py = d.y + Math.sin(d.heading + 0.5) * 1.6 * H;
    if (prey.blow) breathe(d, D, dt);
  } else if (held) {
    clearRoute(d);
    px = p.x;
    py = p.y;
    const D = Math.hypot(d.pearlX - d.x, d.pearlY - d.y);
    const toward = Math.atan2(d.pearlY - d.y, d.pearlX - d.x);
    // Circle it once there, in and out so the coils spread instead of lying on top of each other.
    const ring = H * (1.35 + 0.4 * Math.sin(t * 0.83 + d.id));
    if (D < 2.2 * ring) {
      d.orbit ||= Math.sign(angleDiff(toward, d.heading)) || 1;
      want = toward + d.orbit * (Math.PI / 2) * (1 - clamp((D - ring) / ring, -0.5, 1));
    } else {
      d.orbit = 0;
      want = toward + 0.3 * Math.sin(t * 2.3) * smoothstep(2.2 * ring, 4 * ring, D);
    }
    pace = cruise * (1.15 + 1.3 * smoothstep(2 * H, 7 * H, D));
    tight = 0.6 * H;
    jaw = D < 2.4 * H ? 0.5 + 0.2 * Math.sin(t * 5) : 0.25;
  } else {
    d.orbit = 0;
    follow(d, flock);
    const aim = d.route[d.ahead];
    const lead = d.route[Math.min(d.route.length - 1, d.ahead + Math.round((0.9 * H) / STRIDE))];
    want = Math.atan2(aim.y - d.y, aim.x - d.x);
    front = d.route[d.near].front ? 1 : 0;
    px = lead.x;
    py = lead.y;
    // In at a good pace when the tab opens.
    pace = cruise * (1 + 0.9 * (1 - smoothstep(0.8, 3.5, t)));
  }

  const ease = 1 - Math.exp(-dt * (held ? 9 : 5));
  d.pearlX += (px - d.pearlX) * ease;
  d.pearlY += (py - d.pearlY) * ease;
  d.jaw += (jaw - d.jaw) * Math.min(1, dt * 7);

  d.pace += (pace - d.pace) * Math.min(1, dt * 2.5);
  const limit = d.pace / tight;
  const turn = clamp(angleDiff(d.heading, want) * 6, -limit, limit);
  d.spin += (turn - d.spin) * Math.min(1, dt * 12);
  d.heading = angleDiff(0, d.heading + d.spin * dt);
  d.vx = Math.cos(d.heading) * d.pace;
  d.vy = Math.sin(d.heading) * d.pace;
  d.x += d.vx * dt;
  d.y += d.vy * dt;

  // Roll upright after turning back; flying straight up or down it stays as it was.
  if (Math.abs(Math.cos(d.heading)) > 0.25) d.side = Math.sign(Math.cos(d.heading));
  const moved = d.pace * dt;
  d.bank += (d.side - d.bank) * Math.min(1, moved / (0.4 * H));
  d.hush += ((t < flock.quietUntil ? 1 : 0) - d.hush) * Math.min(1, dt * 5);
  d.front += (front - d.front) * Math.min(1, moved / (0.12 * H));
  d.trail.push(d.x, d.y, d.bank, d.front);
}

// ── fire ────────────────────────────────────────────────────────────

/** Embers out of its mouth, fast enough to reach D px. */
function breathe(d: Dragon, D: number, dt: number) {
  const H = d.span;
  for (let n = 170 * dt; n > 0; n--) {
    if (n < 1 && Math.random() > n) break;
    const a = d.heading + rand(-0.1, 0.1);
    const v = clamp(D, 3 * H, 5 * H) * rand(1.7, 2.7);
    d.embers.push({
      x: d.x + Math.cos(d.heading) * 0.55 * H,
      y: d.y + Math.sin(d.heading) * 0.55 * H,
      vx: Math.cos(a) * v, vy: Math.sin(a) * v, age: 0, life: rand(0.55, 1.15),
    });
  }
}

function burn(d: Dragon, H: number, dt: number) {
  if (!d.embers.length) return;
  const drag = Math.exp(-1.9 * dt);
  for (const e of d.embers) {
    e.age += dt;
    e.vx = e.vx * drag + rand(-1, 1) * 900 * Math.sqrt(dt) * 0.12;
    e.vy = e.vy * drag + rand(-1, 1) * 900 * Math.sqrt(dt) * 0.12 - 1.3 * H * dt;
    e.x += e.vx * dt;
    e.y += e.vy * dt;
  }
  d.embers = d.embers.filter((e) => e.age < e.life);
}

/** Heat per cell this frame. */
let heat = new Float32Array(0);
const FLAMES: [number, RGB][] = [[0.12, [150, 30, 20]], [0.4, [236, 84, 22]], [0.85, [255, 168, 46]], [1.5, [255, 240, 176]]];

function flame(h: number): RGB {
  for (let i = 1; i < FLAMES.length; i++) {
    const [h1, b] = FLAMES[i];
    if (h > h1 && i < FLAMES.length - 1) continue;
    const [h0, a] = FLAMES[i - 1];
    const q = clamp((h - h0) / (h1 - h0), 0, 1);
    return [lerp(a[0], b[0], q), lerp(a[1], b[1], q), lerp(a[2], b[2], q)];
  }
  return FLAMES[0][1];
}

/** Add the embers' heat up cell by cell, and draw it from dull red wisps to a white-hot core. */
function drawFire(d: Dragon, pen: Pen, flock: Flock$) {
  if (!d.embers.length) return;
  const { cols, rows, cw, ch } = pen;
  if (heat.length !== cols * rows) heat = new Float32Array(cols * rows);
  else heat.fill(0);
  let [c0, c1, r0, r1] = [cols, -1, rows, -1];
  for (const e of d.embers) {
    const q = e.age / e.life;
    const R = d.span * (0.06 + 0.26 * q);
    const a = 0.5 * (1 - q) ** 1.2;
    const [a0, a1] = [Math.max(0, Math.floor((e.x - R) / cw)), Math.min(cols - 1, Math.floor((e.x + R) / cw))];
    const [b0, b1] = [Math.max(0, Math.floor((e.y - R) / ch)), Math.min(rows - 1, Math.floor((e.y + R) / ch))];
    for (let r = b0; r <= b1; r++) {
      for (let c = a0; c <= a1; c++) {
        const off = Math.hypot((c + 0.5) * cw - e.x, (r + 0.5) * ch - e.y) / (R + 0.5 * cw);
        if (off < 1) heat[r * cols + c] += a * (1 - off * off);
      }
    }
    [c0, c1, r0, r1] = [Math.min(c0, a0), Math.max(c1, a1), Math.min(r0, b0), Math.max(r1, b1)];
  }
  const tick = Math.floor(pen.t * 15);
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const h = heat[r * cols + c] * (0.7 + 0.6 * hash3(c, r, tick));
      if (h < 0.12) continue;
      const [x, y] = [(c + 0.5) * cw, (r + 0.5) * ch];
      const color = flame(h);
      if (h < 0.34) {
        pen.dot(x, y, ".'^~"[Math.floor(hash3(c, r, tick + 9) * 4)], color, 1);
        continue;
      }
      const glyph = h > 1.4 ? "@" : h > 0.9 ? "#" : h > 0.6 ? "*" : "^";
      pen.spot(x, y, glyph, flame(h * 1.6 + 0.3), [color[0] * 0.82, color[1] * 0.72, color[2] * 0.66], 1);
    }
  }
  // A few of the embers light up what's around.
  const every = Math.max(1, Math.floor(d.embers.length / 5));
  for (let i = Math.floor(every / 2); i < d.embers.length; i += every) {
    const e = d.embers[i];
    pen.glow(e.x, e.y, 0.95 * d.span, [255, 128, 40], [255, 170, 80], 0.3 * (1 - e.age / e.life));
  }
  // And a dozen say where it's hot.
  for (let i = 0; i < d.embers.length; i += Math.max(1, Math.floor(d.embers.length / 12))) {
    const e = d.embers[i];
    flock.heat.push({ x: e.x, y: e.y, r: 0.42 * d.span, a: 1 - e.age / e.life });
  }
}

// ── the body ────────────────────────────────────────────────────────

/** The spine this frame: position, direction (toward the head), radius, bank, front. Refilled per dragon. */
const MOST = 420;
const X = new Float32Array(MOST);
const Y = new Float32Array(MOST);
const TX = new Float32Array(MOST);
const TY = new Float32Array(MOST);
const W = new Float32Array(MOST);
const B = new Float32Array(MOST);
const F = new Float32Array(MOST);
let count = 0;
let gap = 0;
let long = 0;

function tangents() {
  for (let i = 0; i < count; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(count - 1, i + 1);
    const dx = X[a] - X[b];
    const dy = Y[a] - Y[b];
    const n = Math.hypot(dx, dy) || 1;
    TX[i] = dx / n;
    TY[i] = dy / n;
  }
}

/** Lay the spine along the trail behind the head, rippling. */
function lay(d: Dragon, k: typeof DEFAULTS, t: number) {
  const H = d.span;
  const R = GIRTH * H;
  long = Math.min(LENGTH * H * k.length, (KEEP - 4) * STEP);
  gap = Math.max(0.34 * R, long / (MOST - 2));
  count = Math.min(MOST, Math.ceil(long / gap) + 1);
  const at = { x: 0, y: 0, bank: 1, front: 0 };
  for (let i = 0; i < count; i++) {
    d.trail.at(i * gap, at);
    X[i] = at.x;
    Y[i] = at.y;
    B[i] = at.bank;
    F[i] = at.front * (1 - d.hush);
    const f = i / (count - 1);
    // A slim neck, full through the chest, thinning to the tail.
    W[i] = R * (0.74 + 0.26 * smoothstep(0, 0.16, f)) * (1 - 0.84 * smoothstep(0.4, 0.95, f));
  }
  tangents();
  for (let i = 0; i < count; i++) {
    const f = i / (count - 1);
    const s = i * gap;
    const off = 0.15 * H * k.ripple * smoothstep(0.02, 0.4, f) * (1 + 0.5 * f) * Math.sin((s / (1.9 * H)) * TAU - t * 3.1);
    X[i] += -TY[i] * off;
    Y[i] += TX[i] * off;
  }
  tangents();
}

const tint = (pen: Pen, c: RGB, k: number, kind = INK_SCALE, glyphs: string | null = null) =>
  ink(pen.ink, c[0] * k, c[1] * k, c[2] * k, kind, glyphs);

/** Draw spine points i0..i1 as part of one tube with everything around them. */
function drawBody(d: Dragon, pen: Pen, i0: number, i1: number) {
  const H = d.span;
  const R = GIRTH * H;
  const coat = COATS[d.coat];
  const { cw, ch } = pen;
  const mid = (i0 + i1) >> 1;
  const thin = cw * 0.5;
  /** The spine point nearest to a place, among those from a to b. */
  const nearest = (px: number, py: number, a: number, b: number) => {
    let at = a;
    let best = Infinity;
    for (let i = a; i <= b; i++) {
      const q = (px - X[i]) ** 2 + (py - Y[i]) ** 2;
      if (q < best) {
        best = q;
        at = i;
      }
    }
    return at;
  };
  // Each cell belongs to the stretch of body nearest to its middle, and only that stretch draws it.
  const lo = Math.max(0, i0 - 4);
  const hi = Math.min(count - 1, i1 + 4);
  let owner = lo;
  const half = Math.hypot(cw, ch) / 2;
  const cell = (px: number, py: number) => {
    owner = nearest(px, py, lo, hi);
    if (owner < i0 || owner > i1) return 0;
    const off = Math.sqrt((px - X[owner]) ** 2 + (py - Y[owner]) ** 2);
    // As far out as the mane, the fins and the tail's hair reach.
    if (off > Math.max(W[owner], thin) + (owner * gap < fur || owner > count * 0.88 ? 1.4 : 1) * R + half) return 0;
    return off < W[owner] - half - gap * 0.2 ? 2 : 1;
  };
  const fur = 1.15 * H;
  const t = pen.t;
  const pose: Pose = { x: X[mid], y: Y[mid], heading: 0, span: H, depth: d.depth, id: d.id, vanish: d.vanish };
  const reach = ((i1 - i0) * gap * 0.5 + W[mid] + (mid * gap < fur ? 1.25 : 0.8) * R) / H;
  pen.front = F[mid];

  pen.shape(pose, reach, (_u, _v, px, py) => {
    const j = nearest(px, py, Math.max(0, owner - 2), Math.min(count - 1, owner + 2));
    const dx = px - X[j];
    const dy = py - Y[j];
    const along = dx * TX[j] + dy * TY[j];
    if (j === 0 && along > gap) return false;
    if (j === count - 1 && along < -gap) return false;
    /** Across the body: + to its right. */
    const lat = dy * TX[j] - dx * TY[j];
    const s = j * gap - along;
    const f = s / long;
    const bank = B[j];
    /** Toward its back. */
    const h = bank >= 0 ? -lat : lat;
    pen.ink.au = s / H;
    pen.ink.av = lat / H;

    // The tail ends in a flame of hair.
    if (f > 0.9) {
      const g = (f - 0.9) / 0.1;
      const half = 1.35 * R * Math.sin(Math.PI * Math.min(1, g) ** 0.7) * (0.75 + 0.25 * Math.sin(s * 0.4 + lat * 0.5));
      if (Math.abs(lat) <= Math.max(half, W[j], thin)) return tint(pen, coat.mane, 0.72 + 0.4 * frac(lat / (0.4 * R) + g), INK_SCALE, "~=-");
      return false;
    }

    const r = Math.max(W[j], thin);
    if (Math.abs(lat) > r) {
      const over = Math.abs(lat) - r;
      if (s < fur) {
        // The mane: tufts swept back from the head.
        const tuft = 0.5 + 0.5 * Math.sin(s / (0.045 * H) + 2.4 * Math.sin(t * 2.1 - s / (0.3 * H)));
        if (over < R * 1.05 * (1 - s / fur) ** 0.6 * (0.35 + 0.65 * tuft) * (h > 0 ? 1 : 0.6)) return tint(pen, coat.mane, 0.62 + 0.45 * tuft, INK_SCALE, "/\\~");
      }
      // Fins along its back, each rising toward the tail.
      const fin = frac(s / (1.7 * R));
      if (h > 0 && Math.abs(bank) > 0.3 && over < R * 0.95 * Math.abs(bank) * (0.1 + 0.9 * fin) * (1 - 0.7 * f)) return tint(pen, coat.mane, 0.66 + 0.4 * fin, INK_SCALE, "^/");
      return false;
    }

    // Around the tube: 0 along its back, π along its belly.
    const across = Math.asin(clamp(lat / r, -1, 1));
    const round = Math.abs(across + (bank * Math.PI) / 2);
    const lift = Math.sin(across);
    const light = 0.5 + 0.62 * Math.max(0, 0.25 * lift * TY[j] - 0.72 * lift * TX[j] + 0.66 * Math.cos(across));
    if (s < fur * 0.55 && frac(s / (0.16 * H) + 0.5 * Math.sin(across * 3)) < 0.62 * (1 - s / (fur * 0.6))) return tint(pen, coat.mane, light * 1.05, INK_SCALE, "/\\~");
    if (round < 0.3) return tint(pen, coat.mane, light * 0.95, INK_SCALE, "^");
    if (round > 2) {
      // Belly plates.
      const plate = frac(s / (0.62 * R));
      return plate < 0.3 ? tint(pen, coat.belly, 0.3 + 0.45 * light, INK_DARK, "=") : tint(pen, coat.belly, 0.45 + 0.6 * light, INK_SCALE, "-=");
    }
    // Scales, each row offset from the last, darker toward the back.
    const scale = frac(s / (0.8 * R) + 0.5 * (Math.floor(round / 0.46) & 1));
    const deep = smoothstep(1.3, 0.3, round);
    const shade = light * (0.88 + 0.26 * scale);
    return ink(pen.ink, lerp(coat.flank[0], coat.back[0], deep) * shade, lerp(coat.flank[1], coat.back[1], deep) * shade,
      lerp(coat.flank[2], coat.back[2], deep) * shade, scale < 0.25 ? INK_DARK : INK_SHIMMER, scale < 0.25 ? "(<" : null);
  }, { tilt: t * 0.6, cell });
}

/** A tapering limb from (x0, y0) to (x1, y1), px. */
function limb(d: Dragon, pen: Pen, x0: number, y0: number, w0: number, x1: number, y1: number, w1: number, color: RGB, light: number) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const n = dx * dx + dy * dy || 1;
  const thin = pen.cw * 0.5;
  const pose: Pose = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, heading: 0, span: d.span, depth: d.depth, id: d.id + 7, vanish: d.vanish };
  pen.shape(pose, (Math.sqrt(n) / 2 + Math.max(w0, thin)) / d.span, (_u, _v, px, py) => {
    const q = clamp(((px - x0) * dx + (py - y0) * dy) / n, 0, 1);
    const off = Math.sqrt((px - x0 - dx * q) ** 2 + (py - y0 - dy * q) ** 2);
    const w = Math.max(thin, lerp(w0, w1, q));
    return off <= w && tint(pen, color, light * (1.05 - 0.35 * (off / w)));
  });
}

/** One leg from spine point i, paddling; the far one of a pair is darker and drawn first. */
function drawLeg(d: Dragon, pen: Pen, i: number, phase: number, far: boolean) {
  const H = d.span;
  const coat = COATS[d.coat];
  const [tx, ty] = [TX[i], TY[i]];
  // Down, as the dragon sees it: away from its back.
  const down = B[i] >= 0 ? 1 : -1;
  const [bx, by] = [-ty * down, tx * down];
  const swing = Math.sin(pen.t * 3.4 + phase);
  const light = far ? 0.55 : 0.95;
  const shift = far ? 0.13 * H : 0;
  const x0 = X[i] + bx * W[i] * 0.45 + tx * shift;
  const y0 = Y[i] + by * W[i] * 0.45 + ty * shift;
  const x1 = x0 + H * (0.22 * bx + (-0.15 + 0.07 * swing) * tx);
  const y1 = y0 + H * (0.22 * by + (-0.15 + 0.07 * swing) * ty);
  const x2 = x1 + H * (0.15 * bx + (0.15 + 0.1 * swing) * tx);
  const y2 = y1 + H * (0.15 * by + (0.15 + 0.1 * swing) * ty);
  pen.front = F[i];
  limb(d, pen, x0, y0, 0.1 * H, x1, y1, 0.062 * H, coat.flank, light);
  limb(d, pen, x1, y1, 0.058 * H, x2, y2, 0.045 * H, coat.flank, light * 0.92);
  for (const a of [-0.7, 0, 0.7]) {
    const c = Math.cos(a) * 0.15 * H;
    const e = Math.sin(a) * 0.15 * H;
    pen.line(x2, y2, x2 + tx * c + bx * (e + 0.03 * H), y2 + ty * c + by * (e + 0.03 * H), coat.mane, d.depth);
  }
}

// ── the head ────────────────────────────────────────────────────────

/** Within a limb tapering from (x0, y0, r0) to (x1, y1, r1)? In head coordinates. */
function within(u: number, w: number, x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const q = clamp(((u - x0) * dx + (w - y0) * dy) / (dx * dx + dy * dy), 0, 1);
  const ex = u - x0 - dx * q;
  const ey = w - y0 - dy * q;
  const r = r0 + (r1 - r0) * q;
  return ex * ex + ey * ey <= r * r;
}

function drawHead(d: Dragon, pen: Pen) {
  const H = d.span;
  const coat = COATS[d.coat];
  const flip = d.bank >= 0 ? 1 : -1;
  const tall = flip * Math.max(0.72, Math.abs(d.bank));
  const jaw = d.jaw;
  const pose: Pose = { x: d.x, y: d.y, heading: d.heading, span: H, depth: d.depth, id: d.id, vanish: d.vanish };
  const thin = (pen.cw * 0.5) / H;
  const horn = Math.max(0.034, thin);
  const hot = d.prey?.blow ? 1 : 0;
  pen.front = d.front * (1 - d.hush);

  // Whiskers, streaming back from the nose and lagging behind its turns.
  const a = { x: 0, y: 0 };
  const b = { x: 0, y: 0 };
  for (const up of [1, -1]) {
    pen.toWorld(pose, 0.56, -0.02 * tall, a);
    for (let i = 1; i <= 9; i++) {
      const q = i / 9;
      const u = 0.56 + 0.2 * Math.sin(q * 2.9) - 0.95 * q * q;
      const w = up * 0.5 * Math.sin(q * 1.8) + 0.12 * q * Math.sin(q * 6 - pen.t * 4 + up);
      const bend = -d.spin * 0.14 * q * q;
      pen.toWorld(pose, u * Math.cos(bend) + w * tall * Math.sin(bend), -w * tall * Math.cos(bend) + u * Math.sin(bend), b);
      pen.line(a.x, a.y, b.x, b.y, coat.mane, d.depth);
      a.x = b.x;
      a.y = b.y;
    }
  }

  const drop = 0.17 + 0.21 * jaw;
  /** Outside the box around the horns, jaw, beard and tufts. */
  const [hc, hs] = [Math.cos(d.heading), Math.sin(d.heading)];
  const edge = Math.hypot(pen.cw, pen.ch) / 2 / H;
  const cell = (px: number, py: number) => {
    const u = ((px - d.x) * hc + (py - d.y) * hs) / H;
    const w = -(((py - d.y) * hc - (px - d.x) * hs) / H) / tall;
    const m = edge * 1.4;
    if (u > 0.64 + m || u < -0.78 - m || w > 0.65 + m || w < -0.76 - m) return 0;
    // Over the head only its horns; under it only the beard and tufts.
    return (w > 0.3 + m && u > 0.05 + m) || (w < -0.46 - m && u < 0.05 - m) || (w > 0.24 + m && w < 0.32 - m && u < -0.5) ? 0 : 1;
  };
  pen.shape(pose, 0.95, (u, v) => {
    const w = -v / tall;
    // Horns, swept back, with one tine each.
    if (within(u, w, -0.05, 0.22, horn * 1.5, -0.32, 0.42, horn * 1.1) || within(u, w, -0.32, 0.42, horn * 1.1, -0.74, 0.43, horn * 0.7) || within(u, w, -0.28, 0.39, horn, -0.44, 0.62, horn * 0.7)) {
      return tint(pen, HORN, 0.72 + 0.6 * (w - 0.1), INK_BODY, "=");
    }
    // The brow, and a curl over the nose.
    if (within(u, w, -0.02, 0.25, 0.055, 0.27, 0.19, 0.045) || within(u, w, 0.47, 0.16, 0.035, 0.56, 0.17, 0.055)) return tint(pen, coat.mane, 1, INK_SCALE, "^");
    // Fangs, over the lips.
    if (within(u, w, 0.5, -0.05, 0.036, 0.485, -0.17, 0.02) || within(u, w, 0.34, -0.06, 0.026, 0.33, -0.12, 0.016) || (jaw > 0.3 && within(u, w, 0.41, -drop, 0.03, 0.42, -drop + 0.12, 0.018))) return tint(pen, FANG, 1, INK_BODY, "v");
    if ((u / 0.27) ** 2 + ((w - 0.05) / 0.23) ** 2 < 1 || within(u, w, 0.12, 0.06, 0.15, 0.52, 0.06, 0.105)) {
      // The eye's dark socket, then pale lips along the edge of the mouth.
      if (Math.hypot(u - 0.17, (w - 0.1) * 0.9) < 0.075) return tint(pen, coat.back, 0.45, INK_DARK);
      if (u > 0.12 && w < -0.015) return tint(pen, coat.belly, 0.92);
      const top = smoothstep(-0.12, 0.2, w);
      const k = 0.66 + 0.5 * top;
      return ink(pen.ink, coat.flank[0] * k, coat.flank[1] * k, coat.flank[2] * k, INK_SHIMMER);
    }
    // Lower jaw, then the open mouth above it.
    if (within(u, w, -0.03, -0.1, 0.1, 0.44, -drop, 0.052)) return tint(pen, w < -0.12 - drop * 0.4 * u ? coat.belly : coat.flank, 0.85);
    if (u > 0.02 && u < 0.47 && w < 0 && w > -0.1 - (drop - 0.1) * (u / 0.44)) return hot ? tint(pen, [255, 170, 60], 1.2, INK_LIT) : tint(pen, MOUTH, 1, INK_DARK);
    // Beard, and cheek tufts sweeping back over the neck.
    const sway = 0.04 * Math.sin(pen.t * 3.3 + u * 6);
    if (within(u, w, 0.32, -drop - 0.04, 0.055, 0.12, -drop - 0.3 + sway, 0.02) || within(u, w, -0.06, -0.12, 0.09, -0.4, -0.34 + sway, 0.025) ||
        within(u, w, -0.12, -0.02, 0.1, -0.56, -0.12 + sway, 0.03) || within(u, w, -0.14, 0.12, 0.09, -0.58, 0.14 + sway, 0.03)) {
      return tint(pen, coat.mane, 0.7 + 0.5 * frac(w / 0.13), INK_SCALE, "/~");
    }
    return false;
  }, { cell });

  pen.toWorld(pose, 0.18, -0.1 * tall, a);
  pen.spot(a.x, a.y, "@", [60, 10, 10], EYE, d.depth, pen.fogFor(d.depth, d.vanish));
  if (d.vanish < 0.5) pen.glow(a.x, a.y, 0.13 * H, [255, 210, 90], EYE, 0.45 * pen.dark);
  pen.toWorld(pose, 0.56, -0.08 * tall, a);
  pen.spot(a.x, a.y, "o", [40, 8, 14], coat.back, d.depth, pen.fogFor(d.depth, d.vanish));
}

function drawPearl(d: Dragon, pen: Pen) {
  const r = 0.1 * d.span;
  const beat = 0.85 + 0.15 * Math.sin(pen.t * 2.7);
  pen.front = 0;
  pen.shape({ x: d.pearlX, y: d.pearlY, heading: 0, span: d.span, depth: 1, id: 3, vanish: d.vanish }, 0.14, (u, v) => {
    const q = (u * u + v * v) / 0.0121;
    return q < 1 && tint(pen, PEARL, 1.5 - 0.5 * q, INK_LIT, "*o");
  });
  const c = pen.dark;
  const glow: RGB = [lerp(PEARL_GLOW_LIGHT[0], PEARL_GLOW_DARK[0], c), lerp(PEARL_GLOW_LIGHT[1], PEARL_GLOW_DARK[1], c), lerp(PEARL_GLOW_LIGHT[2], PEARL_GLOW_DARK[2], c)];
  pen.glow(d.pearlX, d.pearlY, r * 6.5 * beat, glow, [236, 250, 255], (0.35 + 0.3 * c) * (1 - d.vanish));
}

export const dragon: Animal<Dragon> = {
  key: "dragon",
  label: "Dragon",
  swatch: [226, 58, 40],
  defaults: DEFAULTS,
  hide: ["corner", "direction", "sway", "spread", "farthest", "farBias", "grip", "separation", "avoid", "fog"],
  controls: [
    ["Dragon", [
      { key: "chase", label: "Chase", min: 0, max: 3, step: 0.05, hint: "How long it keeps after the mouse pointer once that stops moving. 0 ignores it." },
      { key: "weave", label: "Weave", min: 0, max: 3, step: 0.05, hint: "How often it winds through the clock. 0 never." },
      { key: "length", label: "Length", min: 0.4, max: 2, step: 0.05, hint: "How long its body is." },
      { key: "ripple", label: "Ripple", min: 0, max: 2, step: 0.05, hint: "How much its body ripples as it flies." },
    ]],
  ],
  area: 1_000_000,
  crowd: 1,
  max: 3,
  scale: 0.74,
  speed: 215,
  trail: { light: [214, 140, 40], dark: [255, 190, 90] },

  create(c, flock) {
    // A coat nobody else is wearing.
    const worn = COATS.map((_, i) => flock.creatures.filter((o) => o.coat === i && !o.leaving).length);
    return {
      ...c, coat: worn.indexOf(Math.min(...worn)), trail: new Trail(), begun: false, route: [], near: 0, ahead: 0, end: 0,
      weaving: false, weaveAt: 0, spin: 0, pace: 0, side: 1, bank: 1, front: 0, hush: 0, jaw: 0, orbit: 0, pearlX: 0, pearlY: 0, prey: null, embers: [],
    };
  },

  /** From off screen, left or right, pearl first. */
  enter(d, flock) {
    const from = Math.random() < 0.5 ? 1 : -1;
    d.x = from > 0 ? -0.7 * d.span : flock.width + 0.7 * d.span;
    d.y = flock.height * rand(0.25, 0.6);
    d.heading = from > 0 ? 0 : Math.PI;
    d.side = from;
    d.bank = from;
    d.pace = flock.cruise(d);
    d.pearlX = d.x + from * 1.4 * d.span;
    d.pearlY = d.y;
    d.trail.reset(d.x, d.y, d.heading, d.bank);
    clearRoute(d);
  },

  update(d, flock, dt) {
    if (!d.begun) {
      // Wait for the page to say where the clock is, but not for long.
      if (!flock.still && !flock.hoops.length && flock.time < 0.15) return;
      d.begun = true;
      // Only one frame to show: have it all on screen by then.
      if (flock.still) for (let i = 0; i < 600; i++) fly(d, flock, dt);
    }
    fly(d, flock, dt);
    burn(d, d.span, dt);
  },

  /** A click: the nearest dragon turns on it. */
  tap(x, y, flock) {
    let pick: Dragon | null = null;
    for (const d of flock.creatures) {
      if (!d.leaving && (!pick || Math.hypot(d.x - x, d.y - y) < Math.hypot(pick.x - x, pick.y - y))) pick = d;
    }
    if (pick) pick.prey = { x, y, until: flock.time + 4, blow: 0 };
  },

  draw(d, pen, flock) {
    if (d.vanish >= 0.99) return;
    lay(d, tuningOf(flock), pen.t);
    const legs = [Math.round(count * 0.2), Math.round(count * 0.52)];
    legs.forEach((i, n) => drawLeg(d, pen, i, n * 2 + Math.PI, true));
    // Tail to head, so nearer the head lies over what it crosses; what's in front of the page last.
    const CHUNK = 3;
    for (const front of [false, true]) {
      for (let i1 = count - 1; i1 >= 0; i1 -= CHUNK) {
        const i0 = Math.max(0, i1 - CHUNK + 1);
        if (F[(i0 + i1) >> 1] > 0.02 === front) drawBody(d, pen, i0, i1);
      }
    }
    legs.forEach((i, n) => drawLeg(d, pen, i, n * 2, false));
    drawHead(d, pen);
    drawPearl(d, pen);
    drawFire(d, pen, flock);
    // Gold dust off its back.
    for (let i = 4; i < count * 0.9; i += 11) pen.shed(X[i], Y[i], 0.035 * (1 - d.vanish));
    pen.front = 0;
  },
};
