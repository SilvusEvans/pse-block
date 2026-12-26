// 反解 (.sb3 → .pseudo) 的往返验证：反解产物必须能重新编译，且块树与原工程同构。
// Rationale: 反解器读的是编译器写出的槽位编码（[1..3, …] 与 [2, firstBlockId] 的二义性），
// 单看文本很难发现「把报表块当成 C 块」这类错误，所以断言只看结构指纹，不看注释和坐标。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {buildFromSource} from '../src/build.js';
import {compile, bareName} from '../src/core/compiler.js';
import {decompileSb3, pseudoFromJson} from '../src/core/decompile.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = path.join(REPO, 'out', 'tmp-decompile');

// 示例目录规则与 electron/main.cjs 的示例菜单一致：根目录一层 + 游戏示例子目录一层。
function examples () {
  const root = path.join(REPO, 'examples');
  const found = [];
  for (const e of fs.readdirSync(root, {withFileTypes: true})) {
    if (e.isFile() && e.name.endsWith('.pseudo')) found.push(path.join(root, e.name));
    else if (e.isDirectory()) {
      for (const f of fs.readdirSync(path.join(root, e.name))) {
        if (f.endsWith('.pseudo')) found.push(path.join(root, e.name, f));
      }
    }
  }
  return found.sort();
}

const langOf = f => (/(zh-Hans|zh-Hant|en|ja)\.pseudo$/i.exec(f) || [])[1] || 'zh-Hans';

// Fields that carry identifiers: variable/list/broadcast/costume names are project data, not shape,
// so they are masked here and asserted separately by nameTablesEqual.
const ID_FIELDS = new Set(['VARIABLE', 'LIST', 'BROADCAST_OPTION', 'COSTUME', 'BACKDROP', 'SOUND_MENU']);

// Same fingerprint convention as test/i18n.test.mjs: opcodes + raw menu values + numeric literals +
// subtree shape, identifiers always written as <id>.
function fingerprint (project) {
  const lines = [];
  for (const t of project.targets) {
    const blocks = t.blocks;
    const expr = v => {
      if (v == null) return '<empty>';
      if (typeof v === 'number') return String(v);
      if (typeof v === 'string') return '<str>';
      if (!Array.isArray(v)) return '<obj>';
      if (typeof v[0] === 'number' && v[0] >= 10 && v[0] <= 13) return '<id>';
      if (v.length === 2 && typeof v[0] === 'number') return expr(v[1]);
      return v.map(expr).join(',');
    };
    const block = (id, depth) => {
      const b = blocks[id];
      if (!b) return ' '.repeat(depth) + `<missing ${id}>`;
      const parts = [' '.repeat(depth) + b.opcode];
      for (const [k, f] of Object.entries(b.fields || {})) {
        parts.push(ID_FIELDS.has(k) ? `${k}=<id>` : `${k}=${JSON.stringify(f[0])}`);
      }
      for (const [k, inp] of Object.entries(b.inputs || {})) {
        const ref = inp[1];
        const shadow = inp[0] === 1 ? inp[1] : inp[0] === 3 ? inp[2] : null;
        if (typeof ref === 'string' && blocks[ref]) {
          let body = block(ref, depth + 4);
          // The DSL cannot express an empty C-block body, so the decompiler writes 等待 (0) there
          // on purpose (see src/core/decompile.js emitBody); treat that shape as "empty" on both sides.
          if (!body.includes('\n') && body.trim() === 'control_wait DURATION=0') body = ' <空子分支>';
          parts.push(`\n${' '.repeat(depth + 2)}${k}:`);
          parts.push(body);
        } else if (Array.isArray(ref)) {
          parts.push(`${k}=${expr(ref)}`);
        } else {
          parts.push(`${k}=${shadow === null ? '<none>' : expr(shadow)}`);
        }
      }
      const mu = b.mutation;
      if (mu) {
        if (mu.proccode) parts.push(`proccode=<${String(mu.proccode).split(' ').slice(1).join(' ')}>`);
        if (mu.warp !== undefined) parts.push(`warp=${mu.warp}`);
        if (mu.argumentdefaults) parts.push(`argdefaults=${mu.argumentdefaults}`);
      }
      if (b.shadow) parts.push('<shadow>');
      return b.next ? parts.join(' ') + '\n' + block(b.next, depth) : parts.join(' ');
    };
    lines.push(`# target ${t.isStage ? 'stage' : 'sprite'} costumes=${t.costumes.length} sounds=${t.sounds.length} vars=${Object.keys(t.variables || {}).length} lists=${Object.keys(t.lists || {}).length} bcasts=${Object.keys(t.broadcasts || {}).length}`);
    lines.push(...Object.keys(blocks).filter(id => blocks[id].topLevel).map(id => block(id, 1)).sort());
  }
  return lines.join('\n');
}

