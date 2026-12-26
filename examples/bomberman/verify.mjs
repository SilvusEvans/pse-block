import fs from 'fs';
import {fileURLToPath} from 'url';
import {createRequire} from 'node:module';
import {buildFromSource} from '../../src/build.js';

const require = createRequire(import.meta.url);
const VM = require('scratch-vm').default || require('scratch-vm');
const src = fs.readFileSync(fileURLToPath(new URL('./bomberman-zh-Hans.pseudo', import.meta.url)), 'utf8');
const baseDir = fileURLToPath(new URL('./', import.meta.url));
const r = await buildFromSource(src, {baseDir});
if (r.problems.length) { console.error('PROBLEMS:', r.problems); process.exit(1); }

const vm = new VM();
await vm.loadProject(r.buffer);
vm.runtime.currentStepTime = 32;
const errors = [];
vm.runtime.on('PROJECT_RUN_ERROR', e => errors.push(e && (e.message || String(e))));
const stage = () => vm.runtime.getTargetForStage();
const gvar = n => { const v = Object.values(stage().variables).find(x => x.name === n); return v && v.value; };
const glist = n => { const v = Object.values(stage().variables).find(x => x.name === n); return v && v.value; };
const enemyClones = () => vm.runtime.targets.filter(t => t.getName() === '敌人' && !t.isOriginal);
const sleep = ms => new Promise(res => setTimeout(res, ms));
const press = (k, d) => vm.postIOData('keyboard', {key: k, isDown: d});
const run = async (n) => { for (let i = 0; i < n; i++) { vm.runtime._step(); await sleep(10); } };

let ok = true;
const assert = (cond, msg) => { console.log((cond ? '✓' : '✗') + ' ' + msg); if (!cond) ok = false; };

vm.greenFlag();
await run(30);
assert(errors.length === 0, '绿旗启动无运行时错误');
assert(glist('地图') && glist('地图').length === 143, `地图生成 143 格 (实际 ${glist('地图') && glist('地图').length})`);
assert(enemyClones().length === 4, `敌人克隆 4 个 (实际 ${enemyClones().length})`);
assert(gvar('敌人数') === 3, `敌人数=3 (实际 ${gvar('敌人数')})`);
assert(gvar('玩家格') === 15, `玩家起点格=15 (实际 ${gvar('玩家格')})`);

// --- 敌人 AI：初始化后存活敌人应开始移动（坐标随时间变化）---
const alive = () => enemyClones().filter(t => { const v = Object.values(t.variables).find(x=>x.name==='存活'); return v && v.value === 1; });
const ep0 = alive().map(t => [t.x, t.y]);
await run(240);
const ep1 = alive().map(t => [t.x, t.y]);
const moved = ep0.filter((p,i) => ep1[i] && (p[0] !== ep1[i][0] || p[1] !== ep1[i][1])).length;
assert(moved >= 1, `敌人 AI 有移动（存活 ${ep0.length} 个，${moved} 个发生位移）`);

// --- 移动测试：按住右方向键，玩家格应增加 ---
const g0 = gvar('玩家格');
press('ArrowRight', true);
await run(120);
press('ArrowRight', false);
const g1 = gvar('玩家格');
assert(g1 > g0, `按右键后玩家格前进 ${g0} -> ${g1}`);

// --- 放炸弹测试：按住空格，炸弹格应出现 ---
press(' ', true);
await run(20);
press(' ', false);
const bombCount = glist('炸弹格') ? glist('炸弹格').length : 0;
assert(bombCount >= 1, `放炸弹后炸弹格列表非空 (长度 ${bombCount})`);

// --- 爆炸测试：等待炸弹时长(60帧*0.03s≈1.8s)+爆炸时长，爆炸格应清空 ---
await run(220);
const flameLen = glist('爆炸格') ? glist('爆炸格').length : 0;
assert(flameLen === 0, `爆炸结束后爆炸格清空 (长度 ${flameLen})`);
assert(gvar('炸弹计数') === 0, `炸弹计数归零 (实际 ${gvar('炸弹计数')})`);

// --- 胜利/失败覆盖层：状态变量存在 ---
assert([0,1,2].includes(gvar('状态')), `状态变量合法 (=${gvar('状态')})`);

// --- 爆炸范围：火力 = 2，十字方向最多各 2 格 ---
// 重开一局，在玩家起点周围清出空地，放一颗炸弹后走开，逐帧采样火焰的曼哈顿距离。
vm.greenFlag();
await run(30);
assert(gvar('火力') === 2, `火力 = 2 (实际 ${gvar('火力')})`);
const COLS = 13, ROWS = 11;
const mapVar = Object.values(stage().variables).find(x => x.name === '地图');
const pcell = gvar('玩家格');
const pr0 = Math.floor((pcell - 1) / COLS), pc0 = (pcell - 1) % COLS;
for (let dr = -3; dr <= 3; dr++) for (let dc = -3; dc <= 3; dc++) {
  const rr = pr0 + dr, cc = pc0 + dc;
  if (rr >= 0 && rr < ROWS && cc >= 0 && cc < COLS) mapVar.value[rr * COLS + cc] = 0;
}
press(' ', true); await run(4); press(' ', false);
const bombCell = (glist('炸弹格') || [])[0];
const br0 = Math.floor((bombCell - 1) / COLS), bc0 = (bombCell - 1) % COLS;
press('ArrowRight', true); await run(140); press('ArrowRight', false); // 走出爆炸范围，免得被自己炸死后地图重置
let maxD = 0, flameFrames = 0, best = [];
for (let i = 0; i < 260; i++) {
  vm.runtime._step(); await sleep(8);
  const fl = glist('爆炸格') || [];
  if (fl.length) {
    flameFrames++;
    // 必须 copy：glist 拿到的是 VM 内部数组本身，下一帧会被原地清空
    if (fl.length > best.length) best = fl.slice();
  }
  for (const cell of fl) {
    const rr = Math.floor((cell - 1) / COLS), cc = (cell - 1) % COLS;
    maxD = Math.max(maxD, Math.abs(rr - br0) + Math.abs(cc - bc0));
  }
}
assert(flameFrames > 0, '炸弹确实炸出了火焰');
assert(maxD === 2, `爆炸向上下左右各扩展 2 格（炸弹格 ${bombCell}，火焰 ${JSON.stringify(best)}，最远 ${maxD} 格）`);

// --- 本体初始可见性：只有玩家默认可见 ---
const visibleAtLoad = r.project.targets.filter(t => !t.isStage && t.visible).map(t => t.name);
assert(JSON.stringify(visibleAtLoad) === JSON.stringify(['玩家']), `打开工程时只有玩家可见 (实际 ${JSON.stringify(visibleAtLoad)})`);

console.log('\n运行时错误(最终):', errors.length ? errors : '无');
if (ok && errors.length === 0) console.log('✅ 实跑验证全部通过');
else { console.log('❌ 存在失败项'); process.exit(2); }
