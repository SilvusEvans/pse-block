// Extension blocks must match ground truth from the vendors, not our memory:
// - Scratch's own pen: the opcodes have to be the ones scratch-vm registers.
// - TurboWarp's Stretch: shape compared against the official Stretch.sb3 sample.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import JSZip from 'jszip';
import {buildFromSource} from '../src/build.js';
import {EXT, EXT_META, EXTENSION_URLS, GENEXT, OPS, MENU_SHADOW, aliasReference} from '../src/core/catalog.js';
import {setLang} from '../src/core/i18n.js';

setLang('en');

const require = createRequire(import.meta.url);

const SAMPLE = new URL('../.ref/turbowarp/Stretch.sb3', import.meta.url);

async function sampleProject () {
  const zip = await JSZip.loadAsync(fs.readFileSync(SAMPLE));
  return JSON.parse(await zip.file('project.json').async('string'));
}

const STRETCH_SRC = 'sprite main:\n  when green flag clicked:\n    set stretch x to(100)\n    change stretch y by(10)\n    set stretch to(80, 120)\n';

test('the generated extension table covers every block and slot used by the official Stretch sample', async () => {
  const pj = await sampleProject();
  const used = new Map();
  for (const t of pj.targets) {
    for (const b of Object.values(t.blocks)) {
      if (!String(b.opcode).startsWith('stretch_')) continue;
      if (!used.has(b.opcode)) used.set(b.opcode, new Set(Object.keys(b.inputs || {})));
      else for (const k of Object.keys(b.inputs || {})) used.get(b.opcode).add(k);
    }
  }
  assert.ok(used.size >= 3, `the sample should use several stretch blocks, actually ${used.size}`);
  for (const [op, slots] of used) {
    const cat = EXT[op];
    assert.ok(cat, `catalog is missing ${op}, which the official sample uses`);
    const mine = new Set(cat.inputs.map(i => i.name));
    assert.deepEqual([...slots].sort(), [...mine].sort(), `${op}'s input slot names do not match the official sample`);
  }
});

test('the stretch project header extensions / extensionURLs match the official sample', async () => {
  const pj = await sampleProject();
  const r = await buildFromSource(STRETCH_SRC);
  assert.deepEqual(r.problems, [], r.problems.join('\n'));
  assert.deepEqual(r.project.extensions, pj.extensions);
  assert.deepEqual(r.project.extensionURLs, pj.extensionURLs);
});

test('stretch blocks emit the same slot names and numeric primitives as the official sample', async () => {
  const pj = await sampleProject();
  const official = {};
  for (const t of pj.targets) for (const b of Object.values(t.blocks)) if (String(b.opcode).startsWith('stretch_')) official[b.opcode] = official[b.opcode] || Object.keys(b.inputs || {});
  const r = await buildFromSource(STRETCH_SRC);
  const mine = {};
  for (const b of Object.values(r.project.targets[1].blocks)) if (b.opcode.startsWith('stretch_')) mine[b.opcode] = Object.keys(b.inputs || {});
  for (const op of Object.keys(mine)) {
    if (!(op in official)) continue;
    assert.deepEqual(mine[op], official[op], `${op} slot names differ from the sample`);
  }
  const set = Object.values(r.project.targets[1].blocks).find(b => b.opcode === 'stretch_setStretch');
  assert.deepEqual(set.inputs, {X: [1, [4, 80]], Y: [1, [4, 120]]});
  assert.ok(EXT['stretch_getX'] && EXT['stretch_getY'], 'the horizontal/vertical stretch readers should be in the table');
});

test('shapes accepted by the official schema: a pen project with a color input is accepted by scratch-parser', async () => {
  const r = await buildFromSource('sprite pen_sprite:\n  when green flag clicked:\n    set pen color to("#12ab34")\n    set stretch x to(120)\n');
  assert.deepEqual(r.problems, [], r.problems.join('\n'));
  const parse = require('scratch-parser');
  const fn = parse.default || parse;
  const [json] = await new Promise((resolve, reject) => {
    fn(r.buffer, false, (err, pair) => err ? reject(err) : resolve(pair));
  });
  const color = Object.values(json.targets[1].blocks).find(b => b.opcode === 'pen_setPenColorToColor');
  assert.deepEqual(color.inputs.COLOR, [1, [9, '#12ab34']], 'the color primitive must be head 9');
  assert.deepEqual(json.extensions, ['pen', 'stretch']);
});