// Names and monitor records are the parts the fingerprint hides on purpose.
function surface (project) {
  const names = [];
  for (const t of project.targets) {
    names.push(`${t.isStage ? '舞台' : '角色'} ${t.name} ` + [
      Object.values(t.variables || {}).map(v => v[0]).sort().join('/'),
      Object.values(t.lists || {}).map(v => v[0]).sort().join('/'),
      Object.values(t.broadcasts || {}).sort().join('/')
    ].join(' | '));
  }
  const mons = (project.monitors || []).map(m => [m.mode, m.visible, m.x, m.y, m.spriteName].join(','));
  return {names: names.sort(), monitors: mons.sort(), count: (project.monitors || []).length};
}

function fingerprintDiff (a, b) {
  const A = a.split('\n'), B = b.split('\n');
  const out = [];
  for (let i = 0; i < Math.max(A.length, B.length) && out.length < 12; i++) {
    if (A[i] !== B[i]) out.push(`  行 ${i}:\n    原工程${A[i]}\n    反解后${B[i]}`);
  }
  return out.join('\n');
}

async function roundTrip (file) {
  const lang = langOf(file);
  const one = await buildFromSource(fs.readFileSync(file, 'utf8'), {baseDir: path.dirname(file), lang});
  assert.deepEqual(one.problems, [], `${path.basename(file)} 原编译有问题`);

  const dc = await decompileSb3(one.buffer, {lang, assetDir: 'assets'});
  assert.deepEqual(dc.problems, [], `${path.basename(file)} 反解丢信息：\n${dc.problems.join('\n')}`);

  const dir = path.join(TMP, path.basename(file).replace(/\.pseudo$/, ''));
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
  for (const m of dc.media) {
    fs.mkdirSync(path.dirname(path.join(dir, m.file)), {recursive: true});
    fs.writeFileSync(path.join(dir, m.file), m.buffer);
  }
  fs.writeFileSync(path.join(dir, 'round.pseudo'), dc.pseudo);

  const two = await buildFromSource(dc.pseudo, {baseDir: dir, lang});
  assert.deepEqual(two.problems, [], `${path.basename(file)} 反解产物重新编译失败：\n${two.problems.join('\n')}`);

  const before = fingerprint(one.project), after = fingerprint(two.project);
  if (before !== after) assert.fail(`${path.basename(file)} 反解后再编译的块树与原工程不同构：\n${fingerprintDiff(before, after)}`);
  assert.deepEqual(surface(two.project), surface(one.project), `${path.basename(file)} 名称或监视器与原工程不一致`);
  assert.equal(two.project.targets.length, one.project.targets.length);
  return {dc, one, two, dir};
}

test('每个示例都能 编译→反解→再编译，且块树同构', async () => {
  const files = examples();
  assert.ok(files.length >= 10, `示例太少(${files.length})，路径解析可能有问题`);
  for (const f of files) await roundTrip(f);
});

