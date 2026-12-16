// The cozy garden: a procedural pixel-art tree that grows with the repo's
// history, in a small park whose visitors (sprout blobs) reflect recent
// activity. Drawn at art resolution on a <canvas> and scaled up with
// `image-rendering: pixelated`, so it stays crisp at any DPI.

export type Season = "spring" | "summer" | "autumn" | "winter";
export type SkyTime = "dawn" | "day" | "dusk" | "night";

export type GardenInput = {
  seed: string;
  commits: number;
  branches: number;
  tags: number;
  /** Birds: distinct authors over the whole history. */
  contributors: number;
  /** Visitors on the path: authors active this week. */
  people: number;
  /** Consecutive days with a commit of the user's. */
  streak: number;
  season: Season;
  time: SkyTime;
  weather: "clear" | "rain" | "snow";
  /** Pushed today: blossoms open and a kite goes up. */
  bloom: boolean;
  /** Tagged today: a picnic (a snowman in winter). */
  release: boolean;
};

type Grid = (string | null)[][];
type Px = [number, number, string];
type SpriteDef = { x: number; y: number; a: Px[]; b: Px[] | null; anim: "walk" | "bob"; d?: number; dur?: number; delay?: number };

// ------------------------------------------------------------------ palettes

const BASE: Record<string, string> = {
  o: "#3b2a20", t: "#8a5a34", T: "#5e3a20", g: "#6dbb4f", G: "#3f8a3a", l: "#a6e07a", O: "#21452a",
  f: "#e0503c", F: "#ffb070", p: "#ff8fb1", a: "#5aa94a", A: "#3f7f38", s: "#6b4a32", S: "#4e3424",
  b: "#2b2b3a", y: "#ffd35a", w: "#d8b48a", W: "#9c7148", q: "#5aa9ff", Q: "#3a78c8", k: "#a6acb4",
  z: "#fff27a", n: "#f4f8ff",
};
const SEASON: Record<Season, Record<string, string>> = {
  spring: { g: "#7fcf5a", G: "#4f9a40", l: "#ffc8dd" },
  summer: {},
  autumn: { g: "#e8a23a", G: "#c06a2a", l: "#f5cf5a", O: "#6a3418", a: "#8aa84a", A: "#6a7f38" },
  winter: { g: "#9fb8a8", G: "#6f8a7c", l: "#ffffff", O: "#3a4a54", a: "#e8eef4", A: "#c8d4e0", s: "#8a7a6a", S: "#6a5a4a" },
};
const NIGHT: Record<string, string> = {
  t: "#5e3e2a", T: "#3e2616", g: "#3f7a4a", G: "#28553a", l: "#5f9a6a", O: "#12261a", a: "#356a3a", A: "#244a2a",
  s: "#3e2c20", S: "#2c1e16", w: "#8a7258", W: "#5e4832", q: "#3a5aa8", Q: "#2a4080", f: "#b04040", p: "#c06a90",
};
const SKY: Record<SkyTime, [string, string]> = {
  dawn: ["#f2a37c", "#fde3c0"],
  day: ["#6fa6e8", "#b8dcf6"],
  dusk: ["#5a4a8a", "#e89a7a"],
  night: ["#141630", "#2a2c50"],
};
const SKY_RAIN: [string, string] = ["#6f7f98", "#a8b4c4"];
const SKY_SNOW: [string, string] = ["#8a9ab8", "#cdd6e4"];
const LEAF = "gGlp";

// ------------------------------------------------------------------ sprites

