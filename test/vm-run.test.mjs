import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {buildFromSource} from '../src/build.js';
import {packSb3} from '../src/core/project.js';
import {EXT_META} from '../src/core/catalog.js';

const require = createRequire(import.meta.url);
const VM = require('scratch-vm').default || require('scratch-vm');
const EXAMPLES_DIR = fileURLToPath(new URL('../examples/', import.meta.url));

async function runProject (src, {steps = 60, workMs = 10000, baseDir} = {}) {
  const r = await buildFromSource(src, baseDir ? {baseDir} : {});
  assert.deepEqual(r.problems, [], r.problems.join('\n'));
  let buffer = r.buffer;
  const remote = r.project.extensions.filter(id => !(EXT_META[id] && EXT_META[id].builtin));
  if (remote.length) {
    for (const t of r.project.targets) {
      for (const b of Object.values(t.blocks)) {
        if (remote.some(id => b.opcode.startsWith(id + '_'))) {
          b.opcode = 'control_noop';
          b.inputs = {};
          b.fields = {};
        }
      }
    }
    r.project.extensions = r.project.extensions.filter(id => !remote.includes(id));
    delete r.project.extensionURLs;
    buffer = await packSb3(r.project, r.assets);
  }
  const vm = new VM();
  await vm.loadProject(buffer);
  vm.runtime.currentStepTime = workMs;
  const errors = [];
  vm.runtime.on('PROJECT_RUN_ERROR', e => errors.push(e && (e.message || String(e))));
  vm.greenFlag();
  for (let i = 0; i < steps; i++) vm.runtime._step();
  const stage = vm.runtime.getTargetForStage();
  const data = name => Object.values(stage.variables).find(x => x.name === name);
  const variable = name => { const v = data(name); return v && v.value; };
  const list = name => { const v = data(name); return v && v.value; };
  const sprite = name => vm.runtime.targets.map(t => t.getName()).includes(name);
  return {vm, stage, variable, list, sprite, errors, targetCount: vm.runtime.targets.length};
}

test('VM execution: repeat + arithmetic + global variable', async () => {
  const {variable, errors} = await runProject('global count = 0\n\nsprite main:\n  when green flag clicked:\n    repeat (3):\n      count = count + 2\n');
  assert.deepEqual(errors, []);
  assert.equal(Number(variable('count')), 6);
});

test('VM execution: broadcast triggers a hat in another sprite', async () => {
  const src = 'global count = 0\n\nsprite main:\n  when green flag clicked:\n    repeat (3):\n      count = count + 2\n    broadcast("done")\n\nsprite receiver:\n  when I receive("done"):\n    count = count + 100\n';
  const {variable, errors} = await runProject(src);
  assert.deepEqual(errors, []);
  assert.equal(Number(variable('count')), 106, 'the receiving hat was not triggered');
});

test('VM execution: custom block with arguments is really invoked', async () => {
  const src = 'global result = 0\n\nsprite main:\n  def square(n: num):\n    result = n * n\n  when green flag clicked:\n    square(7)\n';
  const {variable, errors} = await runProject(src);
  assert.deepEqual(errors, []);
  assert.equal(Number(variable('result')), 49);
});

test('VM execution: clone hat starts and accumulates', async () => {
  const src = 'global clone_count = 0\n\nsprite main:\n  private private_count = 0\n  when green flag clicked:\n    repeat (3):\n      create clone myself\n\n  when start as clone:\n    clone_count = clone_count + 1\n';
  const r = await runProject(src, {steps: 120});
  assert.deepEqual(r.errors, []);
  assert.equal(Number(r.variable('clone_count')), 3, 'all three clones should start');
  assert.ok(r.targetCount >= 4, `clones should become runtime targets: ${r.targetCount}`);
});