test('music extension block slot names match the generated table, and carry no URL', async () => {
  const r = await buildFromSource([
    'global beat = 0.3',
    'sprite synth:',
    '  var note_pitch = 60',
    '  when green flag clicked:',
    '    set midi instrument(1)',
    '    set tempo to(132)',
    '    play note(note_pitch, beat)',
    '    rest for(1)',
    '    change tempo by(-20)',
    '    say(join("tempo ", tempo()))',
    ''
  ].join('\n'));
  assert.deepEqual(r.problems, [], r.problems.join('\n'));
  assert.deepEqual(r.project.extensions, ['music']);
  assert.equal(r.project.extensionURLs, undefined);
  const blocks = r.project.targets[1].blocks;
  const mine = Object.values(blocks).filter(b => b.opcode.startsWith('music_'));
  assert.deepEqual(mine.map(b => b.opcode).sort(), [
    'music_changeTempo', 'music_getTempo', 'music_midiSetInstrument', 'music_playNoteForBeats', 'music_restForBeats', 'music_setTempo'
  ].sort());
  for (const b of mine) {
    assert.deepEqual(Object.keys(b.inputs).sort(), (GENEXT[b.opcode].inputs || []).map(i => i.name).sort(), `${b.opcode} slot names do not match`);
  }
});

test('built-in pen writes only the id, third-party extensions write the URL', () => {
  assert.equal(EXT_META.pen.url, null);
  assert.match(EXTENSION_URLS.stretch, /^https:\/\/extensions\.turbowarp\.org\/stretch\.js$/);
  assert.equal(EXTENSION_URLS.pen, undefined);
  for (const op of Object.keys(EXT)) {
    if (!op.startsWith('pen_')) continue;
    const b = GENEXT[op];
    assert.equal(b.ext, 'pen', `${op}'s extension id should be pen`);
    assert.ok(['statement', 'boolean', 'reporter', 'hat', 'c-block'].includes(b.kind), `${op} kind=${b.kind}`);
  }
  const penAliases = Object.entries(OPS).filter(([key, s]) => String(s.op || key).startsWith('pen_'));
  assert.ok(penAliases.length >= 10, `English aliases should cover more than 10 pen blocks, actually ${penAliases.length}`);
  for (const [key, s] of penAliases) {
    const op = s.op || key;
    assert.ok(EXT[op], `alias ${key} points at ${op}, which does not exist in the catalog`);
  }
});

test('music menu options come from the extension source and are keyed by English names and indices only', () => {
  const menus = require('../src/core/generated-extensions.json').menus.music;
  assert.equal(menus.DRUM.length, 18);
  assert.equal(menus.INSTRUMENT.length, 21);
  assert.deepEqual(menus.DRUM.map(d => d.value), Array.from({length: 18}, (_, i) => String(i + 1)),
    '_buildMenu uses the 1-based index as the field value');
  for (const it of [...menus.DRUM, ...menus.INSTRUMENT]) {
    assert.match(it.en, new RegExp(`^\\(${it.value}\\) `), `${it.id}'s English name does not match its index`);
    const bare = it.en.replace(/^\(\d+\) /, '');
    assert.equal(MENU_SHADOW.drum.values[bare] ?? MENU_SHADOW.instrument.values[bare], it.value, `${bare} is usable`);
    if (it.zh) {
      assert.equal(MENU_SHADOW.drum.values[it.zh] ?? MENU_SHADOW.instrument.values[it.zh], undefined, 'Chinese menu label is no longer accepted');
    }
  }
  for (const [kind, menu] of [['drum', MENU_SHADOW.drum], ['instrument', MENU_SHADOW.instrument]]) {
    assert.ok(menu.strict && menu.from.ext === 'music', `${kind} should be a strict menu coming from music`);
  }
});