const SKIN = ["#f2c9a0", "#d9a07a", "#a8704a", "#7a4a30", "#ffdcb8"];
const BODY = ["#e85a5a", "#4ea1ff", "#ffcf4a", "#9a6ae0", "#ff8fb1", "#f08a3a", "#3ac0c0", "#f4efe6"];
const FEET = ["#3a4a6a", "#4a3a2a", "#2a2a34", "#6a5a8a"];
// Sprout blobs (5 × 6): round garden creatures with a sprout on top.
const BLOB_A = ["..g..", ".ccc.", "cecec", "ccccc", "ccccc", ".d.d."];
const BLOB_B = ["..g..", ".ccc.", "cecec", "ccccc", "ccccc", "d...d"];
const BLOB_SIT = ["..g..", ".ccc.", "cecec", "ccccc", "ccccc"];
const BLOB_W = 5;
const UMB = [".uuuuu.", "uuuuuuu", "......W", "......W", "......W"];
const DOG_A = ["....X", "xxxxX", "x..x."];
const DOG_B = ["....X", "xxxxX", ".xx.."];
const CAT = ["x.x", "xxx", ".xx"];
const KITE = [".r.", "rRr", ".r.", "..t", ".t."];
const CART = ["ppppp", ".yWy.", "..W..", "wwwww", "wqqqw", ".o.o."];
const SNOWMAN = [".b.", "bbb", "nnn", "nOn", "nnn", "nbn", "nnn"];

// ------------------------------------------------------------------ random

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash(s: string) {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return h >>> 0;
}

// ------------------------------------------------------------------ scene

export const SCENE_H = 44;