test('VM execution: conditionals, boolean blocks and lists', async () => {
  const src = 'global score = 0\nlist trace\n\nsprite main:\n  when green flag clicked:\n    repeat (4):\n      score = score + 1\n      if (score > 2):\n        add to list(score, trace)\n';
  const r = await runProject(src);
  assert.deepEqual(r.errors, []);
  assert.equal(Number(r.variable('score')), 4);
  assert.deepEqual(r.list('trace').map(Number), [3, 4], 'only the two rounds meeting the condition should enter the list');
});

test('hello-en.pseudo runs the green flag in a real VM without errors', async () => {
  const src = fs.readFileSync(new URL('../examples/hello-en.pseudo', import.meta.url), 'utf8');
  const r = await runProject(src, {steps: 3, workMs: 16});
  assert.deepEqual(r.errors, []);
});

test('every top-level example under examples/ passes self-check + schema and runs the green flag without errors where runnable', async () => {
  const dir = new URL('../examples/', import.meta.url);
  const files = fs.readdirSync(dir).filter(f => /\.pseudo$/i.test(f));
  assert.ok(files.length >= 5, `too few examples: ${files.join(',')}`);
  const parse = require('scratch-parser');
  const fn = parse.default || parse;
  for (const f of files) {
    const src = fs.readFileSync(new URL(f, dir), 'utf8');
    const built = await buildFromSource(src, {baseDir: EXAMPLES_DIR});
    assert.deepEqual(built.problems, [], `${f}: ${built.problems.join('; ')}`);
    await new Promise((resolve, reject) => {
      fn(built.buffer, false, err => err ? reject(new Error(`${f}: ${err.message}`)) : resolve());
    });
    if (built.extensions.includes('music')) continue;
    const r = await runProject(src, {steps: 3, workMs: 16, baseDir: EXAMPLES_DIR});
    assert.deepEqual(r.errors, [], `${f} green-flag run error: ${r.errors.join('; ')}`);
  }
});

test('VM loads real assets: costumes and sounds are accepted by the runtime', async () => {
  const src = fs.readFileSync(new URL('../examples/media-en.pseudo', import.meta.url), 'utf8');
  const built = await buildFromSource(src, {baseDir: EXAMPLES_DIR});
  const vm = new VM();
  await vm.loadProject(built.buffer);
  // media-en.pseudo uses sprite meteor (or first non-stage sprite)
  const spr = vm.runtime.targets.find(t => !t.isStage && t.getName() !== 'Stage');
  assert.ok(spr, 'a sprite was loaded');
  const costumes = spr.getCostumes();
  assert.ok(costumes.length >= 1);
  for (const c of costumes) assert.ok(['svg', 'png'].includes(c.dataFormat));
  const json = JSON.parse(vm.toJSON());
  const stored = json.targets.find(t => t.name === spr.getName());
  assert.deepEqual(stored.costumes.map(c => c.md5ext), built.project.targets.find(t => t.name === spr.getName()).costumes.map(c => c.md5ext));
});

const PEN_SRC = [
  'sprite pen_sprite:',
  '  when green flag clicked:',
  '    erase all()',
  '    pen down()',
  '    set pen size(5)',
  '    set pen color to("#00ff00")',
  '    change pen hue by(10)',
  '    stamp()',
  '    repeat (4):',
  '      move steps(20)',
  '    pen up()',
  ''
].join('\n');

