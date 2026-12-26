// Generates the vector assets for examples/asteroids (小行星).
//
//   node examples/asteroids/gen-assets.mjs
//
// Repo hard rules (skill: references/workflow.md "Assets: always prefer SVG"):
//   - root <svg> carries numeric DOUBLE-QUOTED width/height (compiler svgSize()),
//   - no <?xml ...?> declaration; file starts with `<svg` (sniffFormat),
//   - no <defs>, <pattern>, url(#id) — scratch-svg-renderer handles them unreliably;
//     repeated elements are written out explicitly,
//   - every costume (except the backdrop) is centered on its own origin:
//     viewBox = "-w/2 -h/2 w h", so Scratch rotates around the picture center.
//
// 飞船.svg nose points RIGHT (+x), because Scratch "direction 90 = right" and the
// program spins the sprite with 指向(方向). Its silhouette is symmetric about x=0 so
// the viewBox center (= Scratch's rotation pivot) is also the picture's own center.
// 火焰.svg shares the ship's coordinate origin: same hull drawing, wider canvas to the
// left (viewBox "-44 -16 88 32"), so the viewBox center is still the ship's (0,0).
// The hull has to be repeated there — a costume swap replaces the whole drawing, and a
// flame-only 火焰 costume makes the ship disappear while the thruster is on.

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, 'assets', 'asteroids');
fs.mkdirSync(dir, {recursive: true});

// Center-origin canvas: viewBox = "-w/2 -h/2 w h" (backdrop overrides this).
const svg = (w, h, body, vb) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" ` +
  `viewBox="${vb || `${-w / 2} ${-h / 2} ${w} ${h}`}">${body}</svg>`;

// ---------------------------------------------------------------- ship + flame

// Classic Asteroids wedge, nose at +x. Concave stern between the two rear corners.
// The silhouette's BOUNDING BOX is symmetric about x=0 (nose +19, rear corners -19):
// Scratch rotates a vector costume around the viewBox center, so an off-center
// silhouette (the old +21/-17) makes the ship swing around a point 2 units aft of
// its own middle — visible as "rotation is off-center" wobble.
const SHIP = '19,0 -19,-15 -11,0 -19,15';
const ship = svg(44, 32,
  `<polygon points="${SHIP}" fill="#0b1020" stroke="#e8f0ff" stroke-width="2" stroke-linejoin="miter"/>` +
  // cockpit rib, keeps the silhouette readable at small scales
  `<line x1="8" y1="-5.5" x2="8" y2="5.5" stroke="#8fa3c8" stroke-width="1.5"/>`);

// Thruster costume = the SAME hull plus a flame behind it. A costume swap replaces the
// whole drawing, so a flame-only costume makes the ship vanish while thrusting (that is
// what the 飞船姿态 screenshot showed). Nozzle base at the stern x=-17 (2 units inside the
// hull's rear edge), flame trails LEFT to x=-43 (26 units). Canvas is 88x32 with viewBox
// "-44 -16 88 32" so its center — Scratch's rotation pivot — is exactly the ship's origin,
// the same physical point as in 飞船.svg (44x32, center 0,0).
const flame = svg(88, 32,
  `<polygon points="-17,-10 -17,10 -43,0" fill="#ff8c1a"/>` +
  `<polygon points="-19,-5 -19,5 -35,0" fill="#ffd24a"/>` +
  `<polygon points="${SHIP}" fill="#0b1020" stroke="#e8f0ff" stroke-width="2" stroke-linejoin="miter"/>` +
  `<line x1="8" y1="-5.5" x2="8" y2="5.5" stroke="#8fa3c8" stroke-width="1.5"/>`,
  '-44 -16 88 32');

// ----------------------------------------------------------------------- rocks