/** Builds the static scene grid plus the animated sprites. Pure and deterministic. */
export function drawScene(o: GardenInput, W: number): { G: Grid; sprites: SpriteDef[] } {
  const H = SCENE_H;
  const gy = H - 6;
  const night = o.time === "night";
  const G: Grid = Array.from({ length: H }, () => Array<string | null>(W).fill(null));
  const R = rng(hash(o.seed));
  const inb = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H;
  const set = (x: number, y: number, c: string) => {
    x = Math.round(x);
    y = Math.round(y);
    if (inb(x, y)) G[y][x] = c;
  };
  const get = (x: number, y: number) => (inb(x, y) ? G[y][x] : "#");

  for (let x = 0; x < W; x++) {
    set(x, gy, "a");
    set(x, gy + 1, R() < 0.5 ? "a" : "A");
    for (let y = gy + 2; y < H; y++) set(x, y, R() < 0.18 ? "S" : "s");
  }
  const c = o.commits;
  const L = Math.log10(c + 1);
  // scenery, unlocked by size
  if (c >= 300) {
    for (const px of [2, 6, 10]) for (let y = gy - 4; y < gy; y++) set(px, y, "W");
    for (let x = 2; x <= 10; x++) { set(x, gy - 3, "w"); set(x, gy - 2, "w"); }
  }
  if (c >= 1000) {
    const lx = W - 5;
    for (let y = gy - 7; y < gy; y++) set(lx, y, "W");
    for (let dx = -1; dx <= 1; dx++) for (let dy = -10; dy <= -8; dy++) set(lx + dx, gy + dy, "o");
    set(lx, gy - 9, "y");
  }
  if (c >= 3000) {
    for (let x = W - 15; x <= W - 9; x++) { set(x, gy - 3, "w"); set(x, gy - 6, "W"); }
    for (const x of [W - 15, W - 9]) for (let y = gy - 6; y < gy; y++) set(x, y, "W");
  }
  if (c >= 8000) {
    for (let x = 13; x <= 20; x++) { set(x, gy, "q"); set(x, gy + 1, x % 3 ? "q" : "Q"); }
    set(12, gy, "k"); set(21, gy, "k"); set(16, gy + 2, "Q"); set(17, gy + 2, "Q");
  }
  for (let i = 0; i < Math.min(o.streak, 12); i++) set(1 + Math.floor(R() * (W - 2)), gy - 1, i % 2 ? "p" : "y");

  const clusters: [number, number, number][] = [];
  const blob = (cx: number, cy: number, r: number) => {
    clusters.push([Math.round(cx), Math.round(cy), r]);
    for (let dy = -r; dy <= r; dy++)
      for (let dx = -r; dx <= r; dx++) {
        const d = Math.hypot(dx, dy * 1.1);
        if (d > r - R() * 0.9) continue;
        let col = "g";
        if (dx + dy > r * 0.55 || R() < 0.08) col = "G";
        else if (dx + dy < -r * 0.75) col = "l";
        set(cx + dx, cy + dy, col);
      }
  };
  const line = (x0: number, y0: number, x1: number, y1: number, th: number) => {
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    for (let i = 0; i <= n; i++) {
      const x = x0 + ((x1 - x0) * i) / n;
      const y = y0 + ((y1 - y0) * i) / n;
      for (let k = 0; k < th; k++) set(x - Math.floor(th / 2) + k, y, k === th - 1 && th > 1 ? "T" : "t");
    }
  };

  const x0 = Math.round(W / 2 + (R() - 0.5) * 4);
  if (c < 10) {
    const h = 2 + Math.min(4, c);
    line(x0, gy - 1, x0, gy - h, 1);
    set(x0 - 1, gy - h, "g"); set(x0 - 2, gy - h - 1, "l"); set(x0 + 1, gy - h, "g"); set(x0 + 2, gy - h - 1, "l");
  } else {
    const trunk = Math.min(17, 2 + L * 3.4);
    const th = L < 1.7 ? 1 : L < 2.5 ? 2 : L < 3.3 ? 3 : 4;
    const rx = Math.min(21, 2 + L * L * 1.1);
    const ry = rx * 0.62 + 1;
    const lean = Math.round((R() - 0.5) * 3);
    const tx = x0 + lean;
    const ty = Math.round(gy - trunk);
    const cx = tx;
    const cy = ty - ry * 0.3;
    line(x0, gy - 1, tx, ty, th);
    if (th >= 3) { set(x0 - 2, gy - 1, "t"); set(x0 + th, gy - 1, "T"); }
    const limbs = Math.min(7, 2 + Math.floor(L));
    const ends: [number, number][] = [];
    for (let i = 0; i < limbs; i++) {
      const a = -Math.PI + (Math.PI * (i + 0.5)) / limbs + (R() - 0.5) * 0.3;
      const k = 0.55 + R() * 0.25;
      const ex = cx + Math.cos(a) * rx * k;
      const ey = cy + Math.sin(a) * ry * k;
      line(tx, ty, ex, ey, Math.max(1, th - 2));
      ends.push([ex, ey]);
    }
    // one low bough per extra branch
    const extra = Math.min(o.branches - 1, 5);
    for (let i = 0; i < extra; i++) {
      const f = 0.3 + 0.35 * ((i + 1) / (extra + 1));
      const bx = x0 + (tx - x0) * f;
      const by = gy - trunk * f;
      const side = i % 2 ? 1 : -1;
      const len = Math.max(3, rx * (0.45 + R() * 0.15));
      const ex = bx + side * len;
      const ey = by - len * 0.35;
      line(bx, by, ex, ey, Math.max(1, th - 2));
      blob(ex, ey, Math.max(2, Math.min(4, Math.round(rx / 5))));
    }
    const rc = Math.max(2, Math.min(5, Math.round(1 + L)));
    const n = Math.max(3, Math.round(((rx * ry) / (rc * rc)) * 1.3));
    for (const [ex, ey] of ends) blob(ex, ey, rc);
    for (let i = 0, t = 0; i < n && t < n * 20; t++) {
      const px = R() * 2 - 1;
      const py = R() * 2 - 1;
      if (px * px + py * py > 1) continue;
      blob(cx + px * (rx - rc * 0.6), cy + py * (ry - rc * 0.6), rc - (R() < 0.3 ? 1 : 0));
      i++;
    }
    blob(cx, cy - ry * 0.55, rc);
  }

  // outlines
  const snap = G.map((r) => r.slice());
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      if (snap[y][x]) continue;
      const nb = [[1, 0], [-1, 0], [0, 1], [0, -1]].map(([dx, dy]) => (inb(x + dx, y + dy) ? snap[y + dy][x + dx] : null));
      if (nb.some((v) => v && LEAF.includes(v))) G[y][x] = "O";
      else if (nb.some((v) => v === "t" || v === "T")) G[y][x] = "o";
    }
  if (o.season === "winter")
    for (let x = 0; x < W; x++)
      for (let y = 0; y < gy; y++) {
        const v = G[y][x];
        if (v === "O" || (v && LEAF.includes(v))) { G[y][x] = "n"; break; }
      }

  // fruit = tags, blossom = pushed today
  const onLeaf = (n: number, col: string, hi: string | null) => {
    let placed = 0;
    let tries = 0;
    while (placed < n && clusters.length && tries++ < n * 30) {
      const [cx, cy, r] = clusters[Math.floor(R() * clusters.length)];
      const x = cx + Math.round((R() - 0.5) * 2 * (r - 1));
      const y = cy + Math.round((R() - 0.5) * 2 * (r - 1));
      if (G[y] && LEAF.includes(G[y][x] || "-")) {
        G[y][x] = col;
        const h = get(x - 1, y - 1);
        if (hi && h && LEAF.includes(h)) G[y - 1][x - 1] = hi;
        placed++;
      }
    }
  };
  if (c >= 10) onLeaf(Math.min(o.tags, 24), "f", "F");
  if (o.bloom && c >= 10) onLeaf(10, "p", null);
  if (o.season === "autumn") for (let i = 0; i < 8; i++) set(Math.floor(R() * W), gy - (R() < 0.5 ? 0 : 1), R() < 0.5 ? "g" : "G");

  // birds = contributors: two perch on the crown, the rest fly
  const tops = clusters.slice().sort((p, q) => p[1] - p[2] - (q[1] - q[2]));
  for (let i = 0; i < Math.min(o.contributors, 6); i++) {
    if (i < 2 && tops[i] && c >= 50) {
      const [cx, cy, r] = tops[i];
      const y = cy - r - 2;
      set(cx, y, "b"); set(cx + 1, y, "b"); set(cx + 1, y - 1, "b");
    } else {
      const bx = 3 + Math.floor(R() * (W - 8));
      const by = 1 + Math.floor(R() * 6);
      set(bx, by, "b"); set(bx + 1, by + 1, "b"); set(bx + 2, by, "b");
    }
  }
  if (night || c >= 15000) for (let i = 0; i < (night ? 7 : 4); i++) set(Math.floor(R() * W), 2 + Math.floor(R() * (gy - 6)), "z");

  return { G, sprites: park(o, G, W, H, gy, x0) };
}

