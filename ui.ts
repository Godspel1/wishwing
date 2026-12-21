/**
 * Page chrome shared by every scene: greeting, clock, landing ledges, and segmented choices.
 * The search box lives in search.ts, the shortcut pills in shortcuts.ts.
 */

const NAME_KEY = "wishless-tab:user-name";

/**
 * A greeting by the local time: "Good morning" … "Still up?" after 10pm, with the user's name
 * once they've set one ("Good morning, Sam").
 */
export function greetingFor(name: string, date = new Date()) {
  const h = date.getHours();
  const to = name ? `, ${name}` : "";
  if (h >= 5 && h < 12) return `Good morning${to}`;
  if (h >= 12 && h < 17) return `Good afternoon${to}`;
  if (h >= 17 && h < 22) return `Good evening${to}`;
  return `Still up${to}?`;
}

let activeGreetingName = "";

/** The name the user set, or "" for none. */
export function getGreetingName(): string {
  try {
    return localStorage.getItem(NAME_KEY)?.trim() ?? "";
  } catch {
    return "";
  }
}

/** Set (or, with "", clear) the name in the greeting. */
export function setGreetingName(name: string) {
  activeGreetingName = name.trim();
  try {
    if (activeGreetingName) localStorage.setItem(NAME_KEY, activeGreetingName);
    else localStorage.removeItem(NAME_KEY);
  } catch {}
  const el = document.querySelector<HTMLElement>(".greeting");
  if (el) el.textContent = greetingFor(activeGreetingName);
}

/** Greet by the time of day, and keep it current if the page stays open. Click it to set a name. */
export function mountGreeting() {
  const el = document.querySelector<HTMLElement>(".greeting");
  if (!el) return;
  activeGreetingName = getGreetingName();

  const update = () => (el.textContent = greetingFor(activeGreetingName));
  update();
  setInterval(update, 60_000);

  el.style.cursor = "pointer";
  el.title = "Click to set your name";
  el.addEventListener("click", () => {
    const next = window.prompt("What should I call you? (Leave empty for no name.)", activeGreetingName);
    if (next === null) return;
    setGreetingName(next);
    // Keep the drawer's name field in step.
    const field = document.querySelector<HTMLInputElement>(".tweaks-name-input");
    if (field) field.value = next.trim();
  });
}

/** A light on the page this frame (a firefly), in client px: see AnimalEngine.onLights. */
export interface PageLight {
  x: number;
  y: number;
  r: number;
  a: number;
  color: readonly number[];
}

/**
 * Light from fireflies near the search box catches its rim: a thin warm line along the edge closest
 * to each light, brightest when one sits right on it. Returns the handler to give onLights.
 */
export function rimLight(box: HTMLElement) {
  const rim = document.createElement("div");
  rim.className = "composer-rim";
  rim.setAttribute("aria-hidden", "true");
  box.append(rim);
  let shown = "";

  return (lights: readonly PageLight[]) => {
    let css = "";
    if (lights.length) {
      const b = box.getBoundingClientRect();
      const near: { l: PageLight; s: number }[] = [];
      for (const l of lights) {
        // How far the light is from the edge, from outside or (through the glass) from inside.
        const dx = Math.max(b.left - l.x, 0, l.x - b.right);
        const dy = Math.max(b.top - l.y, 0, l.y - b.bottom);
        const d = dx || dy ? Math.hypot(dx, dy) : Math.min(l.x - b.left, b.right - l.x, l.y - b.top, b.bottom - l.y);
        const reach = 24 + l.r;
        if (d < reach) near.push({ l, s: l.a * (1 - d / reach) ** 2 });
      }
      css = near
        .filter((n) => n.s > 0.02)
        .sort((p, q) => q.s - p.s)
        .slice(0, 4)
        .map(({ l, s }) => {
          const [r, g, bl] = l.color.map(Math.round);
          const size = Math.round(40 + l.r * 2.5);
          return `radial-gradient(circle ${size}px at ${Math.round(l.x - b.left)}px ${Math.round(l.y - b.top)}px, ` +
            `rgba(${r},${g},${bl},${Math.min(1, s * 1.8).toFixed(2)}), rgba(${r},${g},${bl},0))`;
        })
        .join(", ");
    }
    if (css !== shown) {
      shown = css;
      rim.style.background = css;
    }
  };
}

