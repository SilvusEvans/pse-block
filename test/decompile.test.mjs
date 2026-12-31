// Decompiler (.sb3 -> .pseudo) tests: round-trip every English example and verify shape identity.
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

const ID_FIELDS = new Set(['VARIABLE', 'LIST', 'BROADCAST_OPTION', 'COSTUME', 'BACKDROP', 'SOUND_MENU']);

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
          if (!body.includes('\n') && body.trim() === 'control_wait DURATION=0') body = ' <empty-branch>';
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

function surface (project) {
  const names = [];
  for (const t of project.targets) {
    names.push(`${t.isStage ? 'stage' : 'sprite'} ${t.name} ` + [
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
    if (A[i] !== B[i]) out.push(`  line ${i}:\n    orig: ${A[i]}\n    new:  ${B[i]}`);
  }
  return out.join('\n');
}

async function roundTrip (file) {
  const one = await buildFromSource(fs.readFileSync(file, 'utf8'), {baseDir: path.dirname(file), lang: 'en'});
  assert.deepEqual(one.problems, [], `${path.basename(file)} did not compile cleanly`);

  // Even with lang zh-Hans for translated notes, the pseudocode body must remain English-only.
  const dc = await decompileSb3(one.buffer, {lang: 'zh-Hans', assetDir: 'assets'});
  assert.ok(!/角色\s|舞台\s|绿旗|移动\s*步/.test(dc.pseudo), 'decompiled body must be English-only');
  assert.deepEqual(dc.problems, [], `${path.basename(file)} lost info on decompile:\n${dc.problems.join('\n')}`);

  const dir = path.join(TMP, path.basename(file).replace(/\.pseudo$/, ''));
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
  for (const m of dc.media) {
    fs.mkdirSync(path.dirname(path.join(dir, m.file)), {recursive: true});
    fs.writeFileSync(path.join(dir, m.file), m.buffer);
  }
  fs.writeFileSync(path.join(dir, 'round.pseudo'), dc.pseudo);

  const two = await buildFromSource(dc.pseudo, {baseDir: dir, lang: 'en'});
  assert.deepEqual(two.problems, [], `${path.basename(file)} failed to recompile:\n${two.problems.join('\n')}`);

  const before = fingerprint(one.project), after = fingerprint(two.project);
  if (before !== after) assert.fail(`${path.basename(file)} changed block shape after round-trip:\n${fingerprintDiff(before, after)}`);
  assert.deepEqual(surface(two.project), surface(one.project), `${path.basename(file)} changed name/monitor tables`);
  assert.equal(two.project.targets.length, one.project.targets.length);
  return {dc, one, two, dir};
}

test('every English example round-trips (compile -> decompile -> recompile) with identical shape', async () => {
  const files = examples();
  assert.ok(files.length >= 9, `too few examples found: ${files.length}`);
  for (const f of files) {
    assert.ok(/-en\.pseudo$/.test(f), `all examples should be English: ${f}`);
    await roundTrip(f);
  }
});

test('decompiled output omits provenance comment and keeps target order in English', async () => {
  const file = path.join(REPO, 'examples', 'hello-en.pseudo');
  const {dc} = await roundTrip(file);
  assert.doesNotMatch(dc.pseudo, /^# .*pseudo2sb3/, 'body must not start with a provenance comment');
  assert.match(dc.pseudo, /^# global variables[^\n]*\nglobal score = 0/);
  assert.match(dc.pseudo, /sprite ball:/);
  assert.match(dc.pseudo, /sprite shadow:/);
  assert.match(dc.pseudo, /stage:/);
  assert.match(dc.pseudo, /def step\(gravity: num\)/);
});

test('and / or word operators both compile and decompile as English and/or', async () => {
  const src = [
    'global a = 0',
    'global b = 0',
    '',
    'sprite S:',
    '  when green flag clicked:',
    '    if ((a > 1 and b < 2)):',
    '      a = 1',
    '    if ((a == 1 or b == 1)):',
    '      b = 1',
    ''
  ].join('\n');
  const one = await buildFromSource(src, {baseDir: TMP, lang: 'en'});
  assert.deepEqual(one.problems, [], JSON.stringify(one.problems));
  const byOp = {};
  for (const t of one.project.targets) for (const b of Object.values(t.blocks)) byOp[b.opcode] = (byOp[b.opcode] || 0) + 1;
  assert.equal(byOp.operator_and, 1);
  assert.equal(byOp.operator_or, 1);

  const dc = await decompileSb3(one.buffer, {lang: 'en', assetDir: 'assets'});
  assert.deepEqual(dc.problems, []);
  assert.match(dc.pseudo, /a > 1 and b < 2/);
  assert.match(dc.pseudo, /a == 1 or b == 1/);
  fs.mkdirSync(TMP, {recursive: true});
  for (const m of dc.media) {
    fs.mkdirSync(path.dirname(path.join(TMP, m.file)), {recursive: true});
    fs.writeFileSync(path.join(TMP, m.file), m.buffer);
  }
  const two = await buildFromSource(dc.pseudo, {baseDir: TMP, lang: 'en'});
  assert.deepEqual(two.problems, [], JSON.stringify(two.problems));
  const before = fingerprint(one.project), after = fingerprint(two.project);
  if (before !== after) assert.fail(`and/or round-trip shape mismatch:\n${fingerprintDiff(before, after)}`);
});

function foreignProject () {
  const vid = 'ab12cd34ef', lid = 'ffeeddccbbaa99', hid = '001122334455';
  const blocks = {
    [hid]: {opcode: 'event_whenflagclicked', next: 'B1', topLevel: true, x: 40, y: 40, inputs: {}, fields: {}},
    B1: {
      opcode: 'data_setvariableto', next: 'B2', topLevel: false, shadow: false,
      inputs: {VALUE: [1, [10, 'external input']]}, fields: {VARIABLE: ['var A', vid]}
    },
    B2: {
      opcode: 'operator_gt', next: null, topLevel: false, shadow: false,
      inputs: {OPERAND1: [2, 'B5'], OPERAND2: [1, [4, '1']]}
    },
    B5: {
      opcode: 'operator_add', next: null, topLevel: false, shadow: false,
      inputs: {NUM1: [1, [4, '7']], NUM2: [1, [4, '8']]}
    },
    B3: {opcode: 'looks_play_soundslike', next: null, topLevel: true, shadow: false, x: 10, y: 300, inputs: {}, fields: {}},
    B4: {
      opcode: 'zzz_brand_new_block', next: null, topLevel: true, shadow: false, x: 10, y: 400,
      inputs: {SUBSTACK: [2, 'B3'], VALUE: [1, [4, '7']]}, fields: {}
    }
  };
  return {
    targets: [{
      isStage: true, name: 'Stage', variables: {[vid]: ['var A', 0]}, lists: {[lid]: ['list B', ['1', '2']]},
      broadcasts: {}, comments: {}, currentCostume: 0, costumes: [{name: 'backdrop1', md5ext: 'a.svg', rotationCenterX: 240, rotationCenterY: 180}],
      sounds: [], blocks, size: 1, volume: 100, layerOrder: 0, temporary: false, effectPlayer: 'unknown'
    }, {
      isStage: false, name: 'Sprite A:1', variables: {}, lists: {}, broadcasts: {}, comments: {},
      currentCostume: 1, costumes: [{name: 'costume 1', md5ext: 'b.svg', rotationCenterX: 12, rotationCenterY: 12}, {name: 'costume 2', md5ext: 'c.svg', rotationCenterX: 12, rotationCenterY: 12}],
      sounds: [], blocks: {}, x: 3, y: 4, size: 88, direction: 120, rotationStyle: "don't rotate",
      visible: true, draggable: true, isDraggable: true, volume: 40, layerOrder: 1, temporary: false, effectPlayer: 'unknown'
    }],
    monitors: [{
      id: vid, mode: 'default', opcode: 'data_variable', value: 0, variableName: 'var A',
      visible: false, x: null, y: null, width: null, height: null, sliderMin: 0, sliderMax: 100,
      isPerspective: null, spriteName: 'Stage'
    }, {
      id: '998877665544', mode: 'large', opcode: 'data_variable', value: 0, variableName: 'unregisteredVar',
      visible: true, x: 12, y: 24, width: null, height: null, sliderMin: 0, sliderMax: 100,
      isPerspective: null, spriteName: 'Stage'
    }],
    extensions: [], meta: {semver: '3.0.0', vm: '2.3.0', origin: 'noname'}
  };
}

test('else branch containing only a custom block call is not treated as empty', async () => {
  const src = [
    'global g = 0',
    '',
    'sprite Cat:',
    '  def my_proc warp:',
    '    g = 1',
    '',
    '  when green flag clicked:',
    '    if (g > 0):',
    '      g = 1',
    '    else:',
    '      my_proc()',
    ''
  ].join('\n');
  const one = await buildFromSource(src, {baseDir: TMP, lang: 'en'});
  assert.deepEqual(one.problems, []);
  const dc = await decompileSb3(one.buffer, {lang: 'en', assetDir: 'assets'});
  assert.deepEqual(dc.problems, []);
  assert.match(dc.pseudo, /else:\n {6}my_proc\(\)/);
  const dir = path.join(TMP, 'else-call');
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
  for (const m of dc.media) {
    fs.mkdirSync(path.dirname(path.join(dir, m.file)), {recursive: true});
    fs.writeFileSync(path.join(dir, m.file), m.buffer);
  }
  const two = await buildFromSource(dc.pseudo, {baseDir: dir, lang: 'en'});
  assert.deepEqual(two.problems, []);
  const before = fingerprint(one.project), after = fingerprint(two.project);
  if (before !== after) assert.fail(`custom block in else branch round-trip mismatch:\n${fingerprintDiff(before, after)}`);
});

test('CLI: input .sb3 is decompiled, recompilable and passes scratch-parser', () => {
  const dir = path.join(TMP, 'cli');
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
  const run = args => execFileSync(process.execPath, ['src/cli.js', ...args], {cwd: REPO, encoding: 'utf8'});
  const sb3 = path.join(dir, 'in.sb3');
  run([path.join(REPO, 'examples', 'hello-en.pseudo'), '-o', sb3]);
  const round = path.join(dir, 'round.pseudo');
  const out = run([sb3, '-o', round]);
  assert.match(out, /Decompiled \d+ blocks/);
  assert.ok(fs.existsSync(path.join(dir, 'assets')), 'media should default to an assets folder next to the .pseudo');
  const back = run([round, '-o', path.join(dir, 'round.sb3'), '--parse-check']);
  assert.match(back, /scratch-parser/);
  const noMedia = path.join(dir, 'nomedia.pseudo');
  const out2 = run([sb3, '-o', noMedia, '--no-media']);
  assert.match(out2, /not written \(--no-media\)/);
  assert.equal(fs.readFileSync(noMedia, 'utf8'), fs.readFileSync(round, 'utf8'));
});

test('foreign project: unrecoverable content becomes problems and comments, never silently dropped', () => {
  const {pseudo, problems} = pseudoFromJson(JSON.stringify(foreignProject()), {lang: 'en', assetDir: 'assets'});
  const joined = problems.join('\n');
  assert.match(joined, /zzz_brand_new_block/, 'unknown block opcode must be reported');
  assert.match(pseudo, /# decompiler cannot express this block: zzz_brand_new_block/);
  assert.match(pseudo, /# the sub-branches below belonged to zzz_brand_new_block/);
  assert.match(pseudo, /show variable\(unregisteredVar/, 'monitor for unregistered variable is rebuilt');
  assert.match(joined, /unregisteredVar/);
  assert.match(pseudo, /sprite Sprite A 1:/, 'colon in target name is sanitised to a legal name');
  assert.ok(pseudo.split('\n').length > 10);
});

test('decompiler writes body attributes as declarations, not unrecoverable comments', () => {
  const {pseudo, problems} = pseudoFromJson(JSON.stringify(foreignProject()), {lang: 'en', assetDir: 'assets'});
  for (const want of ['initial position (3, 4)', 'initial size 88', 'initial direction 120', 'initial rotation style "don\'t rotate"', 'draggable', 'initial volume 40', 'initial costume "costume_2"']) {
    assert.ok(pseudo.includes(want), `missing attribute "${want}" in:\n${pseudo}`);
  }
  assert.ok(!problems.some(p => /rotationStyle|draggable|volume|currentCostume/.test(p)));
});

test('round-trip with body attributes preserves every attribute value', async () => {
  const dir = path.join(TMP, 'attrs');
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(path.join(dir, 'assets'), {recursive: true});
  const svg = w => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="4" viewBox="0 0 ${w} 4"><rect width="${w}" height="4"/></svg>`;
  for (const [n, w] of [['a', 4], ['b', 8], ['c', 4]]) fs.writeFileSync(path.join(dir, 'assets', `${n}.svg`), svg(w));
  const src = [
    'sprite Sprite 1:',
    '  costume "assets/a.svg", "assets/b.svg", "assets/c.svg"',
    '  initial position (36, -28)',
    '  initial direction -45',
    '  draggable',
    '  initial volume 80',
    '  initial costume "b"',
    '',
    '  when green flag clicked:',
    '    hide',
    ''
  ].join('\n');
  const read = t => [t.name, t.x, t.y, t.direction, t.draggable, t.volume, t.currentCostume, t.costumes.length];
  const first = await buildFromSource(src, {lang: 'en', baseDir: dir});
  assert.deepEqual(first.problems, [], first.problems.join('\n'));
  const want = ['Sprite 1', 36, -28, -45, true, 80, 1, 3];
  assert.deepEqual(read(first.project.targets.find(t => !t.isStage)), want);
  const dc = await decompileSb3(first.buffer, {lang: 'en', assetDir: 'assets'});
  for (const m of dc.media) {
    const abs = path.join(dir, m.file);
    fs.mkdirSync(path.dirname(abs), {recursive: true});
    fs.writeFileSync(abs, m.buffer);
  }
  const again = await buildFromSource(dc.pseudo, {lang: 'en', baseDir: dir});
  assert.deepEqual(again.problems, [], again.problems.join('\n'));
  assert.deepEqual(read(again.project.targets.find(t => !t.isStage)), want, `attributes changed after round-trip:\n${dc.pseudo}`);
});

test('body attribute declarations land on the target at compile time', () => {
  const src = [
    'global g = 0',
    '',
    'sprite "Sprite 1":',
    '  costume "assets/a.svg", "assets/b.svg"',
    '  initial position (36, 28)',
    '  initial size 120',
    '  initial direction 45',
    '  initial rotation style "don\'t rotate"',
    '  draggable',
    '  initial volume 80',
    '  initial costume "b"',
    '',
    '  when green flag clicked:',
    '    g = 1',
    ''
  ].join('\n');
  const out = compile(src, {lang: 'en'});
  const t = out.targets.find(x => !x.isStage);
  assert.equal(t.name, 'Sprite 1');
  assert.deepEqual([t.x, t.y, t.size, t.direction], [36, 28, 120, 45]);
  assert.equal(t.rotationStyle, "don't rotate");
  assert.equal(t.draggable, true);
  assert.equal(t.volume, 80);
  const cs = out.costumeStart[0];
  assert.deepEqual([cs.index, cs.name, cs.isStage], [out.targets.indexOf(t), 'b', false]);
  assert.equal(bareName('Sprite 1'), 'Sprite 1');
  assert.equal(bareName('Sprite:1'), null);
});

test('body attribute restrictions: stage has no body, no duplicates, volume range', () => {
  const stage = 'stage:\n  initial position (1, 2)\n';
  assert.throws(() => compile(stage, {lang: 'en'}));
  const twice = 'sprite A:\n  initial size 50\n  initial size 60\n';
  assert.throws(() => compile(twice, {lang: 'en'}));
  const bad = 'sprite A:\n  initial volume 120\n';
  assert.throws(() => compile(bad, {lang: 'en'}));
});

test('slot occupied by a real block (tag 3) picks the real block, not the shadow default', () => {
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
        S: {opcode: 'looks_say', next: null, topLevel: false, shadow: false, inputs: {MESSAGE: [1, [10, 'ok']]}, fields: {}},
        A: {opcode: 'operator_add', next: null, topLevel: false, shadow: false, inputs: {NUM1: [1, [4, '7']], NUM2: [1, [4, '8']]}}
      }
    }],
    monitors: [], extensions: [], meta: {semver: '3.0.0', vm: '2.3.0', origin: 'probe'}
  };
  const {pseudo, problems} = pseudoFromJson(JSON.stringify(project), {lang: 'en', assetDir: 'assets'});
  assert.deepEqual(problems, []);
  assert.match(pseudo, /repeat\s*\(7 \+ 8\):/, `expected blocked expression to survive:\n${pseudo}`);
  assert.doesNotMatch(pseudo, /repeat \(?10\)?/);
});

test('decompile JSON and decompile zip follow the same rules', async () => {
  const file = path.join(REPO, 'examples', 'lists-en.pseudo');
  const one = await buildFromSource(fs.readFileSync(file, 'utf8'), {baseDir: path.dirname(file), lang: 'en'});
  const fromZip = await decompileSb3(one.buffer, {lang: 'en', assetDir: 'assets'});
  const fromJson = pseudoFromJson(JSON.stringify(one.project), {lang: 'en', assetDir: 'assets'});
  assert.equal(fromJson.pseudo, fromZip.pseudo);
  assert.deepEqual(fromJson.problems, fromZip.problems);

  const dir = path.join(TMP, 'json-path');
  fs.rmSync(dir, {recursive: true, force: true});
  fs.mkdirSync(dir, {recursive: true});
  for (const m of fromZip.media) {
    fs.mkdirSync(path.dirname(path.join(dir, m.file)), {recursive: true});
    fs.writeFileSync(path.join(dir, m.file), m.buffer);
  }
  const rebuilt = await buildFromSource(fromJson.pseudo, {baseDir: dir, lang: 'en'});
  assert.deepEqual(rebuilt.problems, []);
  assert.deepEqual(surface(rebuilt.project), surface(one.project));
  const before = fingerprint(one.project), after = fingerprint(rebuilt.project);
  if (before !== after) assert.fail(`JSON-path round-trip mismatch:\n${fingerprintDiff(before, after)}`);
});