function park(o: GardenInput, G: Grid, W: number, H: number, gy: number, x0: number): SpriteDef[] {
  const R = rng(hash(o.seed + "/park"));
  const pick = <T,>(a: T[]) => a[Math.floor(R() * a.length)];
  const inb = (x: number, y: number) => x >= 0 && y >= 0 && x < W && y < H;
  const put = (x: number, y: number, col: string) => { if (inb(x, y)) G[y][x] = col; };
  const empty = (x: number, y: number) => inb(x, y) && !G[y][x];
  const stamp = (rows: string[], map: Record<string, string>, x: number, y: number) =>
    rows.forEach((r, dy) => [...r].forEach((ch, dx) => { if (map[ch]) put(x + dx, y + dy, map[ch]); }));
  const pix = (rows: string[], map: Record<string, string>, ox: number, oy: number): Px[] => {
    const out: Px[] = [];
    rows.forEach((r, dy) => [...r].forEach((ch, dx) => { if (map[ch]) out.push([ox + dx, oy + dy, map[ch]]); }));
    return out;
  };
  const who = () => ({ c: pick(BODY), d: pick(FEET), e: "#2b2b3a", g: "#6dbb4f", k: pick(SKIN) });
  const c = o.commits;
  const day = o.time !== "night";
  const rain = o.weather === "rain";
  const umbC = { u: pick(BODY), W: "#5e3a20" };
  const sprites: SpriteDef[] = [];

  if (o.people > 0 && c >= 30)
    for (let x = 0; x < W; x++) {
      put(x, gy + 1, (x + 1) % 7 ? "#c9b08a" : "#b49870");
      put(x, gy + 2, x % 5 ? "#b49870" : "#9c8260");
    }
  if (o.people > 0) {
    // bench sitters (the bench arrives at 300 commits)
    if (c >= 300) {
      const sitters = day ? Math.min(2, Math.max(0, o.people - 2)) : 1;
      for (let i = 0; i < sitters; i++) stamp(BLOB_SIT, who(), 2 + i * (BLOB_W + 1), gy - 3 - BLOB_SIT.length);
    }
    // a release: picnic party, or a snowman in winter
    if (o.release && day) {
      if (o.season === "winter") stamp(SNOWMAN, { n: "#f4f8ff", b: "#2b2b3a", O: "#f08a3a" }, x0 + 6, gy - 7);
      else {
        for (let x = x0 + 4; x <= x0 + 15; x++) put(x, gy, x % 2 ? "#e85a5a" : "#f4efe6");
        for (const px of [x0 + 4, x0 + 5 + BLOB_W]) stamp(BLOB_SIT, who(), px, gy - BLOB_SIT.length);
        stamp(["WW", "ww"], { W: "#8a5a34", w: "#c8902a" }, x0 + 14, gy - 2);
      }
    }
    if (c >= 5000 && day) stamp(CART, { p: "#ff8fb1", y: "#f4efe6", W: "#9c7148", w: "#f4efe6", q: "#7ad0e0", o: "#2b2b3a" }, x0 + 16, gy - 6);
    if (o.streak >= 14) stamp(CAT, { x: day ? "#f08a3a" : "#6a5a4a" }, x0 + 2, gy - 3);
    // pushed today: a visitor flies a kite
    if (o.bloom && day && !rain) {
      const kx = Math.max(3, x0 - 16);
      stamp(BLOB_A, who(), kx, gy - BLOB_A.length);
      const tx = kx - 3;
      const ty = 3;
      const hy = gy - BLOB_A.length + 2;
      for (let i = 1; i < 12; i += 2) {
        const x = Math.round(kx + BLOB_W - 1 + (tx + 1 - (kx + BLOB_W - 1)) * (i / 12));
        const y = Math.round(hy + (ty + 4 - hy) * (i / 12));
        if (empty(x, y)) put(x, y, "#d8d8e0");
      }
      sprites.push({ x: tx, y: ty, a: pix(KITE, { r: "#ff5a7a", R: "#ffcf4a", t: "#d8d8e0" }, 0, 0), b: null, anim: "bob" });
    }
    // walkers on the path: people active this week
    const n = day ? Math.min(o.people, 4) : 0;
    for (let i = 0; i < n; i++) {
      const m = who();
      const x = Math.round(2 + (i + 0.5) * ((W - 28) / Math.max(1, n)) + (R() - 0.5) * 4);
      const y = gy + 2 - BLOB_A.length;
      let a = pix(BLOB_A, m, 0, 0);
      let b = pix(BLOB_B, m, 0, 0);
      if (rain) {
        const u = pix(UMB, umbC, -1, -2);
        a = a.concat(u);
        b = b.concat(u);
      }
      if (i === 0 && o.streak >= 7) {
        const dm = { x: "#8a5a34", X: "#5e3a20" };
        a = a.concat(pix(DOG_A, dm, BLOB_W + 1, BLOB_A.length - 3));
        b = b.concat(pix(DOG_B, dm, BLOB_W + 1, BLOB_A.length - 3));
      }
      sprites.push({ x, y, a, b, anim: "walk", d: 12 + Math.floor(R() * 10), dur: 9 + Math.floor(R() * 9), delay: Math.floor(R() * 12) });
    }
  }
  // night: the lamp is lit and pools light on the path
  if (!day && c >= 1000) {
    const lx = W - 5;
    for (let dx = -1; dx <= 1; dx++) put(lx + dx, gy - 9, "#fff2a0");
    for (let dx = -4; dx <= 4; dx++) put(lx + dx, gy, Math.abs(dx) < 3 ? "#8a9a4a" : "#5a7a40");
  }
  if (rain)
    for (let i = 0; i < 45; i++) {
      const x = Math.floor(R() * W);
      const y = Math.floor(R() * (gy - 3));
      if (empty(x, y) && empty(x, y + 1)) { put(x, y, "#8ab8ff"); put(x, y + 1, "#6a98e0"); }
    }
  if (o.weather === "snow")
    for (let i = 0; i < 40; i++) {
      const x = Math.floor(R() * W);
      const y = Math.floor(R() * (gy - 1));
      if (empty(x, y)) put(x, y, "#f4f8ff");
    }
  return sprites;
}

