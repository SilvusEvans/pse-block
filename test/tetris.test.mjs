// 俄罗斯方块的「真的能玩」断言：在真 scratch-vm 里点绿旗、按真键盘、读运行时状态。
// examples/ 下的通用用例只跑 3 步，证明不了消行、四连消、堆到顶这些分支，
// 所以这里像贪吃蛇那样单独钉一套。
//
// 关于计时：主循环里有 等待(0.03)，靠真实墙钟推进；无头跑时每 _step() 只花几微秒，
// 30ms 永远等不到，循环会卡死。所以这里把 runtime.updateCurrentMSecs 换成自走时钟
// （每步 +50ms），只影响 wait 用的栈计时器，不改变调度器本身的行为——
// 一步 = 主循环转一圈，正好用来逐帧断言。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {buildFromSource} from '../src/build.js';

const require = createRequire(import.meta.url);
const VM = require('scratch-vm').default || require('scratch-vm');
const EXAMPLES_DIR = fileURLToPath(new URL('../examples/', import.meta.url));
const SRC = fileURLToPath(new URL('../examples/tetris-en.pseudo', import.meta.url));

async function boot () {
  const built = await buildFromSource(fs.readFileSync(SRC, 'utf8'), {baseDir: EXAMPLES_DIR});
  assert.deepEqual(built.problems, [], built.problems.join('\n'));
  const vm = new VM();
  await vm.loadProject(built.buffer);
  let fakeMs = Date.now();
  vm.runtime.updateCurrentMSecs = () => { fakeMs += 50; vm.runtime.currentMSecs = fakeMs; };
  vm.runtime.currentStepTime = 2000;
  const errors = [];
  vm.runtime.on('PROJECT_RUN_ERROR', e => errors.push(e && (e.message || String(e))));
  const step = n => { for (let i = 0; i < n; i++) vm.runtime._step(); };

  const stage = vm.runtime.getTargetForStage();
  const data = name => Object.values(stage.variables).find(x => x.name === name);
  const variable = name => { const v = data(name); return v && v.value; };
  const list = name => { const v = data(name); return v && v.value; };
  const setVar = (name, value) => { data(name).value = value; };
  const num = name => Number(variable(name));
  const board = () => list('board').map(Number);
  const filled = () => board().filter(v => v !== 0).length;
  const named = name => vm.runtime.targets.filter(t => t.getName() === name).length;
  const key = (k, isDown) => vm.postIOData('keyboard', {key: k, isDown});
  const tap = (k, n = 2) => { key(k, true); step(n); key(k, false); step(1); };
  const hardDrop = () => tap(' ', 3); // 硬降有 8 帧冷却，按住 3 帧刚好掉一块
  const line = (r, vals) => vals.forEach((v, c) => { list('board')[r * 10 + c] = v; });
  const clearBoard = () => { const b = list('board'); for (let i = 0; i < b.length; i++) b[i] = 0; };
  const colExtent = () => {
    const cols = list('shape').map((v, i) => (String(v) === '1' ? i % 4 : null)).filter(v => v !== null);
    return {min: Math.min(...cols), max: Math.max(...cols)};
  };

  vm.greenFlag();
  step(6);
  return {vm, step, variable, list, setVar, num, board, filled, named, tap, hardDrop, line, clearBoard, colExtent, errors};
}

test('tetris: the green flag builds the board, the piece pool and the HUD clones', async () => {
  const t = await boot();
  assert.deepEqual(t.errors, [], `绿旗报错：${t.errors.join('; ')}`);
  assert.equal(t.list('board').length, 200, 'board应有 200 格');
  assert.equal(t.list('shape').length, 16, 'shape应有 16 格');
  assert.deepEqual(t.list('digit_weights').map(Number), [1, 10, 100, 1000, 10000], '数digit_weights重表不对');
  assert.equal(t.filled(), 0, '开局board应该是空的');
  assert.equal(t.num('piece_x'), 3, '出生列应为 3');
  assert.equal(t.num('piece_y'), -1, '出生行应为 -1');
  assert.ok(t.num('piece_type') >= 1 && t.num('piece_type') <= 7, `piece_type越界：${t.num('piece_type')}`);
  // 克隆池：格子 1+200、方块 1+4、预览 1+4、数字 1+10
  assert.equal(t.named('cell'), 201, `格子克隆数应为 200，实得 ${t.named('cell') - 1}`);
  assert.equal(t.named('block_cell'), 5, '方块应有 4 个克隆体');
  assert.equal(t.named('preview'), 5, '预览应有 4 个克隆体');
  assert.equal(t.named('digit'), 11, '数字应有 10 个克隆体');
  assert.ok(t.vm.runtime.targets.length <= 300, `克隆体总数 ${t.vm.runtime.targets.length} 超上限`);
});

test('tetris: the falling piece renders on the very first frames (warp, not one cell per frame)', async () => {
  const t = await boot();
  // 刷新方块 每帧广播一次，渲染块必须是 不刷新：否则 16 圈的循环每帧被广播重启，方块永远画不出来
  const clones = t.vm.runtime.targets.filter(x => x.getName() === 'block_cell').slice(1);
  const drawn = clones.filter(x => x.visible);
  assert.equal(drawn.length, 4, `4 个方块克隆体都应画出来，实得 ${drawn.length}`);
  const spots = drawn.map(x => `${Math.round(x.x)},${Math.round(x.y)}`).sort();
  assert.equal(new Set(spots).size, 4, `4 个格子位置不该重合：${spots.join(' / ')}`);
  const preview = t.vm.runtime.targets.filter(x => x.getName() === 'preview').slice(1);
  assert.equal(preview.filter(x => x.visible).length, 4, '预览也该把下一根画出来');
});