test('VM execution: pen blocks all resolve to primitives in the real VM', async () => {
  const r = await buildFromSource(PEN_SRC);
  assert.deepEqual(r.problems, [], r.problems.join('\n'));
  const emitted = Object.values(r.project.targets[1].blocks).filter(b => b.opcode.startsWith('pen_')).map(b => b.opcode);
  assert.ok(emitted.length >= 7, `expected more than 7 pen blocks, got ${emitted.length}`);
  const vm = new VM();
  await vm.loadProject(r.buffer);
  const missing = emitted.filter(op => typeof vm.runtime._primitives[op] !== 'function');
  assert.deepEqual(missing, [], 'these pen opcodes are not blocks the real VM knows');
  assert.deepEqual(r.project.extensions, ['pen']);
  assert.equal(r.project.extensionURLs, undefined);
  const color = emitted.map(op => Object.values(r.project.targets[1].blocks).find(b => b.opcode === op))
    .find(b => b.opcode === 'pen_setPenColorToColor');
  assert.deepEqual(color.inputs.COLOR, [1, [9, '#00ff00']]);
  vm.runtime.currentStepTime = 10000;
  const errors = [];
  vm.runtime.on('PROJECT_RUN_ERROR', e => errors.push(e && (e.message || String(e))));
  vm.greenFlag();
  for (let i = 0; i < 40; i++) vm.runtime._step();
  assert.deepEqual(errors, []);
});

test('VM execution: list index dropdown and list contents', async () => {
  const src = [
    'global head_v = ""',
    'global last_v = ""',
    'global rand_v = ""',
    'global all_v = ""',
    'global len_v = 0',
    'global after_clear = 9',
    '',
    'sprite worker:',
    '  list queue',
    '  when green flag clicked:',
    '    add to list("alpha", queue)',
    '    add to list("beta", queue)',
    '    head_v = item of list(1, queue)',
    '    last_v = item of list("last", queue)',
    '    rand_v = item of list("random", queue)',
    '    all_v = list contents(queue)',
    '    len_v = length of list(queue)',
    '    replace item of list("last", "gamma", queue)',
    '    insert at of list(1, "delta", queue)',
    '    delete of list("all", queue)',
    '    after_clear = length of list(queue)',
    ''
  ].join('\n');
  const {variable, list, errors} = await runProject(src);
  assert.deepEqual(errors, []);
  assert.equal(variable('head_v'), 'alpha');
  assert.equal(variable('last_v'), 'beta');
  assert.ok(['alpha', 'beta'].includes(variable('rand_v')), `random index picked ${variable('rand_v')}`);
  assert.equal(variable('len_v'), 2);
  assert.equal(variable('all_v'), 'alpha beta');
  assert.equal(variable('after_clear'), 0);
  assert.deepEqual(list('queue'), [], 'the list should be empty after deleting all');
});

test('VM execution: infix != really compares', async () => {
  const src = [
    'global hits = 0',
    'global zero_hit = 0',
    '',
    'sprite main:',
    '  var n = 1',
    '  when green flag clicked:',
    '    repeat (4):',
    '      if (n != 3):',
    '        hits = hits + 1',
    '      n = n + 1',
    '    if (0 != 5):',
    '      zero_hit = 1',
    ''
  ].join('\n');
  const {variable, errors} = await runProject(src);
  assert.deepEqual(errors, []);
  assert.equal(Number(variable('hits')), 3, '!= was compiled as "left operand is truthy"');
  assert.equal(Number(variable('zero_hit')), 1);
});