/** Colours for a scene's palette keys, for its season and time of day. */
export function paletteFor(o: GardenInput): Record<string, string> {
  return { ...BASE, ...SEASON[o.season], ...(o.time === "night" ? NIGHT : {}) };
}

/** Top and bottom colours of the sky gradient. */
export function skyFor(o: GardenInput): [string, string] {
  return o.weather === "rain" ? SKY_RAIN : o.weather === "snow" && o.time !== "night" ? SKY_SNOW : SKY[o.time];
}

/** Sky colour for row y of h, in 7 flat bands (pixel-art style). */
export function skyBand(o: GardenInput, y: number, h: number): string {
  const [top, bottom] = skyFor(o);
  return mix(top, bottom, Math.round((y / (h - 1)) * 6) / 6);
}

// ------------------------------------------------------------------ view

/** Owns the banner canvas: draws the static scene once per input change and animates the sprites. */
export class GardenView {
  private ctx: CanvasRenderingContext2D;
  private bg: HTMLCanvasElement = document.createElement("canvas");
  private sprites: SpriteDef[] = [];
  private pal: Record<string, string> = BASE;
  private key = "";
  private timer: number | undefined;
  private W = 0;

  constructor(private canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext("2d")!;
  }

  set(o: GardenInput, widthPx: number, scale: number) {
    const W = Math.max(48, Math.floor(widthPx / scale));
    const key = JSON.stringify(o) + W;
    if (key === this.key) return;
    this.key = key;
    this.W = W;
    const H = SCENE_H;
    for (const cv of [this.canvas, this.bg]) {
      cv.width = W;
      cv.height = H;
    }
    this.canvas.style.width = `${W * scale}px`;
    this.canvas.style.height = `${H * scale}px`;
    this.pal = paletteFor(o);
    const { G, sprites } = drawScene(o, W);
    this.sprites = sprites;
    const b = this.bg.getContext("2d")!;
    // banded pixel sky
    for (let y = 0; y < H; y++) {
      b.fillStyle = skyBand(o, y, H);
      b.fillRect(0, y, W, 1);
    }
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        const col = this.colour(G[y][x]);
        if (col) {
          b.fillStyle = col;
          b.fillRect(x, y, 1, 1);
        }
      }
    this.frame();
  }

  start() {
    if (this.timer !== undefined) return;
    this.timer = window.setInterval(() => this.frame(), 125);
  }

  stop() {
    window.clearInterval(this.timer);
    this.timer = undefined;
  }

  private colour(v: string | null) {
    if (!v) return null;
    return this.pal[v] ?? (v[0] === "#" ? v : null);
  }

  private frame() {
    if (!this.W) return;
    const now = performance.now() / 1000;
    const ctx = this.ctx;
    ctx.drawImage(this.bg, 0, 0);
    const step = Math.floor(now * 4) % 2;
    for (const s of this.sprites) {
      let px = s.b && step ? s.b : s.a;
      let ox = s.x;
      let oy = s.y;
      if (s.anim === "bob") {
        if (Math.floor(now / 1.2) % 2) { ox += 1; oy -= 1; }
      } else {
        const dur = s.dur ?? 12;
        const d = s.d ?? 14;
        const t = (((now + (s.delay ?? 0)) % dur) + dur) % dur / dur;
        // Walk out for 47% of the loop, turn, walk back, pause briefly.
        const flip = t >= 0.47 && t < 0.97;
        const off = t < 0.47 ? (d * t) / 0.47 : t < 0.5 ? d : t < 0.97 ? d * (1 - (t - 0.5) / 0.47) : 0;
        ox += Math.round(off);
        if (flip) {
          const xs = px.map((p) => p[0]);
          const lo = Math.min(...xs);
          const hi = Math.max(...xs);
          px = px.map(([x, y, c]) => [lo + hi - x, y, c] as Px);
        }
      }
      for (const [x, y, c] of px) {
        ctx.fillStyle = c;
        ctx.fillRect(ox + x, oy + y, 1, 1);
      }
    }
  }
}

