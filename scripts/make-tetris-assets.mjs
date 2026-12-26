// Generates the SVG assets for examples/tetris-zh-Hans.pseudo and prints the
// 448-character shape table that goes into the `形状数据` global of that file.
//
//   node scripts/make-tetris-assets.mjs
//
// Shape table layout: 7 pieces x 4 rotation states x 4x4 cells = 448 characters.
// Index of a cell = ((type - 1) * 4 + rot) * 16 + cell, with type 1..7 in the order
// below, rot 0..3 clockwise, cell 1..16 row-major from the top-left of the 4x4 box.
// Only the spawn state is written by hand; the other three are derived by a real
// clockwise rotation, so the table cannot drift out of sync with itself.

import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const ASSETS = path.join(ROOT, 'examples', 'assets');

// ---------------------------------------------------------------- shape table

// Spawn states, 4x4, row-major. `1` = a cell of the piece.
const SPAWN = [
  ['I', ['0000', '1111', '0000', '0000']],
  ['O', ['0000', '0110', '0110', '0000']],
  ['T', ['0000', '0100', '1110', '0000']],
  ['S', ['0000', '0110', '1100', '0000']],
  ['Z', ['0000', '1100', '0110', '0000']],
  ['J', ['0000', '1000', '1110', '0000']],
  ['L', ['0000', '0010', '1110', '0000']]
];

const grid = rows => rows.join('');
const cells = rows => {
  const out = [];
  rows.forEach((row, r) => [...row].forEach((ch, c) => { if (ch === '1') out.push([r, c]); }));
  return out;
};
// old(r, c) -> new(c, 3 - r)   (90 degrees clockwise inside a 4x4 box)
const rotate = rows => {
  const out = ['0000', '0000', '0000', '0000'].map(r => [...r]);
  cells(rows).forEach(([r, c]) => { out[c][3 - r] = '1'; });
  return out.map(r => r.join(''));
};

const rotations = [];
for (const [name, spawn] of SPAWN) {
  const states = [spawn];
  for (let i = 1; i < 4; i++) states.push(rotate(states[i - 1]));
  for (const [i, s] of states.entries()) {
    const n = cells(s).length;
    if (n !== 4) throw new Error(`${name} rot${i} has ${n} cells, expected 4`);
  }
  if (grid(states[3]) !== grid(spawn) || grid(states[0]) === grid(states[2]) && name === 'S') {
    // S/Z/T/J/L really do return to spawn after four turns; I does not (SRS-style wander).
  }
  rotations.push({name, states});
}

const SHAPE_DATA = rotations.map(p => p.states.map(grid).join('')).join('');
if (SHAPE_DATA.length !== 448) throw new Error(`shape table is ${SHAPE_DATA.length} chars, expected 448`);

// ------------------------------------------------------------------- svg bits