test('VM execution: snake-en.pseudo is really playable (clones draw the body / eating food grows it / keys turn / biting itself ends)', async () => {
  const c = {
    file: 'snake-en.pseudo',
    n: {body: 'body', headX: 'headX', headY: 'headY', score: 'score', speed: 'speed', foodX: 'foodX', foodY: 'foodY',
      dx: 'dx', dy: 'dy', nextDx: 'nextDx', nextDy: 'nextDy', part: 'bodyPart'}
  };
  const src = fs.readFileSync(new URL(`../examples/${c.file}`, import.meta.url), 'utf8');
  const built = await buildFromSource(src, {baseDir: EXAMPLES_DIR});
  assert.deepEqual(built.problems, [], built.problems.join('\n'));
  assert.deepEqual(built.extensions, [], `should not pull in extensions, got ${built.extensions}`);
  const vm = new VM();
  await vm.loadProject(built.buffer);
  vm.runtime.currentStepTime = 32;
  const errors = [];
  vm.runtime.on('PROJECT_RUN_ERROR', e => errors.push(e && (e.message || String(e))));
  const stage = vm.runtime.getTargetForStage();
  const data = n => Object.values(stage.variables).find(x => x.name === n);
  const num = n => Number(data(n).value);
  const cells = () => data(c.n.body).value.map(Number);
  const code = (x, y) => (x + 20) * 100 + (y + 20);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (pred, limitMs) => {
    const t0 = Date.now();
    while (Date.now() - t0 < limitMs && !pred()) { vm.runtime._step(); await sleep(8); }
    return pred();
  };
  const parts = () => vm.runtime.targets.filter(t => t.getName() === c.n.part);
  const shown = () => parts().filter(t => !t.isOriginal && t.visible);

  vm.greenFlag();
  assert.ok(await until(() => num(c.n.headX) !== 0, 4000), 'the snake did not start moving after the green flag');
  const hx0 = num(c.n.headX);
  assert.equal(num(c.n.headY), 0, 'it should start off moving horizontally');
  assert.deepEqual(cells(), [code(hx0, 0), code(hx0 - 1, 0), code(hx0 - 2, 0)],
    'the initial body should be three cells in a row with the head at list item 1');

  assert.ok(await until(() => shown().length === 2, 3000), `expected 2 visible clones, got ${shown().length}`);
  assert.equal(parts().filter(t => t.isOriginal).every(t => t.visible === false), true, 'the original body segment should stay hidden');
  const want = [code(hx0 - 1, 0), code(hx0 - 2, 0)]
    .map(cc => [(Math.floor(cc / 100) - 20) * 24, (cc % 100 - 20) * 24]).sort((a, b) => a[0] - b[0]);
  const got = shown().map(t => [t.x, t.y]).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(got, want, 'clones should stand on body segments 2 and 3');

  data(c.n.speed).value = 0.02;

  const len0 = cells().length;
  const score0 = num(c.n.score);
  data(c.n.foodX).value = num(c.n.headX) + 1;
  data(c.n.foodY).value = num(c.n.headY);
  assert.ok(await until(() => num(c.n.score) === score0 + 1, 2000), 'the food is right in front of the head but was not eaten');
  assert.equal(cells().length, len0 + 1, 'the body should grow after eating food');
  assert.equal(cells()[0], code(num(c.n.headX), num(c.n.headY)), 'list item 1 should be the new head');
  assert.ok(await until(() => shown().length === cells().length - 1, 3000), 'growing one segment should add one more clone');

  vm.postIOData('keyboard', {key: 'ArrowUp', isDown: true});
  await sleep(60);
  vm.postIOData('keyboard', {key: 'ArrowUp', isDown: false});
  assert.ok(await until(() => num(c.n.headY) > 0, 2000), 'the snake did not go up after pressing up');
  const xAfterTurn = num(c.n.headX);
  const yAfterTurn = num(c.n.headY);
  assert.ok(await until(() => num(c.n.headY) > yAfterTurn, 2000), 'the snake did not keep going up after pressing up');
  assert.equal(num(c.n.headX), xAfterTurn, 'x should no longer change after turning upward');

  data(c.n.body).value = [code(0, 0), code(1, 0), code(1, 1), code(0, 1)];
  data(c.n.headX).value = 0;
  data(c.n.headY).value = 0;
  data(c.n.dx).value = 1;
  data(c.n.dy).value = 0;
  data(c.n.nextDx).value = 1;
  data(c.n.nextDy).value = 0;
  data(c.n.foodX).value = -8;
  data(c.n.foodY).value = 5;
  assert.ok(await until(() => vm.runtime.threads.length === 0, 6000), 'the game did not end after biting itself');
  assert.deepEqual(errors, []);
});

