import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildFromSource, PsError, validateProject} from '../src/build.js';
import {compile} from '../src/core/compiler.js';
import {costumeFromFile, soundFromFile, sniffFormat} from '../src/core/project.js';
import {stageMedia} from '../src/core/media-pick.js';
import {setLang, translateMessage} from '../src/core/i18n.js';

// Error assertions below pin English messages; Chinese message translation is checked in one dedicated case.
setLang('en');

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ASSETS = path.join(ROOT, 'examples', 'assets');
const BASE = path.dirname(ASSETS);
const ROOT_DIR = ROOT.replace(/[\\/]+$/, '');
const MD5 = /^[0-9a-f]{32}\.(png|svg|wav)$/;

if (!fs.existsSync(path.join(ASSETS, 'sound.wav'))) await import('../scripts/make-demo-assets.mjs');

test('costume/backdrop/sound: real files are read into the project, the name comes from the filename, md5ext matches the asset', async () => {
  const built = await buildFromSource(
    'sprite meteor:\n  costume "assets/star.svg", "assets/ball.png"\n  sound "assets/sound.wav"\n  when green flag clicked:\n    show\n\nstage:\n  backdrop "assets/stage-bg.png"\n',
    {baseDir: BASE});
  assert.deepEqual(built.problems, [], built.problems.join('\n'));
  const meteor = built.project.targets.find(t => t.name === 'meteor');
  assert.deepEqual(meteor.costumes.map(c => c.name), ['star', 'ball']);
  assert.deepEqual(meteor.costumes.map(c => c.dataFormat), ['svg', 'png']);
  for (const c of meteor.costumes) {
    assert.match(c.md5ext, MD5);
    assert.equal(c.fileName, c.md5ext);
    assert.equal(c.assetId, c.md5ext.split('.')[0]);
    assert.equal(c.rotationCenterX, c.width / 2, 'the rotation center must be the costume center');
    assert.equal(c.rotationCenterY, c.height / 2);
    assert.ok(built.assets.has(c.md5ext), `missing from zip: ${c.md5ext}`);
  }
  assert.equal(meteor.costumes[0].width, 96, 'svg width/height must be read from width/viewBox');
  assert.equal(meteor.costumes[1].width, 64, 'png width/height must be read from the IHDR');
  const stage = built.project.targets[0];
  assert.equal(stage.costumes.length, 1);
  assert.equal(stage.costumes[0].name, 'stage-bg');
  assert.equal(stage.costumes[0].width, 480);
  assert.deepEqual(meteor.sounds.map(s => s.name), ['sound']);
  assert.ok(built.assets.has(meteor.sounds[0].md5ext), 'the wav must be packed into the zip');
  assert.deepEqual(built.media.map(m => ({name: m.name, costumes: m.costumes.length, sounds: m.sounds.length})),
    [{name: 'Stage', costumes: 1, sounds: 0}, {name: 'meteor', costumes: 2, sounds: 1}]);
});

test('assets land under the right target: the same file enters the zip only once', async () => {
  const built = await buildFromSource('sprite a:\n  costume "assets/ball.png"\n\nsprite b:\n  costume "assets/ball.png"\n', {baseDir: BASE});
  const c1 = built.project.targets.find(t => t.name === 'a').costumes[0];
  const c2 = built.project.targets.find(t => t.name === 'b').costumes[0];
  assert.equal(c1.md5ext, c2.md5ext, 'identical content should be the same asset id');
  assert.equal([...built.assets.keys()].filter(k => k === c1.md5ext).length, 1);
  assert.equal(built.assets.get(c1.md5ext).readUInt32BE(16), 64, 'the buffer must still read back the original image IHDR');
});

test('without media declarations the placeholder costume is kept', async () => {
  const built = await buildFromSource('global count = 0\n\nsprite main:\n  when green flag clicked:\n    show\n');
  assert.equal(built.project.targets[0].costumes[0].name, 'backdrop1');
  assert.equal(built.project.targets[0].costumes[0].width, 480);
  assert.ok(built.project.targets[1].costumes[0].name, 'placeholder costume exists');
  assert.deepEqual(built.project.targets[1].sounds, []);
  assert.deepEqual(built.assetSpecs, []);
});