/** Big clock above the greeting, in the system's own 12/24-hour style, plus today's date. */
export function mountClock() {
  const timeEl = document.querySelector<HTMLTimeElement>(".clock-time");
  const dateEl = document.querySelector<HTMLElement>(".clock-date");
  if (!timeEl) return;

  const timeFormat = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
  const dateFormat = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });
  let shown = "";

  const update = () => {
    const now = new Date();
    const parts = timeFormat.formatToParts(now);
    const key = parts.map((p) => p.value).join("");
    if (key === shown) return;
    shown = key;

    const nodes: Node[] = [];
    for (const p of parts) {
      if (p.type === "hour" || p.type === "minute") {
        nodes.push(document.createTextNode(p.value));
      } else if (p.type === "dayPeriod") {
        const span = document.createElement("span");
        span.className = "period";
        span.textContent = p.value;
        nodes.push(span);
      } else if (p.value.trim() === ":" || p.value.trim() === ".") {
        const span = document.createElement("span");
        span.className = "sep";
        span.textContent = p.value.trim();
        nodes.push(span);
      }
    }
    timeEl.replaceChildren(...nodes);
    timeEl.dateTime = now.toISOString();
    if (dateEl) dateEl.textContent = dateFormat.format(now);
  };

  update();
  setInterval(update, 1000);
}

/** A ledge creatures can land on (client px); the engine's Perch. */
export interface Ledge {
  id: string;
  x0: number;
  x1: number;
  y: number;
  keepOut?: [number, number][];
}

let metrics: CanvasRenderingContext2D | null = null;

/** The clock's digits themselves, not the line box (line-height 1 leaves room above the glyphs) or am/pm. */
function clockDigits() {
  const time = document.querySelector<HTMLElement>(".clock-time");
  if (!time?.textContent) return null;
  metrics ??= document.createElement("canvas").getContext("2d");
  const r = time.getBoundingClientRect();
  const cs = getComputedStyle(time);
  let { top, bottom } = r;
  if (metrics) {
    metrics.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const m = metrics.measureText("0123456789");
    bottom = r.top + (r.height - (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent)) / 2 + m.fontBoundingBoxAscent;
    top = bottom - m.actualBoundingBoxAscent;
  }
  const period = time.querySelector<HTMLElement>(".period")?.getBoundingClientRect();
  return { left: r.left, right: period && period.width ? period.left - 4 : r.right, top, bottom };
}

/** What the dragon may fly through (client px): the clock's digits. */
export function measureHoops() {
  const d = clockDigits();
  return d ? [{ id: "clock", x0: d.left, y0: d.top, x1: d.right, y1: d.bottom }] : [];
}

/**
 * Where butterflies may land: the top edge of the search box (except under the greeting and clock,
 * whose text would cover them) and the top of the clock's digits.
 */
export function measureLedges(): Ledge[] {
  const ledges: Ledge[] = [];
  const composer = document.querySelector<HTMLElement>(".composer");
  const time = document.querySelector<HTMLElement>(".clock-time");
  const greeting = document.querySelector<HTMLElement>(".greeting");

  const above: [number, number][] = [];
  for (const el of [time, greeting]) {
    const r = el?.getBoundingClientRect();
    if (r && r.width) above.push([r.left - 12, r.right + 12]);
  }

  if (composer) {
    const r = composer.getBoundingClientRect();
    const radius = parseFloat(getComputedStyle(composer).borderTopLeftRadius) || 0;
    ledges.push({ id: "composer", x0: r.left + radius, x1: r.right - radius, y: r.top, keepOut: above });
  }

  const d = clockDigits();
  if (d) ledges.push({ id: "clock", x0: d.left, x1: d.right, y: d.top - 6 });
  return ledges;
}

/** Something snow can lie on (client px): the outline of its top, one height per px across. */
export interface Shelf {
  id: string;
  x: number;
  tops: Float32Array;
  /** How deep snow gets on it, px. */
  deep: number;
  /** How visible it is: shortcuts that don't match what's typed fade. */
  fade: number;
}

/** The top edge of one character, down from the baseline, px by px across a box this wide around its middle. */
const outlines = new Map<string, Float32Array>();
function outline(char: string, font: string, size: number, wide: number) {
  const key = [char, font, wide].join("|");
  const known = outlines.get(key);
  if (known) return known;
  const tops = new Float32Array(wide).fill(NaN);
  const canvas = document.createElement("canvas");
  canvas.width = wide;
  canvas.height = Math.ceil(size * 1.2);
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) return tops;
  g.font = font;
  g.textAlign = "center";
  g.fillText(char, wide / 2, size);
  const { data } = g.getImageData(0, 0, wide, canvas.height);
  for (let x = 0; x < wide; x++) {
    for (let y = 0; y < canvas.height; y++) {
      if (data[(y * wide + x) * 4 + 3] < 110) continue;
      tops[x] = y - size;
      break;
    }
  }
  if (outlines.size > 60) outlines.clear();
  outlines.set(key, tops);
  return tops;
}