test('反解产物开头不写来源注释，并保留角色顺序', async () => {
  const file = path.join(REPO, 'examples', 'hello-zh-Hans.pseudo');
  const {dc} = await roundTrip(file);
  assert.doesNotMatch(dc.pseudo, /^# 由 pseudo2sb3/, '产物首行不留来源注释');
  assert.match(dc.pseudo, /^# 全局变量（舞台注册，所有角色都能读写）\n全局 分数 = 0/, '开头直接进正文，不前空一行');
  assert.match(dc.pseudo, /角色 球:/);
  assert.match(dc.pseudo, /角色 影子:/);
  assert.match(dc.pseudo, /舞台:/);
  assert.match(dc.pseudo, /定义 推进一步\(重力: 数\)/);
});

test('与 / 或 作为词运算符既能编译也能反解（此前会报「不支持的运算符」）', async () => {
  const src = [
    '全局 甲 = 0',
    '全局 乙 = 0',
    '',
    '绿旗:',
    '    如果 (甲 > 1 与 乙 < 2):',
    '        甲 ← 1',
    '    如果 (甲 = 1 或 乙 = 1):',
    '        乙 ← 1',
    ''
  ].join('\n');
  const one = await buildFromSource(src, {baseDir: TMP, lang: 'zh-Hans'});
  assert.deepEqual(one.problems, []);
  const byOp = {};
  for (const t of one.project.targets) for (const b of Object.values(t.blocks)) byOp[b.opcode] = (byOp[b.opcode] || 0) + 1;
  assert.equal(byOp.operator_and, 1);
  assert.equal(byOp.operator_or, 1);

  const dc = await decompileSb3(one.buffer, {lang: 'zh-Hans', assetDir: 'assets'});
  assert.deepEqual(dc.problems, []);
  assert.match(dc.pseudo, /甲 > 1 与 乙 < 2/);
  assert.match(dc.pseudo, /甲 = 1 或 乙 = 1/);
  fs.mkdirSync(TMP, {recursive: true});
  for (const m of dc.media) {
    fs.mkdirSync(path.dirname(path.join(TMP, m.file)), {recursive: true});
    fs.writeFileSync(path.join(TMP, m.file), m.buffer);
  }
  const two = await buildFromSource(dc.pseudo, {baseDir: TMP, lang: 'zh-Hans'});
  assert.deepEqual(two.problems, []);
  const before = fingerprint(one.project), after = fingerprint(two.project);
  if (before !== after) assert.fail(`与/或 往返后块树不同构：\n${fingerprintDiff(before, after)}`);
});

// ---- 外来工程：反解器必须把还原不了的东西说出来，而不是静默丢块
function foreignProject () {
  const vid = 'ab12cd34ef', lid = 'ffeeddccbbaa99', hid = '001122334455';
  const blocks = {
    [hid]: {
      opcode: 'event_whenflagclicked', next: 'B1', topLevel: true, x: 40, y: 40,
      inputs: {}, fields: {}
    },
    B1: {
      opcode: 'data_setvariableto', next: 'B2', topLevel: false, shadow: false,
      inputs: {VALUE: [1, [10, '外部文本']]}, fields: {VARIABLE: ['旧 名字', vid]}
    },
    // A reporter plugged into a value slot is written as [2, id] by our compiler too, so the
    // decompiler may not treat every [2, …] as a substack.
    B2: {
      opcode: 'operator_gt', next: null, topLevel: false, shadow: false,
      inputs: {OPERAND1: [2, 'B5'], OPERAND2: [1, [4, '1']]}
    },
    B5: {
      opcode: 'operator_add', next: null, topLevel: false, shadow: false,
      inputs: {NUM1: [1, [4, '7']], NUM2: [1, [4, '8']]}
    },
    B3: {
      opcode: 'looks_play_soundslike', next: null, topLevel: true, shadow: false, x: 10, y: 300,
      inputs: {}, fields: {}
    },
    // An opcode this build does not know at all:
    B4: {
      opcode: 'zzz_brand_new_block', next: null, topLevel: true, shadow: false, x: 10, y: 400,
      inputs: {SUBSTACK: [2, 'B3'], VALUE: [1, [4, '7']]}, fields: {}
    }
  };
  return {
    targets: [{
      isStage: true, name: 'Stage', variables: {[vid]: ['旧 名字', 0]}, lists: {[lid]: ['分数 表', ['1', '2']]},
      broadcasts: {}, comments: {}, currentCostume: 0, costumes: [{name: 'backdrop1', md5ext: 'a.svg', rotationCenterX: 240, rotationCenterY: 180}],
      sounds: [], blocks, size: 1, volume: 100, layerOrder: 0, temporary: false, effectPlayer: 'unknown'
    }, {
      isStage: false, name: 'Sprite A:1', variables: {}, lists: {}, broadcasts: {}, comments: {},
      currentCostume: 1, costumes: [{name: '造型 1', md5ext: 'b.svg', rotationCenterX: 12, rotationCenterY: 12}, {name: '造型 2', md5ext: 'c.svg', rotationCenterX: 12, rotationCenterY: 12}],
      sounds: [], blocks: {}, x: 3, y: 4, size: 88, direction: 120, rotationStyle: 'don\'t rotate',
      visible: true, draggable: true, volume: 40, layerOrder: 1, temporary: false, effectPlayer: 'unknown'
    }],
    monitors: [{
      id: vid, mode: 'default', opcode: 'data_variable', value: 0, variableName: '旧 名字',
      visible: false, x: null, y: null, width: null, height: null, sliderMin: 0, sliderMax: 100,
      isPerspective: null, spriteName: 'Stage'
    }, {
      id: '998877665544', mode: 'large', opcode: 'data_variable', value: 0, variableName: '没人显示的变量',
      visible: true, x: 12, y: 24, width: null, height: null, sliderMin: 0, sliderMax: 100,
      isPerspective: null, spriteName: 'Stage'
    }],
    extensions: [], meta: {semver: '3.0.0', vm: '2.3.0', origin: 'noname'}
  };
}

// control_if_else is hidden from the catalog, so its slots have no `stmt` flag; the tag-2 fallback
// used to call an arg-less 自制积木 call a reporter and lose the whole 否则 body (bomberman).
test('否则 分支里只有一句自制积木调用时不能被判成空分支', async () => {
  const src = [
    '全局 甲 = 0',
    '',
    '角色 测试:',
    '  定义 我的动作 不刷新:',
    '    甲 增加 1',
    '',
    '  绿旗:',
    '    如果 (甲 > 0):',
    '      甲 ← 1',
    '    否则:',
    '      我的动作()',
    ''
  ].join('\n');
  const one = await buildFromSource(src, {baseDir: TMP, lang: 'zh-Hans'});
  assert.deepEqual(one.problems, []);
  const dc = await decompileSb3(one.buffer, {lang: 'zh-Hans', assetDir: 'assets'});
  assert.deepEqual(dc.problems, []);
  assert.match(dc.pseudo, /否则:\n {6}我的动作\(\)/);
  assert.doesNotMatch(dc.pseudo, /空的子分支/);
  const dir = path.join(TMP, 'else-call');
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
  for (const m of dc.media) {
    fs.mkdirSync(path.dirname(path.join(dir, m.file)), {recursive: true});
    fs.writeFileSync(path.join(dir, m.file), m.buffer);
  }
  const two = await buildFromSource(dc.pseudo, {baseDir: dir, lang: 'zh-Hans'});
  assert.deepEqual(two.problems, []);
  const before = fingerprint(one.project), after = fingerprint(two.project);
  if (before !== after) assert.fail(`自制积木调用往返后不同构：\n${fingerprintDiff(before, after)}`);
});

test('CLI：输入 .sb3 就反向工作，产物能再编译并过 scratch-parser', () => {
  const dir = path.join(TMP, 'cli');
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
  const run = args => execFileSync(process.execPath, ['src/cli.js', ...args], {cwd: REPO, encoding: 'utf8'});
  const sb3 = path.join(dir, 'in.sb3');
  run([path.join(REPO, 'examples', 'hello-zh-Hans.pseudo'), '-o', sb3, '--lang', 'zh-Hans']);
  const round = path.join(dir, 'round.pseudo');
  const out = run([sb3, '-o', round, '--lang', 'zh-Hans']);
  assert.match(out, /反解 \d+ 块积木/);
  assert.ok(!/无法还原/.test(out), `反解报告里有丢失项：\n${out}`);
  assert.ok(fs.existsSync(path.join(dir, 'assets')), '素材默认要和 .pseudo 一起落地');
  const back = run([round, '-o', path.join(dir, 'round.sb3'), '--lang', 'zh-Hans', '--parse-check']);
  assert.match(back, /scratch-parser/);
  // --no-media 只影响素材，伪代码本身不变
  const noMedia = path.join(dir, 'nomedia.pseudo');
  const out2 = run([sb3, '-o', noMedia, '--lang', 'zh-Hans', '--no-media']);
  assert.match(out2, /个未写出/);
  assert.equal(fs.readFileSync(noMedia, 'utf8'), fs.readFileSync(round, 'utf8'));
});

test('外来工程：还原不了的内容会变成 problem，而不是静默消失', () => {
  const {pseudo, problems} = pseudoFromJson(JSON.stringify(foreignProject()), {lang: 'zh-Hans', assetDir: 'assets'});
  const joined = problems.join('\n');
  assert.match(joined, /zzz_brand_new_block/, '未知积木必须点名 opcode');
  assert.match(pseudo, /# 反解不支持: zzz_brand_new_block/);
  assert.match(pseudo, /原初值/, '列表的原始内容要留成注释');
  assert.match(pseudo, /显示变量\(没人显示的变量/, '没有所属积木的监视器要合成一条 显示变量');
  assert.match(joined, /未在工程中注册/, '监视器引用了未注册的变量时要说明');
  assert.match(pseudo, /角色 "Sprite A:1":/, '名字里有冒号时改用引号，不改写名字');
  assert.doesNotMatch(pseudo, /本体属性/, '本体属性已有声明方式，不再报未还原');
  // 空 body / 孤立块等形状不能导致抛错
  assert.ok(pseudo.split('\n').length > 10);
});

// 本体属性声明的往返：反解要把存下来的坐标/大小/朝向/旋转/拖拽/音量/起始造型写成声明，
// 而不是留一句「无法还原」的注释；起始造型 按名字而不是序号写（中间插入造型也不会错位）。
test('反解把本体属性写成声明，而不是「无法还原」注释', () => {
  const {pseudo, problems} = pseudoFromJson(JSON.stringify(foreignProject()), {lang: 'zh-Hans', assetDir: 'assets'});
  for (const want of ['初始坐标 (3, 4)', '初始大小 88', '初始朝向 120', '初始旋转 "不可旋转"', '可拖拽', '初始音量 40', '起始造型 "造型_2"']) {
    assert.ok(pseudo.includes(want), `反解产物缺少 ${want}：\n${pseudo}`);
  }
  assert.ok(!problems.some(p => /本体属性/.test(p)), '本体属性已能声明，不该再报结构问题');
});

// 起始造型 引用的是「造型 行注册出来的菜单标签」（素材文件名去掉扩展名），不是 Scratch 里的
// 造型名 —— 素材名带空格时两者不同，引用后者会在再编译时报「造型不存在」。
test('带本体属性的工程 编译→反解→再编译 后属性逐项一致', async () => {
  const dir = path.join(TMP, 'attrs');
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(path.join(dir, 'assets'), {recursive: true});
  const svg = w => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="4" viewBox="0 0 ${w} 4"><rect width="${w}" height="4"/></svg>`;
  // c.svg 和 a.svg 内容相同（字节相同的两个造型），用来检查反解不会把它们合成一行
  for (const [n, w] of [['a', 4], ['b', 8], ['c', 4]]) fs.writeFileSync(path.join(dir, 'assets', `${n}.svg`), svg(w));
  const src = [
    '角色 Sprite 1:',
    '  造型 "assets/a.svg", "assets/b.svg", "assets/c.svg"',
    '  初始坐标 (36, -28)',
    '  初始朝向 -45',
    '  可拖拽',
    '  初始音量 80',
    '  起始造型 "b"',
    '',
    '  绿旗:',
    '    隐藏',
    ''
  ].join('\n');
  const read = t => [t.name, t.x, t.y, t.direction, t.draggable, t.volume, t.currentCostume, t.costumes.length];
  const first = await buildFromSource(src, {lang: 'zh-Hans', baseDir: dir});
  assert.deepEqual(first.problems, [], first.problems.join('\n'));
  const want = ['Sprite 1', 36, -28, -45, true, 80, 1, 3];
  assert.deepEqual(read(first.project.targets.find(t => !t.isStage)), want);
  const dc = await decompileSb3(first.buffer, {lang: 'zh-Hans', assetDir: 'assets'});
  // 反解只返回素材字节，落盘是 CLI/桌面端做的（这里手工补上，产物才能再编译）
  for (const m of dc.media) {
    const abs = path.join(dir, m.file);
    fs.mkdirSync(path.dirname(abs), {recursive: true});
    fs.writeFileSync(abs, m.buffer);
  }
  const again = await buildFromSource(dc.pseudo, {lang: 'zh-Hans', baseDir: dir});
  assert.deepEqual(again.problems, [], again.problems.join('\n'));
  assert.deepEqual(read(again.project.targets.find(t => !t.isStage)), want, `反解产物再编译后属性变了：\n${dc.pseudo}`);
});

test('本体属性声明编译回工程时逐项落位', () => {
  const src = [
    '全局 甲 = 0',
    '',
    '角色 "Sprite 1":',
    '  造型 "assets/a.svg", "assets/b.svg"',
    '  初始坐标 (36, 28)',
    '  初始大小 120',
    '  初始朝向 45',
    '  初始旋转 "不可旋转"',
    '  可拖拽',
    '  初始音量 80',
    '  起始造型 "b"',
    '',
    '  绿旗:',
    '    甲 ← 1',
    ''
  ].join('\n');
  const out = compile(src, {lang: 'zh-Hans'});
  const t = out.targets.find(x => !x.isStage);
  assert.equal(t.name, 'Sprite 1', '带空格的角色名要原样保留');
  assert.deepEqual([t.x, t.y, t.size, t.direction], [36, 28, 120, 45]);
  assert.equal(t.rotationStyle, 'don\'t rotate');
  assert.equal(t.draggable, true);
  assert.equal(t.volume, 80);
  const cs = out.costumeStart[0];
  assert.deepEqual([cs.index, cs.name, cs.isStage], [out.targets.indexOf(t), 'b', false], '起始造型 按名字记录，序号交给素材装配阶段');
  assert.equal(bareName('Sprite 1'), 'Sprite 1');
  assert.equal(bareName('Sprite:1'), null, '有冒号时只能加引号');
});

test('本体属性声明的限制：舞台没有本体，同一项不能写两次', () => {
  const stage = '舞台:\n  初始坐标 (1, 2)\n';
  assert.throws(() => compile(stage, {lang: 'zh-Hans'}), /舞台没有本体/);
  const twice = '角色 甲:\n  初始大小 50\n  初始大小 60\n';
  assert.throws(() => compile(twice, {lang: 'zh-Hans'}), /只能写一次/);
  const bad = '角色 甲:\n  初始音量 120\n';
  assert.throws(() => compile(bad, {lang: 'zh-Hans'}), /0 到 100/);
});

// INPUT_DIFF_BLOCK_SHADOW（scratch-vm 的 tag 3）= [3, 真积木id, shadow默认值]。真 Scratch/TurboWarp
// 工程里「数值槽被表达式挡住」全是这个形状；曾经取了三号位（shadow 的 100），于是 Stretch 示例
// 官方工程里 13 块 operator_multiply/mathop/timer 被静默换成一个数字。
test('槽位被真积木挡住（tag 3）时必须取真积木，不能取 shadow 的默认值', () => {
  const project = {
    targets: [{
      isStage: false, name: 'S', variables: {}, lists: {}, broadcasts: {}, comments: {},
      currentCostume: 0, costumes: [{name: 'c1', md5ext: 'b.svg', rotationCenterX: 1, rotationCenterY: 1}],
      sounds: [], x: 0, y: 0, size: 100, direction: 90, rotationStyle: 'all around',
      visible: true, isDraggable: true, volume: 100, layerOrder: 0, temporary: false, effectPlayer: 'unknown',
      blocks: {
        H: {opcode: 'event_whenflagclicked', next: 'R', topLevel: true, x: 10, y: 10, inputs: {}, fields: {}},
        R: {
          opcode: 'control_repeat', next: null, topLevel: false, shadow: false,
          inputs: {TIMES: [3, 'A', [6, '10']], SUBSTACK: [2, 'S']}
        },
        S: {
          opcode: 'looks_say', next: null, topLevel: false, shadow: false,
          inputs: {MESSAGE: [1, [10, '你好']]}, fields: {}
        },
        A: {
          opcode: 'operator_add', next: null, topLevel: false, shadow: false,
          inputs: {NUM1: [1, [4, '7']], NUM2: [1, [4, '8']]}
        }
      }
    }],
    monitors: [], extensions: [], meta: {semver: '3.0.0', vm: '2.3.0', origin: 'probe'}
  };
  const {pseudo, problems} = pseudoFromJson(JSON.stringify(project), {lang: 'zh-Hans', assetDir: 'assets'});
  assert.deepEqual(problems, []);
  assert.match(pseudo, /重复 \(7 \+ 8\):/, '被挡住的表达式要原样还原');
  assert.doesNotMatch(pseudo, /重复 10|重复 \(10\)/, 'shadow 的默认值不能顶替真积木');
});

test('反解 JSON 与反解 zip 走同一套规则', async () => {
  const file = path.join(REPO, 'examples', 'lists-zh-Hans.pseudo');
  const one = await buildFromSource(fs.readFileSync(file, 'utf8'), {baseDir: path.dirname(file), lang: 'zh-Hans'});
  const fromZip = await decompileSb3(one.buffer, {lang: 'zh-Hans', assetDir: 'assets'});
  const fromJson = pseudoFromJson(JSON.stringify(one.project), {lang: 'zh-Hans', assetDir: 'assets'});
  // Only decompileSb3 knows about the zip container and the media files, so the text and the
  // problems list must be byte-identical.
  assert.equal(fromJson.pseudo, fromZip.pseudo);
  assert.deepEqual(fromJson.problems, fromZip.problems);

  const dir = path.join(TMP, 'json-path');
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
  for (const m of fromZip.media) {
    fs.mkdirSync(path.dirname(path.join(dir, m.file)), {recursive: true});
    fs.writeFileSync(path.join(dir, m.file), m.buffer);
  }
  const rebuilt = await buildFromSource(fromJson.pseudo, {baseDir: dir, lang: 'zh-Hans'});
  assert.deepEqual(rebuilt.problems, []);
  assert.deepEqual(surface(rebuilt.project), surface(one.project));
  const before = fingerprint(one.project), after = fingerprint(rebuilt.project);
  if (before !== after) assert.fail(`JSON 通道的反解产物再编译后不同构：\n${fingerprintDiff(before, after)}`);
});