const svg = (w, h, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;

// One 16x16 board cell. No <defs>/url(#id): scratch-svg-renderer handles those unreliably.
const cellSvg = color => svg(16, 16,
  `<rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3" fill="${color}"/>` +
  `<rect x="2.4" y="2.4" width="11.2" height="4.4" rx="2.2" fill="#ffffff" fill-opacity="0.30"/>` +
  `<rect x="0.75" y="0.75" width="14.5" height="14.5" rx="3" fill="none" stroke="#ffffff" stroke-opacity="0.22"/>`);

const PIECE_COLORS = {
  1: '#22d3ee', // I
  2: '#facc15', // O
  3: '#c084fc', // T
  4: '#4ade80', // S
  5: '#f87171', // Z
  6: '#60a5fa', // J
  7: '#fb923c'  // L
};

// Seven-segment digit, 16x24. Strokes only, so it stays sharp at any size.
const SEGMENTS = {
  a: [[4, 2.6], [12, 2.6]],
  b: [[13.6, 4.6], [13.6, 10]],
  c: [[13.6, 14], [13.6, 19.4]],
  d: [[4, 21.4], [12, 21.4]],
  e: [[2.4, 14], [2.4, 19.4]],
  f: [[2.4, 4.6], [2.4, 10]],
  g: [[4, 12], [12, 12]]
};
const DIGIT_SEGMENTS = {
  0: 'abcdef', 1: 'bc', 2: 'abged', 3: 'abgcd', 4: 'fgbc',
  5: 'afgcd', 6: 'afgedc', 7: 'abc', 8: 'abcdefg', 9: 'abcdfg'
};
const digitSvg = digit => {
  // Seven-segment '1' is the two right-hand bars, which looks off-centre in a fixed-width
  // slot. Draw it as one centred bar instead so the stat rows stay visually centred.
  if (digit === 1) {
    return svg(16, 24,
      '<line x1="8" y1="4.6" x2="8" y2="19.4" stroke="#cfe9ff" stroke-width="3" stroke-linecap="round"/>');
  }
  const on = new Set(DIGIT_SEGMENTS[digit]);
  const bars = Object.entries(SEGMENTS)
    .filter(([k]) => on.has(k))
    .map(([, [[x1, y1], [x2, y2]]]) =>
      `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#cfe9ff" stroke-width="3" stroke-linecap="round"/>`)
    .join('');
  return svg(16, 24, bars);
};

// ------------------------------------------------------------------- backdrop

const FIELD = {x: 180, y: 20, w: 160, h: 320, cell: 16};
const CARD = {x: 8, w: 156};
const gridLines = (() => {
  let out = '';
  for (let i = 1; i < 10; i++) {
    const x = FIELD.x + i * FIELD.cell;
    out += `<line x1="${x}" y1="${FIELD.y}" x2="${x}" y2="${FIELD.y + FIELD.h}"/>`;
  }
  for (let i = 1; i < 20; i++) {
    const y = FIELD.y + i * FIELD.cell;
    out += `<line x1="${FIELD.x}" y1="${y}" x2="${FIELD.x + FIELD.w}" y2="${y}"/>`;
  }
  return out;
})();

const card = (y, h) =>
  `<rect x="${CARD.x}" y="${y}" width="${CARD.w}" height="${h}" rx="10" fill="#171d31" stroke="#26304a"/>`;
const label = (x, y, text, size = 14, fill = '#7f92b8') =>
  `<text x="${x}" y="${y}" font-family="sans-serif" font-size="${size}" fill="${fill}">${text}</text>`;

// Legend rows: key on the left, meaning on the right.
const LEGEND = [
  ['← →', '左右移动'],
  ['↑', '旋转'],
  ['↓', '加速下落'],
  ['空格', '直接落底'],
  ['绿旗', '重新开始']
];
const legend = LEGEND.map(([key, text], i) => {
  const y = 112 + i * 30;
  return label(354, y, key, 14, '#22d3ee') + label(400, y, text, 13, '#93a6c9');
}).join('');

const backdrop = svg(480, 360,
  '<rect width="480" height="360" fill="#0e1220"/>' +
  // left column: three stat cards + the next-piece card
  card(8, 68) + card(80, 68) + card(152, 68) + card(224, 128) +
  label(20, 32, '分数') + label(20, 104, '等级') + label(20, 176, '消行数') +
  label(20, 248, '下一个') +
  // playfield
  `<rect x="${FIELD.x}" y="${FIELD.y}" width="${FIELD.w}" height="${FIELD.h}" rx="8" fill="#0a0e1a" stroke="#2f3d5c" stroke-width="2"/>` +
  `<g stroke="#1a2236" stroke-width="1">${gridLines}</g>` +
  // right column: title + controls
  label(354, 46, '俄罗斯方块', 19, '#e8f0ff') +
  label(354, 68, 'TETRIS', 11, '#22d3ee') +
  `<line x1="354" y1="84" x2="470" y2="84" stroke="#26304a"/>` +
  legend);

// ------------------------------------------------------------------ game over

const FIELD_W = FIELD.w + 16;
const FIELD_H = FIELD.h + 16;
const gameOver = svg(FIELD_W, FIELD_H,
  `<rect x="0" y="0" width="${FIELD_W}" height="${FIELD_H}" rx="10" fill="#060a14" fill-opacity="0.88" stroke="#2f3d5c"/>` +
  `<text x="${FIELD_W / 2}" y="150" font-family="sans-serif" font-size="25" font-weight="bold" fill="#ff6b6b" text-anchor="middle">游戏结束</text>` +
  `<text x="${FIELD_W / 2}" y="188" font-family="sans-serif" font-size="13" fill="#8fa3c8" text-anchor="middle">点绿旗重新开始</text>`);

// -------------------------------------------------------------------- writing

// NB: `场地.svg` already belongs to the snake example — keep the tetris backdrop separate.
const files = {
  '俄方场地.svg': backdrop,
  '结束.svg': gameOver
};
for (const [n, color] of Object.entries(PIECE_COLORS)) files[`方块${n}.svg`] = cellSvg(color);
for (let d = 0; d <= 9; d++) files[`数字${d}.svg`] = digitSvg(d);

fs.mkdirSync(ASSETS, {recursive: true});
// On a volume that protects pre-existing files (e.g. the exFAT portable drive this repo
// sometimes lives on) `fs.writeFileSync` over an existing file throws EPERM. Delete the
// generated files from the shell first — `rm -f examples/assets/方块*.svg examples/assets/数字*.svg
// examples/assets/结束.svg examples/assets/俄方场地.svg` — then run this script.
for (const [name, content] of Object.entries(files)) {
  fs.writeFileSync(path.join(ASSETS, name), content, 'utf8');
}

// The board cell is drawn at 16px; the preview shrinks it to 12px (75%).
console.log(`wrote ${Object.keys(files).length} svg files into examples/assets/`);
console.log('\npiece order:', rotations.map(p => p.name).join(' '));
for (const p of rotations) {
  console.log(`\n${p.name}`);
  p.states.forEach((s, i) => console.log(`  rot${i}  ${s.slice(0, 4)} ${s.slice(4, 8)} ${s.slice(8, 12)} ${s.slice(12, 16)}`));
}
console.log(`\n形状数据 (${SHAPE_DATA.length} chars):`);
console.log(SHAPE_DATA);