/** The top of a box with round corners. */
function roundTop(r: DOMRect, radius: number) {
  const R = Math.min(radius, r.height / 2, r.width / 2);
  return Float32Array.from({ length: Math.round(r.width) }, (_, x) => {
    const in_ = Math.max(0, R - Math.min(x + 0.5, r.width - x - 0.5));
    return r.top + R - Math.sqrt(R * R - in_ * in_);
  });
}

/** Where snow settles: each of the clock's characters, by its own outline, the search box and the shortcuts. */
export function measureShelves(): Shelf[] {
  const shelves: Shelf[] = [];
  const time = document.querySelector<HTMLElement>(".clock-time");
  metrics ??= document.createElement("canvas").getContext("2d");
  if (time && metrics) {
    const cs = getComputedStyle(time);
    const size = parseFloat(cs.fontSize);
    const font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const spacing = parseFloat(cs.letterSpacing) || 0;
    metrics.font = font;
    const ascent = metrics.measureText("0").fontBoundingBoxAscent;
    const range = document.createRange();
    let n = 0;
    for (const node of time.childNodes) {
      if (node instanceof HTMLElement && node.classList.contains("period")) continue;
      const text = node instanceof Text ? node : node.firstChild;
      if (!(text instanceof Text)) continue;
      for (let i = 0; i < text.length; i++) {
        range.setStart(text, i);
        range.setEnd(text, i + 1);
        const r = range.getBoundingClientRect();
        const char = text.data[i];
        // A px or two of room each side: some digits reach past their box.
        const wide = Math.round(r.width - spacing) + 4;
        if (r.width) shelves.push({ id: `clock ${n} ${char}`, x: r.left - 2, tops: outline(char, font, size, wide).map((y) => y + r.top + ascent), deep: 0.17 * size, fade: 1 });
        n++;
      }
    }
  }
  const boxes: [string, string, number][] = [["composer", ".composer", 18], ["pill", ".shortcut-pill", 9]];
  for (const [id, sel, deep] of boxes) {
    document.querySelectorAll<HTMLElement>(sel).forEach((el, i) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const name = id === "pill" ? el.textContent?.trim() : "";
      if (r.width) shelves.push({ id: `${id} ${i} ${name}`, x: r.left, tops: roundTop(r, parseFloat(cs.borderTopLeftRadius) || 0), deep, fade: Number(cs.opacity) });
    });
  }
  return shelves;
}

export interface Choice {
  value: string;
  label: string;
  swatch?: string;
}

/**
 * A row of segmented buttons with a thumb sliding under the chosen one (arrow keys move it).
 * `current` may match none of them; the returned `select()` changes the choice without calling onPick.
 */
export function mountChoices(host: HTMLElement, choices: Choice[], current: string, onPick: (value: string) => void) {
  const thumb = document.createElement("span");
  thumb.className = "thumb";
  thumb.setAttribute("aria-hidden", "true");
  host.append(thumb);

  const buttons = choices.map((c) => {
    const b = document.createElement("button");
    b.type = "button";
    b.setAttribute("role", "radio");
    b.dataset.value = c.value;
    const dot = c.swatch ? `<span class="dot" style="--swatch: ${c.swatch}" aria-hidden="true"></span>` : "";
    b.innerHTML = `${dot}<span>${c.label}</span>`;
    b.addEventListener("click", () => select(c.value, true));
    host.append(b);
    return b;
  });

  function place() {
    const b = buttons.find((x) => x.getAttribute("aria-checked") === "true");
    thumb.style.opacity = b ? "1" : "0";
    if (!b) return;
    thumb.style.translate = `${b.offsetLeft}px 0`;
    thumb.style.width = `${b.offsetWidth}px`;
  }

  function select(value: string, pick: boolean) {
    const any = buttons.some((b) => b.dataset.value === value);
    buttons.forEach((b, i) => {
      const on = b.dataset.value === value;
      b.setAttribute("aria-checked", String(on));
      // Keep one button tabbable even when none is chosen.
      b.tabIndex = on || (!any && i === 0) ? 0 : -1;
      // Only on a pick: scrolling a hidden drawer into view would shift the page.
      if (on && pick) b.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    place();
    if (pick) onPick(value);
  }

  host.addEventListener("keydown", (e) => {
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0 || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
    e.preventDefault();
    const next = buttons[(at + (e.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length];
    next.focus();
    select(next.dataset.value!, true);
  });

  select(current, false);
  document.fonts?.ready.then(place);
  window.addEventListener("resize", place);

  return {
    select: (value: string) => select(value, false),
    /** Re-measure, e.g. once a hidden container is shown. */
    place,
    destroy: () => window.removeEventListener("resize", place),
  };
}