test('play drum / set instrument: English name, index and quoted name all become editor-recognized dropdown blocks', async () => {
  const r = await buildFromSource('stage:\n  when green flag clicked:\n    set instrument("Piano")\n    play drum("Snare Drum", 0.5)\n    set instrument("Electric Guitar")\n    play drum(10, 1)\n');
  assert.deepEqual(r.problems, [], r.problems.join('\n'));
  const blocks = r.project.targets[0].blocks;
  const menuValues = (op, slot, shadow) => Object.entries(blocks).filter(([, b]) => b.opcode === op).map(([pid, b]) => {
    const id = b.inputs[slot][1];
    const sh = blocks[id];
    assert.equal(sh.opcode, shadow, `the ${slot} slot should be filled by the ${shadow} dropdown block`);
    assert.equal(sh.shadow, true, 'the menu block must be marked as a shadow');
    assert.equal(sh.parent, pid, 'the menu block must hang under its parent block');
    return sh.fields[slot][0];
  }).sort();
  assert.deepEqual(menuValues('music_playDrumForBeats', 'DRUM', 'music_menu_DRUM'), ['1', '10']);
  assert.deepEqual(menuValues('music_setInstrument', 'INSTRUMENT', 'music_menu_INSTRUMENT'), ['1', '5']);
  for (const b of Object.values(blocks).filter(b => b.opcode === 'music_playDrumForBeats')) {
    assert.deepEqual(Object.keys(b.inputs).sort(), ['BEATS', 'DRUM'], 'the menu slot is a value input, not a field');
    assert.equal(b.fields.DRUM, undefined);
  }
  assert.ok(r.project.extensions.includes('music'));
  assert.equal(r.project.extensionURLs, undefined, 'music is a Scratch built-in extension');
});

test('a wrong menu option errors immediately and lists the available options', async () => {
  await assert.rejects(() => buildFromSource('stage:\n  when green flag clicked:\n    set instrument("电子琴")', {lang: 'zh-Hans'}),
    e => /INSTRUMENT/.test(e.message) && /Piano/.test(e.message));
  await assert.rejects(() => buildFromSource('stage:\n  when green flag clicked:\n    play drum("not-a-drum")', {lang: 'zh-Hans'}),
    e => /DRUM/.test(e.message));
  const row = aliasReference('en').find(x => x.op === 'music_playDrumForBeats');
  assert.ok(row && row.slots.join(' ').includes('Snare Drum'), 'the quick-reference table should list English menu options');
});

test('TurboWarp tw: the mouse-button block emits a shadow dropdown and declares the extension by id only', async () => {
  const r = await buildFromSource('global right_btn = 0\n\nsprite main:\n  when green flag clicked:\n    if (mouse button down("secondary")):\n      right_btn = 1\n    if (mouse button down("2")):\n      right_btn = 1\n');
  assert.deepEqual(r.problems, [], r.problems.join('\n'));
  assert.deepEqual(r.project.extensions, ['tw']);
  assert.equal(r.project.extensionURLs, undefined);
  const blocks = r.project.targets[1].blocks;
  const calls = Object.values(blocks).filter(b => b.opcode === 'tw_getButtonIsDown');
  assert.equal(calls.length, 2, 'both the English label and the raw index should compile');
  for (const c of calls) {
    assert.deepEqual(Object.keys(c.inputs), ['MOUSE_BUTTON'], 'the menu slot is a value input, not a field');
    const shadow = blocks[c.inputs.MOUSE_BUTTON[1]];
    assert.equal(shadow.opcode, 'tw_menu_mouseButton');
    assert.equal(shadow.shadow, true);
    assert.equal(shadow.parent, Object.keys(blocks).find(k => blocks[k] === c));
    assert.deepEqual(shadow.fields.mouseButton, ['2'], 'secondary / 2 must both resolve to the raw value 2');
  }
});

test('TurboWarp tw: the dropdown options come from the extension source and a wrong one errors', async () => {
  const menus = require('../src/core/generated-extensions.json').menus.tw;
  assert.deepEqual(menus.mouseButton.map(d => d.value), ['0', '1', '2']);
  const menu = MENU_SHADOW.mousebutton;
  assert.ok(menu.strict && menu.from.ext === 'tw' && menu.from.menu === 'mouseButton');
  assert.equal(menu.block, 'tw_menu_mouseButton');
  assert.equal(menu.field, 'mouseButton');
  for (const [label, value] of [['primary', '0'], ['secondary', '2'], ['2', '2']]) {
    assert.equal(menu.values[label], value, `"${label}" should map to ${value}`);
  }
  assert.equal(menu.values['右键'], undefined, 'Chinese label is no longer in the menu table');
  await assert.rejects(() => buildFromSource('stage:\n  when green flag clicked:\n    if (mouse button down("side-key")):\n      hide\n', {lang: 'zh-Hans'}),
    e => /MOUSE_BUTTON/.test(e.message) && /secondary/.test(e.message));
});