test('VM execution: a non-refresh (warp) custom block runs to completion before yielding control', async () => {
  const src = [
    'global fast_n = 0',
    'global slow_n = 0',
    '',
    'sprite main:',
    '  def speed_up warp:',
    '    repeat (500):',
    '      fast_n = fast_n + 1',
    '  def steady:',
    '    repeat (500):',
    '      slow_n = slow_n + 1',
    '  when green flag clicked:',
    '    speed_up()',
    '    steady()',
    ''
  ].join('\n');
  const r = await runProject(src, {steps: 1, workMs: 1});
  const seq = r.vm.runtime.sequencer;
  let pass = 0;
  let inStepThread = false;
  const origStepThreads = seq.stepThreads.bind(seq);
  const origStepThread = seq.stepThread.bind(seq);
  seq.stepThreads = () => { pass = 0; return origStepThreads(); };
  seq.stepThread = thread => {
    inStepThread = true;
    try { return origStepThread(thread); }
    finally { inStepThread = false; }
  };
  seq.timer.timeElapsed = () => (inStepThread ? 0 : pass++ === 0 ? 0 : 1000);
  r.vm.runtime._step();
  assert.deepEqual(r.errors, []);
  assert.equal(Number(r.variable('fast_n')), 500, 'the warp block did not finish 500 rounds in one frame');
  assert.ok(Number(r.variable('slow_n')) < 500, `a normal block should not finish in one step, got ${r.variable('slow_n')}`);
  for (let i = 0; i < 600; i++) r.vm.runtime._step();
  assert.equal(Number(r.variable('slow_n')), 500, 'the normal block should eventually finish too');
});

test('VM execution: infix <= / >= really compares (built from pieces in Scratch)', async () => {
  const src = [
    'global a_le = 0',
    'global b_le = 0',
    'global c_ge = 0',
    'global d_ge = 0',
    '',
    'sprite main:',
    '  when green flag clicked:',
    '    if (3 <= 3):',
    '      a_le = 1',
    '    if (4 <= 3):',
    '      b_le = 1',
    '    if (3 >= 3):',
    '      c_ge = 1',
    '    if (2 >= 3):',
    '      d_ge = 1',
    ''
  ].join('\n');
  const {variable, errors} = await runProject(src);
  assert.deepEqual(errors, []);
  assert.equal(Number(variable('a_le')), 1);
  assert.equal(Number(variable('b_le')), 0);
  assert.equal(Number(variable('c_ge')), 1);
  assert.equal(Number(variable('d_ge')), 0);
});

test('VM execution: monitors[] become live watchers that follow the variable', async () => {
  const src = 'global score = 0\n\nsprite main:\n  when green flag clicked:\n    show variable(score, "large")\n    repeat (3):\n      score = score + 2\n';
  const {vm, errors} = await runProject(src);
  assert.deepEqual(errors, []);
  const state = vm.runtime.getMonitorState();
  assert.equal(state.size, 1, `the project declares one watcher, VM ended up with ${state.size}`);
  const rec = state.valueSeq().first();
  assert.equal(rec.opcode, 'data_variable');
  assert.equal(rec.mode, 'large', 'sb3.js must have read our mode back into the MonitorRecord');
  assert.equal(String(rec.value), '6', 'the watcher shows the value the script reached, not the declaration default');
  const mb = vm.runtime.monitorBlocks._blocks[rec.id];
  assert.ok(mb, 'the monitor block for that id is missing');
  assert.equal(mb.fields.VARIABLE.value, 'score');
  assert.equal(mb.isMonitored, true);
});

test('VM execution: a private variable watcher re-binds through spriteName', async () => {
  const src = 'sprite hero:\n  private hp = 3\n  when green flag clicked:\n    show variable(hp, "default", 20, 40)\n    hp = hp - 1\n';
  const {vm, errors} = await runProject(src);
  assert.deepEqual(errors, []);
  const rec = vm.runtime.getMonitorState().valueSeq().first();
  assert.equal(rec.spriteName, 'hero');
  assert.equal(String(rec.value), '2', 'the watcher is bound to the sprite, not to the stage');
});