test('a missing file reports a line number and the relative directory instead of producing an empty costume', async () => {
  await assert.rejects(() => buildFromSource('sprite main:\n  costume "assets/nope.png"\n', {baseDir: BASE}),
    e => e instanceof PsError && /costume asset not found/.test(e.message) && /assets[\\/]nope\.png/.test(e.message) && e.line === 2);
  await assert.rejects(() => buildFromSource('sprite main:\n  when green flag clicked:\n    show\n\nsprite second:\n  sound "missing.wav"\n', {baseDir: BASE}),
    e => e instanceof PsError && /sound asset not found/.test(e.message) && e.line === 6);
  await assert.rejects(() => buildFromSource('sprite main:\n  costume "assets/ball.png"\n', {baseDir: ROOT}),
    e => e instanceof PsError && e.message.includes(ROOT_DIR));
});

test('Chinese message translation still works for media errors when lang is zh-Hans', async () => {
  await assert.rejects(() => buildFromSource('sprite main:\n  costume "assets/nope.png"\n', {baseDir: BASE, lang: 'zh-Hans'}),
    e => /造型素材找不到文件/.test(e.message));
});

test('syntax check: a path must be a quoted string, a backdrop can only be written on the stage', () => {
  assert.throws(() => compile('sprite main:\n  costume assets/cat.svg\n'), e => e instanceof PsError);
  assert.throws(() => compile('sprite main:\n  costume ""\n'), e => e instanceof PsError);
  assert.throws(() => compile('sprite main:\n  backdrop "assets/stage-bg.png"\n'), e => e instanceof PsError);
  assert.doesNotThrow(() => compile('stage:\n  costume "assets/stage-bg.png"\n'));
});

test('media declarations do not leak into project.json', async () => {
  const built = await buildFromSource('sprite main:\n  costume "assets/ball.png"\n  sound "assets/sound.wav"\n', {baseDir: BASE});
  const json = JSON.stringify(built.project);
  assert.ok(!json.includes('assets/'), 'the path must not appear in the project');
  assert.ok(!('buffer' in built.project.targets[1].costumes[0]), 'a costume entry keeps only the md5ext reference');
  assert.ok(!('buffer' in built.project.targets[1].sounds[0]), 'a sound entry keeps only the md5ext reference');
});

test('the format is detected from the file header, not the extension', () => {
  const png = fs.readFileSync(path.join(ASSETS, 'ball.png'));
  const wav = fs.readFileSync(path.join(ASSETS, 'sound.wav'));
  assert.equal(sniffFormat(png), 'png');
  assert.equal(sniffFormat(wav), 'wav');
  assert.equal(sniffFormat(Buffer.from('<svg xmlns="x" width="10" height="10"/>')), 'svg');
  assert.equal(sniffFormat(Buffer.from('hello')), null);
  assert.throws(() => costumeFromFile('a.png', wav), e => /音频|audio/i.test(e.message));
  assert.throws(() => soundFromFile('a.wav', png), e => /wav/i.test(e.message));
  const s = soundFromFile('a.wav', wav).sound;
  assert.equal(s.rate, 22050);
  assert.equal(s.sampleCount, 7717, '0.35s × 22050Hz mono');
  assert.equal(s.md5ext, `${s.assetId}.wav`);
});