test('tetris: left/right stop at the walls, rotate cycles back after four turns', async () => {
  const t = await boot();
  const x0 = t.num('piece_x');
  t.tap('ArrowLeft');
  assert.equal(t.num('piece_x'), x0 - 1, '按左应左移一格');

  for (let i = 0; i < 14; i++) t.tap('ArrowLeft');
  const ext = t.colExtent();
  assert.equal(t.num('piece_x'), 0 - ext.min, `贴左墙时 piece_x 应为 ${0 - ext.min}，实得 ${t.num('piece_x')}`);
  for (let i = 0; i < 16; i++) t.tap('ArrowRight');
  assert.equal(t.num('piece_x'), 9 - ext.max, `贴右墙时 piece_x 应为 ${9 - ext.max}，实得 ${t.num('piece_x')}`);

  for (let i = 0; i < 8; i++) t.tap('ArrowLeft'); // 回到场地中间，免得踢墙干扰
  const rot0 = t.list('shape').join('');
  t.tap('ArrowUp');
  assert.equal(t.num('rotation'), 1, 'rotation应为 1');
  if (t.num('piece_type') === 2) {
    assert.equal(t.list('shape').join(''), rot0, 'O 型方块转一次shape不该变');
  } else {
    assert.notEqual(t.list('shape').join(''), rot0, '按上应改变shape');
  }
  for (let i = 0; i < 3; i++) t.tap('ArrowUp');
  assert.equal(t.num('rotation'), 0, '转四次应回到出生态');
  assert.equal(t.list('shape').join(''), rot0, '转四次shape应还原');
});

test('tetris: hard drop locks four cells onto the board', async () => {
  const t = await boot();
  t.clearBoard();
  t.hardDrop();
  assert.equal(t.filled(), 4, `落定后board应有 4 格，实得 ${t.filled()}`);
  assert.ok(t.board().slice(190, 200).some(v => v !== 0), '落定的方块没有到底行');
  assert.deepEqual(t.errors, [], `硬降报错：${t.errors.join('; ')}`);
});

test('tetris: a full bottom row clears and pays 100', async () => {
  const t = await boot();
  const score = t.num('score');
  const lines = t.num('lines_cleared');
  t.clearBoard();
  t.line(19, [1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  t.hardDrop();
  assert.equal(t.num('lines_cleared'), lines + 1, `应消掉 1 行，实得 ${t.num('lines_cleared') - lines}`);
  assert.equal(t.num('score'), score + 100, `消 1 行应得 100 分，实得 ${t.num('score') - score}`);
  assert.equal(t.num('level'), 1, '消 10 行才升级');
  assert.equal(t.filled(), 4, `消行后只该剩刚落下的 4 格，实得 ${t.filled()}`);
});

test('tetris: a vertical I clears four rows at once and pays 800', async () => {
  const t = await boot();
  // 写死下一根是 I，再硬降一次把它变成当前方块
  t.setVar('next_type', 1);
  t.hardDrop();
  assert.equal(t.num('piece_type'), 1, '下一根应是 I');
  assert.equal(t.num('rotation'), 0, '新方块应回到出生态');
  assert.equal(t.num('piece_x'), 3, '新方块应回到出生列');
  // 底四行只留第 5 列空缺，竖着的 I 正好补上
  t.clearBoard();
  for (let r = 16; r <= 19; r++) t.line(r, [1, 1, 1, 1, 1, 0, 1, 1, 1, 1]);
  t.tap('ArrowUp'); // I 转成竖的：4x4 框第 2 列，落到board第 5 列
  assert.equal(t.num('rotation'), 1, 'I 应转成竖直rotation');
  const score = t.num('score');
  const lines = t.num('lines_cleared');
  t.hardDrop();
  assert.equal(t.num('lines_cleared'), lines + 4, `应一次消 4 行，实得 ${t.num('lines_cleared') - lines}`);
  assert.equal(t.num('score'), score + 800, `四连消应得 800 分，实得 ${t.num('score') - score}`);
  assert.equal(t.filled(), 0, `四连消后board该清空，实得 ${t.filled()} 格`);
});

test('tetris: stacking to the ceiling ends the game', async () => {
  const t = await boot();
  t.clearBoard();
  let drops = 0;
  while (t.num('game_over') !== 1 && drops < 60) { t.hardDrop(); drops++; }
  assert.equal(t.num('game_over'), 1, `连续硬降 ${drops} 次仍未结束`);
  assert.ok(drops > 5, `只硬降 ${drops} 次就结束，落定逻辑可疑`);
  assert.deepEqual(t.errors, [], `运行期报错：${t.errors.join('; ')}`);
  const bad = t.board().filter(v => v < 0 || v > 7);
  assert.equal(bad.length, 0, `board出现越界值：${[...new Set(bad)].join(',')}`);
});