function mix(a: string, b: string, t: number) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return `rgb(${pa.map((v, i) => Math.round(v + (pb[i] - v) * t)).join(",")})`;
}

// ------------------------------------------------------------------ helpers for the UI

export function seasonFor(d: Date): Season {
  const m = d.getMonth();
  return m >= 2 && m <= 4 ? "spring" : m >= 5 && m <= 7 ? "summer" : m >= 8 && m <= 10 ? "autumn" : "winter";
}

export function skyTimeFor(d: Date): SkyTime {
  const h = d.getHours();
  if (h >= 22 || h < 6) return "night";
  if (h < 8) return "dawn";
  if (h >= 18) return "dusk";
  return "day";
}

/** Consecutive local days with a commit, counting back from today (or yesterday if nothing yet today). */
export function streakFrom(times: number[], now = new Date()): number {
  const key = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const days = new Set(times.map((t) => key(new Date(t * 1000))));
  const d = new Date(now);
  if (!days.has(key(d))) d.setDate(d.getDate() - 1);
  let n = 0;
  while (days.has(key(d))) {
    n++;
    d.setDate(d.getDate() - 1);
  }
  return n;
}

// ------------------------------------------------------------------ weather icons (status line)

export type Weather = "sun" | "cloud" | "rain" | "storm" | "moon";
const WEATHER: Record<Weather, string[]> = {
  sun: ["....y....", ".y.....y.", "...yyy...", "..yYYYy..", "y.yYYYy.y", "..yYYYy..", "...yyy...", ".y.....y.", "....y...."],
  cloud: [".........", "..kk.....", ".kkkk.kk.", ".kkkkkkkk", "kkkkkkkkk", "KKKKKKKKK", ".........", ".........", "........."],
  rain: [".........", "..kk.....", ".kkkk.kk.", ".kkkkkkkk", "kkkkkkkkk", "KKKKKKKKK", "..u..u...", ".u..u..u.", "..u....u."],
  storm: [".........", "..KK.....", ".KKKK.KK.", ".KKKKKKKK", "KKKKKKKKK", "KKKKzKKKK", "...zz....", "....z....", "...z....."],
  moon: ["...nnnn..", ".nnnnN...", ".nnnN....", "nnnN.....", "nNnN.....", "nnnN.....", ".nnnN....", ".nnnnN...", "...nnnn.."],
};
const WEATHER_PAL: Record<string, string> = {
  y: "#ffcf4a", Y: "#f5a524", k: "#eef2f7", K: "#aab6c8", u: "#5aa9ff", z: "#ffd84a", n: "#f3e6b0", N: "#d9c47e",
};
const iconCache = new Map<Weather, string>();

/** A 9 × 9 pixel weather icon as a data URL (show it at 18 × 18 with pixelated scaling). */
export function weatherIcon(w: Weather): string {
  const hit = iconCache.get(w);
  if (hit) return hit;
  const rows = WEATHER[w];
  const cv = document.createElement("canvas");
  cv.width = 9;
  cv.height = 9;
  const ctx = cv.getContext("2d")!;
  rows.forEach((r, y) => [...r].forEach((ch, x) => {
    const col = WEATHER_PAL[ch];
    if (col) {
      ctx.fillStyle = col;
      ctx.fillRect(x, y, 1, 1);
    }
  }));
  const url = cv.toDataURL();
  iconCache.set(w, url);
  return url;
}