test('costume/sound names are validated: the name comes from the imported filename', () => {
  const withMedia = 'sprite meteor:\n  costume "assets/star.svg", "assets/ball.png"\n  sound "assets/sound.wav"\n';
  assert.doesNotThrow(() => compile(withMedia + '  when green flag clicked:\n    switch costume("star")\n    start sound("sound")\n', {lang: 'en'}));
  assert.throws(() => compile(withMedia + '  when green flag clicked:\n    switch costume("moon")\n', {lang: 'en'}),
    e => e instanceof PsError && /"moon"/.test(e.message) && /star/.test(e.message));
  assert.throws(() => compile(withMedia + '  when green flag clicked:\n    play sound until done("meow")\n', {lang: 'en'}),
    e => e instanceof PsError && /"meow"/.test(e.message) && /sound/.test(e.message));
  // An index and a variable are determined only at runtime, so they must not be pinned by the name table
  assert.doesNotThrow(() => compile(withMedia + '  var idx = 1\n  when green flag clicked:\n    switch costume(2)\n    switch costume(idx)\n', {lang: 'en'}));
  // A backdrop statement likewise enters the costume name table (on the stage)
  assert.doesNotThrow(() => compile('stage:\n  backdrop "assets/stage-bg.png"\n  when green flag clicked:\n    switch costume("stage-bg")\n', {lang: 'en'}));
});

test('without imported media only a warning is given, compilation is not blocked', () => {
  const out = compile('sprite cat:\n  when green flag clicked:\n    switch costume("costume1")\n    start sound("meow")\n', {lang: 'en'});
  assert.equal(out.warnings.length, 1, out.warnings.join('\n'));
  assert.match(out.warnings[0], /imported no sound; "meow" cannot play/);
});

test('files picked in the dialog: a relative path inside the directory, copied into assets/ outside it', async () => {
  const tmp = path.join(ROOT_DIR, 'out', 'tmp-pick');
  fs.rmSync(tmp, {recursive: true, force: true});
  const base = path.join(tmp, 'proj');
  fs.mkdirSync(path.join(base, 'img'), {recursive: true});
  const inside = path.join(base, 'img', 'ball.png');
  fs.copyFileSync(path.join(ASSETS, 'ball.png'), inside);
  const outside = path.join(tmp, 'beep.wav');
  fs.copyFileSync(path.join(ASSETS, 'sound.wav'), outside);
  const bad = path.join(tmp, 'note.txt');
  fs.writeFileSync(bad, 'hello');
  const r = stageMedia([inside, outside, bad, path.join(tmp, 'missing.png')], base);
  assert.deepEqual(r.items.map(i => [i.rel, i.copied, i.kind, i.name]),
    [['img/ball.png', false, 'costume', 'ball'], ['assets/beep.wav', true, 'sound', 'beep']], JSON.stringify(r.items));
  assert.equal(r.errors.length, 2, JSON.stringify(r.errors));
  assert.ok(fs.existsSync(path.join(base, 'assets', 'beep.wav')), 'the asset must be copied into the project directory');
  const built = await buildFromSource(
    'sprite main:\n  sound "assets/beep.wav"\n  costume "img/ball.png"\n  when green flag clicked:\n    start sound("beep")\n    switch costume("ball")\n',
    {baseDir: base});
  assert.deepEqual(built.problems, [], built.problems.join('\n'));
  assert.deepEqual(built.warnings, []);
  fs.rmSync(tmp, {recursive: true, force: true});
});

test('self-check catches bad assets: illegal md5ext, missing file, sound missing rate', async () => {
  const built = await buildFromSource('sprite main:\n  costume "assets/ball.png"\n  sound "assets/sound.wav"\n', {baseDir: BASE});
  assert.deepEqual(built.problems, [], 'the original project should have no self-check problems');
  const p = JSON.parse(JSON.stringify(built.project));
  const t = p.targets[1];
  t.costumes[0].md5ext = 'zzz.png';
  t.sounds[0].rate = 0;
  const problems = validateProject(p, new Set([...built.assets.keys()].filter(k => k !== t.sounds[0].md5ext)));
  assert.ok(problems.some(x => translateMessage('en', x).includes('md5ext')), problems.join('\n'));
  assert.ok(problems.some(x => translateMessage('en', x).includes('rate')), problems.join('\n'));
  assert.ok(problems.some(x => /sound|声音/i.test(translateMessage('en', x))), problems.join('\n'));
});