// One irregular 11-segment rock, three sizes. Radius factors make it clearly
// not a circle; the same outline is reused for big/medium/small.
const ROCK_R = [1, 0.82, 0.95, 0.78, 1, 0.86, 0.93, 0.8, 0.98, 0.85, 0.9];
const rock = (w, h) => {
  const rx = w / 2 - 2.5, ry = h / 2 - 2.5; // stroke margin
  const pts = ROCK_R.map((f, i) => {
    const a = (i / ROCK_R.length) * Math.PI * 2 - Math.PI / 2;
    return `${(Math.cos(a) * rx * f).toFixed(1)},${(Math.sin(a) * ry * f).toFixed(1)}`;
  }).join(' ');
  return svg(w, h,
    `<polygon points="${pts}" fill="#141a26" stroke="#aab6cc" stroke-width="2" stroke-linejoin="miter"/>` +
    `<polygon points="-${(rx * 0.28).toFixed(1)},${(ry * 0.12).toFixed(1)} ${(rx * 0.1).toFixed(1)},${(ry * 0.34).toFixed(1)} -${(rx * 0.14).toFixed(1)},${(ry * 0.5).toFixed(1)} -${(rx * 0.42).toFixed(1)},${(ry * 0.24).toFixed(1)}" fill="none" stroke="#5d6a82" stroke-width="1.5"/>`);
};

// --------------------------------------------------------------------- bullet

const bullet = svg(8, 8,
  `<circle cx="0" cy="0" r="3" fill="#ffffff" stroke="#7dfcff" stroke-width="1.5"/>`);

// ---------------------------------------------------------------------- sparks

const CROSS = 'M-8,-2 L-2,-2 L-2,-8 L2,-8 L2,-2 L8,-2 L8,2 L2,2 L2,8 L-2,8 L-2,2 L-8,2 Z';
const STAR = 'M0,-9 L2,-2.5 L9,0 L2.5,2.5 L0,9 L-2.5,2.5 L-9,0 L-2,-2.5 Z';
const sparks = [
  svg(18, 18, `<path d="${CROSS}" fill="#ffd24a" stroke="#ff8c1a" stroke-width="1"/>`),
  svg(18, 18, `<path d="${CROSS}" transform="rotate(45)" fill="#ff7a1a" stroke="#ffd24a" stroke-width="1"/>`),
  svg(18, 18, `<path d="${STAR}" fill="#fff2b0" stroke="#ff8c1a" stroke-width="1"/>`)
];

// ------------------------------------------------------------------------ flash
// Full-stage white rectangle for the death flash (griffpatch 合集 Part 3 的"爆炸闪光").
// Backdrop-sized canvas, drawn as the LAST sprite so it sits above everything.
const flashSheet = svg(480, 360, `<rect x="0" y="0" width="480" height="360" fill="#ffffff"/>`, '0 0 480 360');

// ------------------------------------------------------------------- backdrop

// 480x360 stage, plain "0 0 480 360" viewBox (backdrops are not rotated).
// ~40 stars written out as explicit <circle> elements — no <defs>/<use>.
const STARS = [
  [18, 26, 1.3], [63, 88, 0.9], [102, 18, 1.1], [145, 130, 0.8], [190, 44, 1.4],
  [233, 96, 0.9], [277, 22, 1.1], [321, 70, 0.8], [366, 120, 1.3], [418, 36, 0.9],
  [455, 100, 1.2], [40, 168, 1.0], [118, 202, 1.3], [176, 170, 0.8], [240, 214, 1.1],
  [305, 166, 1.4], [372, 208, 0.9], [440, 180, 1.1], [22, 250, 1.2], [78, 292, 0.9],
  [134, 330, 1.1], [196, 268, 1.3], [258, 306, 0.8], [318, 258, 1.0], [380, 322, 1.3],
  [448, 276, 0.9], [55, 344, 1.0], [160, 348, 1.2], [290, 342, 1.0], [420, 344, 1.4],
  [10, 120, 0.9], [88, 55, 1.0], [212, 12, 0.8], [346, 40, 1.1], [466, 62, 0.9],
  [30, 66, 0.8], [150, 78, 1.0], [270, 128, 0.9], [398, 148, 1.0], [108, 142, 0.8]
];
const starfield = svg(480, 360,
  `<rect x="0" y="0" width="480" height="360" fill="#05070f"/>` +
  STARS.map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#dfe6f3"/>`).join(''),
  '0 0 480 360');

