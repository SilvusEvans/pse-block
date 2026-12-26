import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.join(here, 'assets', 'bomberman');
fs.mkdirSync(dir, {recursive: true});

// All assets are vector SVG (no <defs>/<pattern>, no xml declaration, width/height numeric).
const svg = (w, h, body) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;

const files = {
  // 1) floor, 2) solid wall, 3) destructible brick, 4) exit portal
  '地板.svg': svg(19, 19,
    `<rect width="19" height="19" fill="#2a2f45"/>` +
    `<rect x="1" y="1" width="17" height="17" rx="2" fill="#3a4170" stroke="#23283f" stroke-width="1"/>`),
  '墙.svg': svg(19, 19,
    `<rect width="19" height="19" fill="#3c4056"/>` +
    `<rect x="2" y="2" width="15" height="15" rx="2" fill="#8a90b0" stroke="#2b2f44" stroke-width="1.5"/>` +
    `<rect x="5" y="5" width="4" height="4" rx="1" fill="#5b6079"/>` +
    `<rect x="10" y="10" width="4" height="4" rx="1" fill="#5b6079"/>`),
  '砖.svg': svg(19, 19,
    `<rect width="19" height="19" fill="#5a2c14"/>` +
    `<rect x="1" y="1" width="17" height="7" rx="1" fill="#c8632e"/>` +
    `<rect x="1" y="10" width="8" height="8" rx="1" fill="#c8632e"/>` +
    `<rect x="10" y="10" width="8" height="8" rx="1" fill="#c8632e"/>`),
  '出口.svg': svg(19, 19,
    `<rect width="19" height="19" fill="#1b5e20"/>` +
    `<circle cx="9.5" cy="9.5" r="7" fill="#43d65a" stroke="#a6ffb0" stroke-width="1.5"/>` +
    `<circle cx="9.5" cy="9.5" r="3" fill="#0b3d12"/>`),
  // bomb pulse frames
  '炸弹1.svg': svg(19, 19,
    `<circle cx="9.5" cy="11" r="6.5" fill="#161616" stroke="#000" stroke-width="1"/>` +
    `<rect x="9" y="2" width="2" height="4" rx="1" fill="#8a5a2b"/>` +
    `<circle cx="9.5" cy="11" r="2.5" fill="#3a3a3a"/>`),
  '炸弹2.svg': svg(19, 19,
    `<circle cx="9.5" cy="11" r="6.5" fill="#242424" stroke="#000" stroke-width="1"/>` +
    `<rect x="9" y="2" width="2" height="4" rx="1" fill="#8a5a2b"/>` +
    `<circle cx="7.5" cy="9" r="2" fill="#5a5a5a"/>` +
    `<circle cx="11" cy="13" r="1.5" fill="#5a5a5a"/>`),
  '炸弹3.svg': svg(19, 19,
    `<circle cx="9.5" cy="11" r="6.5" fill="#3a1414" stroke="#000" stroke-width="1"/>` +
    `<rect x="9" y="2" width="2" height="4" rx="1" fill="#8a5a2b"/>` +
    `<circle cx="9.5" cy="11" r="3.2" fill="#ff5a3c"/>`),
  // explosion flame
  '火焰.svg': svg(19, 19,
    `<circle cx="9.5" cy="9.5" r="8.5" fill="#ffd24a"/>` +
    `<circle cx="9.5" cy="9.5" r="5.5" fill="#ff7a1a"/>` +
    `<circle cx="9.5" cy="9.5" r="2.5" fill="#fff2b0"/>`),
  // player (blue bomber)
  '玩家.svg': svg(19, 19,
    `<circle cx="9.5" cy="10.5" r="7" fill="#2f7be0" stroke="#10346e" stroke-width="1.5"/>` +
    `<rect x="4" y="3" width="11" height="4" rx="2" fill="#ffffff"/>` +
    `<circle cx="7" cy="5" r="1.3" fill="#10346e"/>` +
    `<circle cx="12" cy="5" r="1.3" fill="#10346e"/>`),
  // enemy (red slime)
  '敌人.svg': svg(19, 19,
    `<path d="M2 15 Q2 4 9.5 4 Q17 4 17 15 Z" fill="#e23b3b" stroke="#7a1414" stroke-width="1.5"/>` +
    `<circle cx="7" cy="10" r="1.8" fill="#fff"/>` +
    `<circle cx="12" cy="10" r="1.8" fill="#fff"/>` +
    `<circle cx="7" cy="10" r="0.9" fill="#000"/>` +
    `<circle cx="12" cy="10" r="0.9" fill="#000"/>`),
  // overlays
  '失败.svg': svg(240, 90,
    `<rect x="20" y="20" width="200" height="50" rx="12" fill="#7a1010" stroke="#ff6b6b" stroke-width="3"/>` +
    `<text x="120" y="55" font-family="sans-serif" font-size="34" fill="#ffd0d0" text-anchor="middle">失败</text>`),
  '胜利.svg': svg(240, 90,
    `<rect x="20" y="20" width="200" height="50" rx="12" fill="#0d5e2a" stroke="#5dffa0" stroke-width="3"/>` +
    `<text x="120" y="55" font-family="sans-serif" font-size="34" fill="#d0ffe0" text-anchor="middle">胜利</text>`),
  // stage background
  '场地.svg': svg(480, 360,
    `<rect width="480" height="360" fill="#0e1220"/>` +
    `<rect x="118" y="128" width="244" height="224" rx="6" fill="#10141f" stroke="#2f3d5c" stroke-width="2"/>`)
};

for (const [name, content] of Object.entries(files)) {
  fs.writeFileSync(path.join(dir, name), content);
  console.log('wrote', name);
}
console.log('done', Object.keys(files).length, 'files');
