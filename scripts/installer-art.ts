// Draws the installer's pixel art with the app's own garden renderer, so the
// installer matches what people see in the tray panel:
//   src-tauri/installer/sidebar.bmp  164 x 314  Welcome / Finish pages
//   src-tauri/installer/header.bmp   150 x 57   top of the other pages
// Run: npm run installer-art
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { drawScene, paletteFor, skyBand, SCENE_H, type GardenInput } from "../src/garden";

// npm runs scripts from the project root (this file is bundled into node_modules/.cache first).
const root = process.cwd();
const outDir = join(root, "src-tauri", "installer");

type RGB = [number, number, number];

function rgb(c: string): RGB {
  if (c.startsWith("#")) return [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as RGB;
  const m = c.match(/\d+/g)!;
  return [+m[0], +m[1], +m[2]];
}

/** An art-resolution canvas, scaled up by whole pixels on save. */
class Art {
  px: RGB[][];
  constructor(public w: number, public h: number, fill: (y: number) => RGB) {
    this.px = Array.from({ length: h }, (_, y) => Array.from({ length: w }, () => fill(y)));
  }
  set(x: number, y: number, c: RGB) {
    if (x >= 0 && y >= 0 && x < this.w && y < this.h) this.px[y][x] = c;
  }
  stamp(rows: string[], map: Record<string, string>, ox: number, oy: number) {
    rows.forEach((r, dy) => [...r].forEach((ch, dx) => map[ch] && this.set(ox + dx, oy + dy, rgb(map[ch]))));
  }
  /** Writes a 24-bit BMP of `outW` x `outH`, `k` screen px per art px, anchored bottom-centre. */
  saveBmp(file: string, outW: number, outH: number, k: number) {
    const ox = Math.floor((outW - this.w * k) / 2);
    const oy = outH - this.h * k;
    const rowBytes = Math.ceil((outW * 3) / 4) * 4;
    const buf = Buffer.alloc(54 + rowBytes * outH);
    buf.write("BM", 0);
    buf.writeUInt32LE(buf.length, 2);
    buf.writeUInt32LE(54, 10);
    buf.writeUInt32LE(40, 14);
    buf.writeInt32LE(outW, 18);
    buf.writeInt32LE(outH, 22); // positive: rows stored bottom-up
    buf.writeUInt16LE(1, 26);
    buf.writeUInt16LE(24, 28);
    buf.writeUInt32LE(rowBytes * outH, 34);
    for (let y = 0; y < outH; y++) {
      const ay = Math.floor((y - oy) / k);
      const row = 54 + (outH - 1 - y) * rowBytes;
      for (let x = 0; x < outW; x++) {
        const ax = Math.floor((x - ox) / k);
        const c = this.px[Math.min(this.h - 1, Math.max(0, ay))][Math.min(this.w - 1, Math.max(0, ax))];
        buf[row + x * 3] = c[2];
        buf[row + x * 3 + 1] = c[1];
        buf[row + x * 3 + 2] = c[0];
      }
    }
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, buf);
  }
}

// ---------------------------------------------------------------- sidebar

const scene: GardenInput = {
  seed: "gitling",
  commits: 1500,
  branches: 3,
  tags: 5,
  contributors: 3,
  people: 2,
  streak: 8,
  season: "summer",
  time: "day",
  weather: "clear",
  bloom: true,
  release: false,
};

// 5 x 7 pixel wordmark (rows 0-4 letters, 5-6 descender).
const GLYPHS: Record<string, string[]> = {
  G: [".###", "#...", "#.##", "#..#", ".###", "....", "...."],
  i: ["#", ".", "#", "#", "#", ".", "."],
  t: [".#.", "###", ".#.", ".#.", "..#", "...", "..."],
  l: ["#", "#", "#", "#", "#", ".", "."],
  n: ["....", "....", "####", "#..#", "#..#", "....", "...."],
  g: ["....", "....", ".###", "#..#", ".###", "...#", "###."],
};
const CLOUD = ["..kk....", ".kkkk.k.", "kkkkkkkk", ".KKKKKK."];

function sidebar() {
  const k = 4;
  const W = Math.floor(164 / k);
  const H = Math.ceil(314 / k);
  const art = new Art(W, H, (y) => rgb(skyBand(scene, y, H)));
  const pal = paletteFor(scene);
  const { G, sprites } = drawScene(scene, W);
  const top = H - SCENE_H;
  G.forEach((row, y) =>
    row.forEach((v, x) => {
      const c = v && (pal[v] ?? (v[0] === "#" ? v : null));
      if (c) art.set(x, top + y, rgb(c));
    })
  );
  for (const s of sprites) for (const [x, y, c] of s.a) art.set(s.x + x, top + s.y + y, rgb(c));

  art.stamp(CLOUD, { k: "#ffffff", K: "#dce8f6" }, 3, 17);
  art.stamp(CLOUD, { k: "#ffffff", K: "#dce8f6" }, W - 11, 24);

  const word = "Gitling";
  const width = [...word].reduce((n, ch) => n + GLYPHS[ch][0].length + 1, -1);
  let x = Math.floor((W - width) / 2);
  for (const ch of word) {
    const g = GLYPHS[ch];
    art.stamp(g, { "#": "#4a78b4" }, x, 6 + 1); // soft shadow
    art.stamp(g, { "#": "#fffdf2" }, x, 6);
    x += g[0].length + 1;
  }
  art.saveBmp(join(outDir, "sidebar.bmp"), 164, 314, k);
}

// ---------------------------------------------------------------- header

const POT = [
  "...lgg..ggl.",
  "....gGttGg..",
  "......tt....",
  "......tt....",
  "..oooooooooo",
  "..orrrrrrrPo",
  "..oooooooooo",
  "...opppppPo.",
  "...opppppPo.",
  "....oooooo..",
];
const POT_COLOURS = { l: "#a6e07a", g: "#6dbb4f", G: "#3f8a3a", t: "#4f8f3a", o: "#3b2a20", r: "#e08a5a", p: "#c8693e", P: "#9c4a2a" };

function header() {
  // White, to sit on the installer's white header band.
  const k = 3;
  const W = 50;
  const H = 19;
  const art = new Art(W, H, () => [255, 255, 255]);
  const ground = H - 3;
  for (let x = 8; x < W - 8; x++) {
    art.set(x, ground, rgb(x % 3 ? "#7fcf5a" : "#6dbb4f"));
    art.set(x, ground + 1, rgb("#5aa94a"));
    art.set(x, ground + 2, rgb(x % 4 ? "#b49870" : "#9c8260"));
  }
  for (const [fx, c] of [[12, "#ff8fb1"], [16, "#ffd35a"], [33, "#ffd35a"], [37, "#ff8fb1"]] as const) {
    art.set(fx, ground - 1, rgb(c));
    art.set(fx, ground, rgb("#3f8a3a"));
  }
  art.stamp(POT, POT_COLOURS, Math.floor((W - 12) / 2) - 1, ground - POT.length);
  art.saveBmp(join(outDir, "header.bmp"), 150, 57, k);
}

sidebar();
header();
console.log(`Wrote installer art to ${outDir}`);