// ------------------------------------------------------------------- sounds
// Synthesized 16-bit PCM mono WAV (the compiler only accepts wav for 声音).
// griffpatch 合集的做法：短促的非阻塞音效 + 用"音调"效果做随机变调，这里全部程序合成，
// 不引入任何第三方音频素材。rate 22050 够小行星这种街机音效用，整包 .sb3 只多几十 KB。

const RATE = 22050;
const pcmWav = samples => {
  const n = samples.length;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); // PCM mono
  buf.writeUInt32LE(RATE, 24); buf.writeUInt32LE(RATE * 2, 28);
  buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    buf.writeInt16LE(Math.round(s * 32767), 44 + i * 2);
  }
  return buf;
};
const synth = (secs, f) => {
  const n = Math.round(secs * RATE);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = f(i / RATE, i, n);
  return out;
};
// one-pole moving average as a cheap low-pass (noise becomes a "boom", not a "hiss")
const lowpass = (s, win) => {
  const out = new Float64Array(s.length);
  let acc = 0;
  for (let i = 0; i < s.length; i++) {
    acc += s[i];
    if (i >= win) acc -= s[i - win];
    out[i] = acc / Math.min(i + 1, win);
  }
  return out;
};
let noiseSeed = 12345;
const rnd = () => ((noiseSeed = (noiseSeed * 1103515245 + 12345) & 0x7fffffff) / 0x3fffffff) - 1;

const laser = synth(0.14, t => {
  const f = 180 + 900 * Math.exp(-t * 28);          // fast downward sweep: the "pew"
  const env = Math.pow(1 - t / 0.14, 1.5);
  return (Math.sin(2 * Math.PI * f * t) > 0 ? 0.8 : -0.8) * 0.22 * env; // square-ish
});
const boom = lowpass(synth(0.38, t => {
  const env = Math.exp(-t * 8);
  return (rnd() * 0.9 + Math.sin(2 * Math.PI * (70 * Math.exp(-t * 2)) * t) * 0.5) * 0.55 * env;
}), 10);
const wreck = (() => {
  const noise = lowpass(synth(0.75, t => rnd() * Math.pow(1 - t / 0.75, 1.4) * 0.6), 26);
  const rumble = synth(0.75, t => Math.sin(2 * Math.PI * (150 - 110 * (t / 0.75)) * t) * (1 - t / 0.75) * 0.35);
  return noise.map((v, i) => v + rumble[i]);
})();
const notes = (list, len, amp) => synth(len * list.length, (t, i) => {
  const k = Math.min(list.length - 1, Math.floor(t / len));
  const lt = t - k * len;
  const env = Math.min(1, lt / 0.008) * Math.exp(-lt * 6);
  return Math.sin(2 * Math.PI * list[k] * t) * amp * env;
});
const levelUp = notes([660, 880, 1320], 0.09, 0.3);
const gameOver = notes([392, 311, 262], 0.18, 0.32);    // descending minor: G4 → E♭4 → C4

// -------------------------------------------------------------------- writing

const files = {
  '飞船.svg': ship,
  '火焰.svg': flame,
  '小行星大.svg': rock(76, 70),
  '小行星中.svg': rock(44, 40),
  '小行星小.svg': rock(22, 20),
  '子弹.svg': bullet,
  '火花1.svg': sparks[0],
  '火花2.svg': sparks[1],
  '火花3.svg': sparks[2],
  '白闪.svg': flashSheet,
  '星空.svg': starfield
};
const wavs = {
  '激光.wav': laser,
  '爆炸.wav': boom,
  '沉船.wav': wreck,
  '升级.wav': levelUp,
  '游戏结束.wav': gameOver
};

for (const [name, content] of Object.entries(files)) {
  fs.writeFileSync(path.join(dir, name), content, 'utf8');
  console.log('wrote', name, `${Buffer.byteLength(content)} bytes`);
}
for (const [name, samples] of Object.entries(wavs)) {
  const buf = pcmWav(samples);
  fs.writeFileSync(path.join(dir, name), buf);
  console.log('wrote', name, `${buf.length} bytes (${(samples.length / RATE).toFixed(2)}s)`);
}
console.log(`done: ${Object.keys(files).length} svg + ${Object.keys(wavs).length} wav -> ${path.relative(process.cwd(), dir)}`);
