import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {compile, PsError, verifyCatalog} from '../src/core/compiler.js';
import {aliasReference, GEN, EXT} from '../src/core/catalog.js';
import {buildFromSource} from '../src/build.js';
import {validateProject} from '../src/core/validate.js';

const require = createRequire(import.meta.url);

test('alias table matches scratch-blocks definitions', () => {
  const problems = verifyCatalog();
  assert.deepEqual(problems, [], problems.join('\n'));
});

test('block alias table (for UI quick reference) matches catalog and is English-only', () => {
  const rows = aliasReference();
  assert.ok(rows.length >= 90, `too few alias table entries: ${rows.length}`);
  const kinds = new Set();
  for (const r of rows) {
    assert.ok(GEN[r.op] || EXT[r.op], `${r.op} is in no catalog`);
    assert.ok(r.en.length && r.aliases.length && r.aliases.every(a => a === r.en[0] || r.en.includes(a)), `${r.op} should expose only English writable aliases`);
    for (const a of r.en) assert.ok(!/[\u3040-\u30ff\u3400-\u9fff]/.test(a), `${r.op} alias has CJK: ${a}`);
    assert.ok(r.group && r.group !== '其他', `${r.op} has no group`);
    kinds.add(r.kind);
  }
  assert.ok(kinds.size >= 4, `incomplete shapes: ${[...kinds].join(',')}`);
  const pen = rows.filter(r => r.groupKey === 'pen');
  assert.ok(pen.length >= 10 && pen.every(r => r.op.startsWith('pen_')), 'the pen group should stand on its own');
});

test('hello-en.pseudo compiles + structural self-check', async () => {
  const src = fs.readFileSync(new URL('../examples/hello-en.pseudo', import.meta.url), 'utf8');
  const r = await buildFromSource(src);
  assert.deepEqual(r.problems, [], r.problems.join('\n'));
  assert.ok(r.totalBlocks > 25, `too few blocks: ${r.totalBlocks}`);
  const names = r.targets.map(t => t.name);
  assert.deepEqual(names, ['Stage', 'ball', 'shadow'], 'multi-sprite order');
  const ball = r.project.targets.find(t => t.name === 'ball');
  const ops = Object.values(ball.blocks).map(b => b.opcode);
  assert.ok(ops.includes('event_whenflagclicked'), 'green-flag hat');
  assert.ok(ops.includes('procedures_definition'), 'custom block definition');
  assert.ok(ops.includes('procedures_call'), 'custom block call');
  assert.ok(ops.includes('control_create_clone_of'), 'clone');
  assert.ok(ops.includes('data_addtolist'), 'list');
  assert.ok(ops.includes('event_broadcast'), 'broadcast');
  const shadow = r.project.targets.find(t => t.name === 'shadow');
  const shadowOps = Object.values(shadow.blocks).map(b => b.opcode);
  assert.ok(shadowOps.includes('sensing_touchingobject'), 'boolean block');
  assert.ok(shadowOps.includes('control_start_as_clone'), 'clone hat');
});

test('the artifact is a valid zip and is accepted by scratch-parser', async () => {
  const src = fs.readFileSync(new URL('../examples/hello-en.pseudo', import.meta.url), 'utf8');
  const r = await buildFromSource(src);
  assert.equal(r.buffer.slice(0, 2).toString('latin1'), 'PK');
  const parse = require('scratch-parser');
  const fn = parse.default || parse;
  const [json, unpacked] = await new Promise((resolve, reject) => {
    fn(r.buffer, false, (err, pair) => err ? reject(err) : resolve(pair));
  });
  assert.equal(json.targets[0].isStage, true, 'the stage must be targets[0]');
  assert.ok(json.targets.length >= 3);
  assert.match(json.meta.semver, /^3\./);
  assert.ok(unpacked.files['project.json'], 'project.json is inside the zip');
});

test('type error: a number stuffed into a boolean slot', () => {
  assert.throws(() => compile('stage:\n  when green flag clicked:\n    if (5):\n      show\n'), e => e instanceof PsError);
});

test('undeclared variable error carries a line number', () => {
  assert.throws(() => compile('stage:\n  when green flag clicked:\n    say(unknown_var)\n'), e => e instanceof PsError && /3/.test(e.message));
});

test('custom block argument count is checked', () => {
  const src = 'sprite A:\n  def add2(a: num, b: num):\n    show\n  when green flag clicked:\n    add2(1)\n';
  assert.throws(() => compile(src), e => e instanceof PsError);
});

test('a boolean block cannot be inserted into a numeric slot', () => {
  assert.throws(() => compile('stage:\n  when green flag clicked:\n    goto xy(1, mouse down)\n'), e => e instanceof PsError);
});

test('initially hidden flips the sprite\'s saved visible flag and adds no blocks', () => {
  const out = compile('sprite A:\n  initially hidden\n  when green flag clicked:\n    hide\n');
  const sprite = out.targets.find(t => t.name === 'A');
  assert.equal(sprite.visible, false);
  // the directive is a target attribute, not a statement: only the green-flag script exists
  assert.equal(Object.values(sprite.blocks).filter(b => b.topLevel).length, 1);
});

test('initially hidden accepts English spellings and rejects Chinese/Japanese spellings', () => {
  for (const w of ['initially hidden', 'start hidden']) {
    const out = compile(`sprite A:\n  ${w}\n  when green flag clicked:\n    hide\n`);
    assert.equal(out.targets.find(t => t.name === 'A').visible, false, w);
  }
  for (const w of ['初始隱藏', '一開始隱藏', '初期非表示']) {
    assert.throws(() => compile(`sprite A:\n  ${w}\n`), PsError, w);
  }
});

test('a sprite without initially hidden stays visible, and the stage rejects the directive', () => {
  const out = compile('sprite A:\n  when green flag clicked:\n    hide\n');
  assert.equal(out.targets.find(t => t.name === 'A').visible, true);
  assert.throws(() => compile('stage:\n  initially hidden\n'), e => e instanceof PsError);
});

test('target attribute declarations land on the target and emit no blocks', () => {
  const out = compile([
    'sprite A:',
    '  initial position (36, -28)',
    '  initial size 120',
    '  initial direction -45',
    '  initial rotation style "don\'t rotate"',
    '  draggable',
    '  initial volume 80',
    '  when green flag clicked:',
    '    hide',
    ''
  ].join('\n'));
  const t = out.targets.find(x => x.name === 'A');
  assert.deepEqual([t.x, t.y, t.size, t.direction, t.rotationStyle, t.draggable, t.volume],
    [36, -28, 120, -45, "don't rotate", true, 80]);
  assert.equal(Object.values(t.blocks).filter(b => b.topLevel).length, 1);
});

test('target attribute declarations accept English spellings and reject CJK spellings', () => {
  const read = (line, pick) => {
    const t = compile(`sprite A:\n  ${line}\n`).targets.find(x => !x.isStage);
    return pick(t);
  };
  const cases = [
    ['initial position (1, 2)', t => `${t.x},${t.y}`, '1,2'],
    ['initial size 50', t => t.size, 50],
    ['initial direction 30', t => t.direction, 30],
    ['initial rotation style "left-right"', t => t.rotationStyle, 'left-right'],
    ['initial volume 20', t => t.volume, 20],
    ['draggable', t => t.draggable, true]
  ];
  for (const [line, pick, want] of cases) assert.deepEqual(read(line, pick), want, line);
  for (const line of ['初始大小 50', '初期非表示']) {
    assert.throws(() => compile(`sprite A:\n  ${line}\n`), PsError, line);
  }
  const cs = compile('sprite A:\n  initial costume "b"\n').costumeStart[0];
  assert.deepEqual([cs.name, cs.isStage], ['b', false]);
});

test('sprite names may contain spaces (bare or quoted)', () => {
  const nameOf = src => compile(src).targets.find(t => !t.isStage).name;
  assert.equal(nameOf('sprite Sprite 1:\n'), 'Sprite 1');
  assert.equal(nameOf('sprite "Sprite 1":\n'), 'Sprite 1');
  assert.equal(nameOf('sprite Ball One:\n'), 'Ball One');
  assert.equal(nameOf('sprite "a:b":\n'), 'a:b', 'colons require quotes');
  assert.equal(nameOf('sprite "1 player":\n'), '1 player', 'leading digits require quotes');
});

test('an empty stage still yields a valid project', async () => {
  const r = await buildFromSource('stage:\n');
  assert.deepEqual(r.problems, [], r.problems.join('\n'));
  assert.equal(r.project.targets[0].isStage, true);
});

const MENU_SRC = [
  'sprite A:',
  '  costume "a.png"',
  '  sound "b.wav"',
  '  var n = 1',
  '',
  '  when green flag clicked:',
  '    switch costume("a")',
  '    start sound("b")',
  '    if (touching("edge")):',
  '      create clone of("myself")',
  '      move steps(distance to("mouse-pointer"))',
  '',
  'stage:',
  '  backdrop "c.png"',
  '',
  '  when green flag clicked:',
  '    switch backdrop("c")',
  '    next backdrop',
  '',
  '  when backdrop switches("c"):',
  '    say("ok")',
  ''
].join('\n');

function slotBlock (out, targetName, parentOp, slot) {
  const t = out.targets.find(x => x.name === targetName);
  assert.ok(t, `no target ${targetName}`);
  const parent = Object.values(t.blocks).find(b => b.opcode === parentOp);
  assert.ok(parent, `${parentOp} not found`);
  const ref = parent.inputs[slot];
  assert.ok(Array.isArray(ref) && typeof ref[1] === 'string', `${parentOp}.${slot} should point at a block, actually ${JSON.stringify(ref)}`);
  return {block: t.blocks[ref[1]], parentId: parent.id || Object.keys(t.blocks).find(k => t.blocks[k] === parent)};
}

test('touching/clone/costume/sound/backdrop menus become editor-native dropdown blocks', () => {
  const out = compile(MENU_SRC);
  const want = [
    ['A', 'looks_switchcostumeto', 'COSTUME', 'looks_costume', 'COSTUME', 'a'],
    ['A', 'sound_play', 'SOUND_MENU', 'sound_sounds_menu', 'SOUND_MENU', 'b'],
    ['A', 'sensing_touchingobject', 'TOUCHINGOBJECTMENU', 'sensing_touchingobjectmenu', 'TOUCHINGOBJECTMENU', '_edge_'],
    ['A', 'control_create_clone_of', 'CLONE_OPTION', 'control_create_clone_of_menu', 'CLONE_OPTION', '_myself_'],
    ['A', 'sensing_distanceto', 'DISTANCETOMENU', 'sensing_distancetomenu', 'DISTANCETOMENU', '_mouse_'],
    ['Stage', 'looks_switchbackdropto', 'BACKDROP', 'looks_backdrops', 'BACKDROP', 'c'],
    ['Stage', 'event_whenbackdropswitchesto', 'BACKDROP', 'looks_backdrops', 'BACKDROP', 'c']
  ];
  for (const [target, op, slot, menuOp, field, value] of want) {
    const {block, parentId} = slotBlock(out, target, op, slot);
    assert.equal(block.opcode, menuOp, `${op}.${slot} dropdown block`);
    assert.equal(block.shadow, true, `${menuOp} should be marked as a shadow`);
    assert.equal(block.parent, parentId, `${menuOp} parent should point back at the host block`);
    assert.deepEqual(block.fields[field], [value], `${menuOp} field ${field}`);
  }
});

test('a costume slot filled by a variable or number does not get a forced dropdown block', () => {
  const out = compile('sprite A:\n  costume "a.png"\n  var n = 1\n  when green flag clicked:\n    switch costume(n)\n    switch costume(2)\n');
  const t = out.targets.find(x => x.name === 'A');
  const slots = Object.values(t.blocks).filter(b => b.opcode === 'looks_switchcostumeto').map(b => b.inputs.COSTUME);
  assert.equal(slots.length, 2);
  assert.match(JSON.stringify(slots[0]), /^\[1,\[12,"n",/, `a variable should be emitted as a variable block: ${JSON.stringify(slots[0])}`);
  assert.ok(Array.isArray(slots[1][1]), `a number should be emitted as a primitive: ${JSON.stringify(slots[1])}`);
  assert.equal(Object.values(t.blocks).some(b => b.opcode === 'looks_costume'), false, 'no dropdown block should appear');
});

test('hat quoted arguments are still handled by name: broadcast and key menus are unaffected by the costume menu rules', () => {
  const out = compile('sprite A:\n  when green flag clicked:\n    broadcast("start")\n  when I receive("start"):\n    show\n  when key pressed("space"):\n    show\n');
  const t = out.targets.find(x => x.name === 'A');
  const bc = Object.values(t.blocks).find(b => b.opcode === 'event_broadcast');
  const shadow = t.blocks[bc.inputs.BROADCAST_INPUT[1]];
  assert.equal(shadow.opcode, 'event_broadcast_menu');
  assert.equal(shadow.fields.BROADCAST_OPTION[0], 'start');
  assert.equal(out.targets[0].broadcasts[shadow.fields.BROADCAST_OPTION[1]], 'start', 'the broadcast must be registered in stage.broadcasts');
  const hat = Object.values(t.blocks).find(b => b.opcode === 'event_whenbroadcastreceived');
  assert.deepEqual(hat.fields.BROADCAST_OPTION[0], 'start');
  const key = Object.values(t.blocks).find(b => b.opcode === 'event_whenkeypressed');
  assert.deepEqual(key.fields.KEY_OPTION, ['space']);
});

test('verifyCatalog catches a misspelled dynamic menu field name', () => {
  const {MENU_SHADOW} = require('../src/core/catalog.js');
  const original = MENU_SHADOW.costume.field;
  MENU_SHADOW.costume.field = 'COSTUMES';
  try {
    const problems = verifyCatalog();
    assert.ok(problems.some(p => /looks_switchcostumeto.*COSTUMES/.test(p)), problems.join('\n'));
  } finally {
    MENU_SHADOW.costume.field = original;
    assert.deepEqual(verifyCatalog(), []);
  }
});

test('verifyCatalog catches a misspelled extension menu shadow block name', () => {
  const {MENU_SHADOW} = require('../src/core/catalog.js');
  const original = MENU_SHADOW.drum.block;
  MENU_SHADOW.drum.block = 'music_drum';
  try {
    const problems = verifyCatalog();
    assert.ok(problems.some(p => /music_playDrumForBeats.*music_menu_DRUM/.test(p)), problems.join('\n'));
  } finally {
    MENU_SHADOW.drum.block = original;
    assert.deepEqual(verifyCatalog(), []);
  }
});

test('verifyCatalog catches an illegal value in a static dropdown', () => {
  const {MENU_SHADOW} = require('../src/core/catalog.js');
  const m = MENU_SHADOW.mathop;
  const original = m.values.ceiling;
  m.values.ceiling = 'bogus_ceil';
  try {
    const problems = verifyCatalog();
    assert.ok(problems.some(p => /bogus_ceil/.test(p) && /mathop/.test(p)), problems.join('\n'));
  } finally {
    m.values.ceiling = original;
    assert.deepEqual(verifyCatalog(), []);
  }
});

test('static dropdowns become field values, dynamic menus become shadow dropdown blocks', () => {
  const out = compile([
    'sprite Cat:',
    '  when green flag clicked:',
    '    go to front back("front")',
    '    go layers("forward", 2)',
    '    set drag mode("draggable")',
    '    set effect("ghost", 40)',
    '    change effect("brightness", 5)',
    '    set sound effect("pan left/right", 0)',
    '    change sound effect("pitch", 10)',
    '    clear sound effects',
    '    point towards("mouse-pointer")',
    '    goto object("random position")',
    '    glideto object(1, "mouse-pointer")',
    '    say(costume number name("number"))',
    '    say(backdrop number name("name"))',
    '    say(current("day of week"))',
    '    say(days since 2000)',
    '    change volume by(10)',
    '    say(volume)',
    '    say(loudness)',
    '    say(username)',
    '    think for("hmm", 1)',
    '    hide all sprites'
  ].join('\n'));
  const t = out.targets.find(x => x.name === 'Cat');
  const byOp = op => Object.values(t.blocks).find(b => b.opcode === op);
  const field = (op, f) => byOp(op).fields[f];
  assert.deepEqual(field('looks_gotofrontback', 'FRONT_BACK'), ['front']);
  assert.deepEqual(field('looks_goforwardbackwardlayers', 'FORWARD_BACKWARD'), ['forward']);
  assert.deepEqual(field('sensing_setdragmode', 'DRAG_MODE'), ['draggable']);
  assert.deepEqual(field('looks_costumenumbername', 'NUMBER_NAME'), ['number']);
  assert.deepEqual(field('looks_backdropnumbername', 'NUMBER_NAME'), ['name']);
  assert.deepEqual(field('sensing_current', 'CURRENTMENU'), ['DAYOFWEEK']);
  assert.deepEqual(field('looks_seteffectto', 'EFFECT'), ['GHOST']);
  assert.deepEqual(field('looks_changeeffectby', 'EFFECT'), ['BRIGHTNESS']);
  assert.deepEqual(field('sound_seteffectto', 'EFFECT'), ['PAN']);
  assert.deepEqual(field('sound_changeeffectby', 'EFFECT'), ['PITCH']);
  assert.ok(byOp('sound_cleareffects'));
  const menu = (op, slot) => {
    const sh = t.blocks[byOp(op).inputs[slot][1]];
    assert.equal(sh.shadow, true, `${op}.${slot} dropdown block must be marked as a shadow`);
    return sh;
  };
  assert.equal(menu('motion_pointtowards', 'TOWARDS').opcode, 'motion_pointtowards_menu');
  assert.deepEqual(menu('motion_pointtowards', 'TOWARDS').fields.TOWARDS, ['_mouse_']);
  assert.equal(menu('motion_goto', 'TO').opcode, 'motion_goto_menu');
  assert.deepEqual(menu('motion_goto', 'TO').fields.TO, ['_random_']);
  assert.equal(menu('motion_glideto', 'TO').opcode, 'motion_glideto_menu');
  assert.ok(byOp('sensing_dayssince2000'), 'an alias starting with a digit must also be writable');
  assert.ok(byOp('sound_volume') && byOp('sensing_loudness') && byOp('sensing_username'));
  assert.deepEqual(byOp('looks_thinkforsecs').inputs.MESSAGE[1][1], 'hmm');
  assert.ok(byOp('looks_hideallsprites'));
});

test('TurboWarp extra blocks: rotation/scene/camera/stretch/counter/loop/concurrency', async () => {
  const src = [
    'sprite Cat:',
    '  var i = 0',
    '  list queue',
    '  when green flag clicked:',
    '    set rotation style("don\'t rotate")',
    '    align scene("bottom-left")',
    '    scroll right(40)',
    '    scroll up(-10)',
    '    say(x scroll)',
    '    set stretch(30)',
    '    change stretch(5)',
    '    show list(queue)',
    '    hide list(queue)',
    '    increment counter',
    '    say(counter)',
    '    clear counter',
    '    for each(i, 10):',
    '      say(join("item ", i))',
    '    while (color touching color("#ff0000", "#00ff00")):',
    '      show',
    '    all at once:',
    '      if (loud):',
    '        say(user id)',
    '    if (online):',
    '      say("online")',
    '    set stretch x to(2)',
    '    change stretch by(1, -1)',
    '',
    '  when touching object("edge"):',
    '    say("touched")'
  ].join('\n');
  const built = await buildFromSource(src);
  assert.deepEqual(built.problems, [], built.problems.join('\n'));
  const out = built.project;
  assert.deepEqual(validateProject(out), [], validateProject(out).join('\n'));
  const t = out.targets.find(x => x.name === 'Cat');
  const byOp = op => Object.values(t.blocks).find(b => b.opcode === op);
  assert.deepEqual(byOp('motion_setrotationstyle').fields.STYLE, ["don't rotate"]);
  assert.deepEqual(byOp('motion_align_scene').fields.ALIGNMENT, ['bottom-left']);
  assert.deepEqual(byOp('motion_scroll_right').inputs.DISTANCE[1], [4, 40]);
  assert.ok(byOp('motion_xscroll') && byOp('looks_setstretchto') && byOp('looks_changestretchby'));
  const varReg = Object.assign({}, ...out.targets.map(x => x.variables));
  const listReg = Object.assign({}, ...out.targets.map(x => x.lists));
  const listEntry = Object.entries(listReg).find(([, v]) => v[0] === 'queue');
  assert.ok(listEntry, 'the list must be registered in target.lists');
  assert.deepEqual(byOp('data_showlist').fields.LIST, ['queue', listEntry[0]], 'the list field must be written as [name, id]');
  assert.deepEqual(byOp('data_hidelist').fields.LIST, ['queue', listEntry[0]]);
  assert.ok(byOp('control_incr_counter') && byOp('control_get_counter') && byOp('control_clear_counter'));
  const each = byOp('control_for_each');
  const vid = each.fields.VARIABLE[1];
  assert.deepEqual(each.fields.VARIABLE, ['i', vid]);
  assert.equal(varReg[vid][0], 'i', 'the loop variable reuses the same-named variable instead of creating another');
  const sayInLoop = t.blocks[each.inputs.SUBSTACK[1]];
  const join = t.blocks[sayInLoop.inputs.MESSAGE[1]];
  assert.deepEqual(join.inputs.STRING2[1], [12, 'i', vid], 'the loop body sees the very same variable');
  assert.equal(sayInLoop.opcode, 'looks_say');
  const while_ = byOp('control_while');
  assert.equal(t.blocks[while_.inputs.CONDITION[1]].opcode, 'sensing_coloristouchingcolor');
  assert.deepEqual(t.blocks[while_.inputs.CONDITION[1]].inputs.COLOR[1], [9, '#ff0000'], 'the color slot uses primitive number 9');
  assert.equal(t.blocks[byOp('control_all_at_once').inputs.SUBSTACK[1]].opcode, 'control_if');
  assert.ok(byOp('sensing_loud') && byOp('sensing_userid'));
  assert.ok(byOp('sensing_online'), 'online-status block');
  assert.ok(byOp('stretch_setStretchX') && byOp('stretch_changeStretch'));
  const hat = byOp('event_whentouchingobject');
  const hatShadowId = hat.inputs.TOUCHINGOBJECTMENU[1];
  const hatShadow = t.blocks[hatShadowId];
  assert.equal(hatShadow.opcode, 'event_touchingobjectmenu');
  assert.equal(hatShadow.shadow, true);
  assert.deepEqual(hatShadow.fields.TOUCHINGOBJECTMENU, ['_edge_']);
  assert.equal(hat.topLevel, true);
});

test('if/else emits a complete control_if_else', async () => {
  const src = [
    'sprite Cat:',
    '  list names',
    '  when green flag clicked:',
    '    add to list("Ann", names)',
    '    if (list contains(names, "Ann")):',
    '      say("in")',
    '    else:',
    '      say("out")',
    '    repeat (2):',
    '      if (loud):',
    '        show',
    '      else:',
    '        hide',
    ''
  ].join('\n');
  const built = await buildFromSource(src);
  assert.deepEqual(built.problems, [], built.problems.join('\n'));
  assert.deepEqual(validateProject(built.project), [], validateProject(built.project).join('\n'));
  const t = built.project.targets.find(x => x.name === 'Cat');
  const ifs = Object.entries(t.blocks).filter(([, b]) => b.opcode === 'control_if_else');
  assert.equal(ifs.length, 2);
  for (const [id, b] of ifs) {
    for (const slot of ['CONDITION', 'SUBSTACK', 'SUBSTACK2']) {
      assert.ok(b.inputs[slot], `${id} is missing ${slot}`);
      assert.equal(t.blocks[b.inputs[slot][1]].parent, id, `${slot}'s child block must point back at if_else`);
    }
    assert.equal(t.blocks[b.inputs.SUBSTACK[1]].next, null);
    assert.equal(t.blocks[b.inputs.SUBSTACK2[1]].next, null);
  }
  const [, cond] = ifs[0];
  assert.equal(t.blocks[cond.inputs.CONDITION[1]].opcode, 'data_listcontainsitem');
  assert.equal(t.blocks[cond.inputs.SUBSTACK[1]].opcode, 'looks_say');
  assert.deepEqual(t.blocks[cond.inputs.SUBSTACK[1]].inputs.MESSAGE[1][1], 'in');
  assert.deepEqual(t.blocks[cond.inputs.SUBSTACK2[1]].inputs.MESSAGE[1][1], 'out');
  assert.equal(ifs[1][1].inputs.CONDITION[1], Object.entries(t.blocks).find(([, b]) => b.opcode === 'sensing_loud')?.[0], 'the boolean slot is fed by sensing_loud');
});

test('list index dropdowns and list-content reporters', async () => {
  const src = [
    'sprite Cat:',
    '  list queue',
    '  var i = 2',
    '  when green flag clicked:',
    '    add to list("A", queue)',
    '    say(item of list("random", queue))',
    '    say(item of list(i, queue))',
    '    replace item of list("last", "B", queue)',
    '    insert at of list(1, "C", queue)',
    '    delete of list("all", queue)',
    '    say(list contents(queue))',
    '    say(length of list(queue))',
    '    say(item num of list("A", queue))',
    ''
  ].join('\n');
  const built = await buildFromSource(src);
  assert.deepEqual(built.problems, [], built.problems.join('\n'));
  const out = built.project;
  assert.deepEqual(validateProject(out), [], validateProject(out).join('\n'));
  const t = out.targets.find(x => x.name === 'Cat');
  const findId = opcode => Object.entries(t.blocks).find(([, b]) => b.opcode === opcode);
  const listReg = Object.assign({}, ...out.targets.map(x => x.lists));
  const varReg = Object.assign({}, ...out.targets.map(x => x.variables));
  const lid = Object.entries(listReg).find(([, v]) => v[0] === 'queue')[0];
  const iid = Object.entries(varReg).find(([, v]) => v[0] === 'i')[0];

  const [itemId, item] = findId('data_itemoflist');
  const rnd = t.blocks[item.inputs.INDEX[1]];
  assert.equal(rnd.opcode, 'data_listindexrandom');
  assert.equal(rnd.shadow, true);
  assert.deepEqual(rnd.fields.INDEX, ['random']);
  assert.equal(rnd.parent, itemId, 'the shadow block parent points at the parent block');
  assert.deepEqual(item.fields.LIST, ['queue', lid]);
  const item2 = Object.entries(t.blocks).filter(([, b]) => b.opcode === 'data_itemoflist')[1][1];
  assert.deepEqual(item2.inputs.INDEX[1], [12, 'i', iid], 'a variable used as an index still goes through an expression');

  const [, del] = findId('data_deleteoflist');
  const all = t.blocks[del.inputs.INDEX[1]];
  assert.equal(all.opcode, 'data_listindexall');
  assert.deepEqual(all.fields.INDEX, ['all']);

  const [, rep] = findId('data_replaceitemoflist');
  assert.equal(t.blocks[rep.inputs.INDEX[1]].opcode, 'data_listindexrandom');
  assert.deepEqual(t.blocks[rep.inputs.INDEX[1]].fields.INDEX, ['last']);
  const [, contents] = findId('data_listcontents');
  assert.deepEqual(contents.fields.LIST, ['queue', lid]);
  assert.equal(contents.topLevel, false);
  for (const op of ['data_lengthoflist', 'data_itemnumoflist']) {
    const [, b] = Object.entries(t.blocks).find(([, x]) => x.opcode === op);
    assert.deepEqual(b.fields.LIST, ['queue', lid], `${op}'s LIST field`);
  }

  assert.throws(() => compile('sprite Cat:\n  list queue\n  when green flag clicked:\n    say(item of list("all", queue))\n'),
    e => e instanceof PsError);
});

test('the infix != emits not(a == b), and neither operand may be dropped', () => {
  const out = compile('global a = 1\n\nsprite A:\n  when green flag clicked:\n    if (a != 2):\n      show\n');
  const t = out.targets.find(x => x.name === 'A');
  const blocks = Object.values(t.blocks);
  const nots = blocks.filter(b => b.opcode === 'operator_not');
  assert.equal(nots.length, 1, `!= should be wrapped in exactly one not, actually ${nots.length} levels`);
  const innerId = nots[0].inputs.OPERAND[1];
  assert.equal(typeof innerId, 'string', 'OPERAND should point at the inner comparison block');
  const inner = t.blocks[innerId];
  assert.equal(inner.opcode, 'operator_equals', `the inner block should be operator_equals, actually ${inner.opcode}`);
  assert.ok(inner.inputs.OPERAND1, 'the left operand was dropped');
  assert.deepEqual(inner.inputs.OPERAND2, [1, [4, 2]], 'the right operand was dropped');
});

test('custom block warp emits warp="true" (on both definition and prototype)', () => {
  const out = compile([
    'sprite A:',
    '  def draw(n: num) warp:',
    '    show',
    '  def plain():',
    '    show',
    '  def fast warp:',
    '    show',
    '  when green flag clicked:',
    '    draw(1)',
    '    plain()',
    '    fast()',
    ''
  ].join('\n'));
  const t = out.targets.find(x => x.name === 'A');
  const defs = Object.values(t.blocks).filter(b => b.opcode === 'procedures_definition');
  const protos = Object.values(t.blocks).filter(b => b.opcode === 'procedures_prototype');
  assert.equal(defs.length, 3);
  const find = (list, code) => {
    const b = list.find(x => x.mutation.proccode === code);
    assert.ok(b, `proccode ${code} not found`);
    return b;
  };
  assert.equal(find(defs, 'draw %n').mutation.warp, 'true');
  assert.equal(find(defs, 'plain').mutation.warp, 'false');
  assert.equal(find(defs, 'fast').mutation.warp, 'true');
  assert.equal(find(protos, 'draw %n').mutation.warp, 'true');
  assert.equal(find(protos, 'plain').mutation.warp, 'false');
  assert.equal(find(protos, 'fast').mutation.warp, 'true');
  assert.equal(typeof find(defs, 'plain').mutation.warp, 'string');
});

test('the infix <= and >= emit not(a > b) / not(a < b), and neither operand may be dropped', () => {
  const out = compile('global a = 1\n\nsprite A:\n  when green flag clicked:\n    if (a <= 2):\n      show\n    if (a >= 2):\n      show\n');
  const t = out.targets.find(x => x.name === 'A');
  const blocks = Object.values(t.blocks);
  const nots = blocks.filter(b => b.opcode === 'operator_not');
  assert.equal(nots.length, 2, `each comparison is wrapped in one not, actually ${nots.length} levels`);
  const inner = nots.map(n => t.blocks[n.inputs.OPERAND[1]]);
  assert.deepEqual(inner.map(b => b.opcode).sort(), ['operator_gt', 'operator_lt']);
  for (const b of inner) {
    assert.ok(b.inputs.OPERAND1, `${b.opcode}'s left operand was dropped`);
    assert.deepEqual(b.inputs.OPERAND2, [1, [4, 2]], `${b.opcode}'s right operand was dropped`);
  }
});

test('show/hide variable emit the block AND a monitors[] record (the watcher HUD)', async () => {
  const src = [
    'global score = 0',
    'global hp = 100',
    'global debug_flag = 0',
    '',
    'sprite Ship:',
    '  private seg = 3',
    '  when green flag clicked:',
    '    show variable(score)',
    '    show variable(hp, "slider", 0, 100)',
    '    show variable(seg, "large", 30, 300)',
    '    hide variable(debug_flag)',
    ''
  ].join('\n');
  const built = await buildFromSource(src);
  assert.deepEqual(built.problems, [], built.problems.join('\n'));
  assert.deepEqual(validateProject(built.project), [], validateProject(built.project).join('\n'));
  const ms = built.project.monitors;
  assert.equal(ms.length, 4, `one record per variable, actually ${ms.length}`);
  const byName = n => ms.find(m => m.params.VARIABLE === n);
  const varReg = Object.assign({}, ...built.project.targets.map(x => x.variables));
  for (const [n, m] of [['score', byName('score')], ['hp', byName('hp')], ['seg', byName('seg')]]) {
    assert.ok(m, `no monitor for ${n}`);
    assert.equal(m.opcode, 'data_variable');
    assert.equal(m.id, Object.entries(varReg).find(([, v]) => v[0] === n)[0], `${n}: id must be the variable id`);
  }
  assert.equal(byName('score').mode, 'default');
  assert.deepEqual([byName('score').x, byName('score').y], [null, null], 'null = let Scratch auto-position it');
  assert.equal(byName('score').spriteName, null, 'a global variable is watched without a sprite');
  assert.equal(byName('hp').mode, 'slider');
  assert.deepEqual([byName('hp').sliderMin, byName('hp').sliderMax], [0, 100]);
  assert.equal(byName('seg').mode, 'large');
  assert.deepEqual([byName('seg').x, byName('seg').y], [30, 300]);
  assert.equal(byName('seg').spriteName, 'Ship', 'a private variable monitor must name its owner or the VM cannot re-bind it');
  assert.equal(byName('debug_flag').visible, false);
  const t = built.project.targets.find(x => x.name === 'Ship');
  const shows = Object.values(t.blocks).filter(b => b.opcode === 'data_showvariable');
  assert.equal(shows.length, 3);
  for (const b of shows) {
    assert.deepEqual(Object.keys(b.fields), ['VARIABLE']);
    assert.deepEqual(b.inputs, {}, `${b.fields.VARIABLE[0]}: monitor metadata leaked into the block inputs`);
  }
  assert.deepEqual(byName('seg').params, {VARIABLE: 'seg'});
});

test('monitor metadata args are rejected loudly instead of being dropped', async () => {
  const bad = [
    'global score = 0\n\nsprite A:\n  when green flag clicked:\n    show variable(score, 大)\n',
    'global score = 0\n\nsprite A:\n  when green flag clicked:\n    show variable(score, "purple")\n',
    'global score = 0\n\nsprite A:\n  when green flag clicked:\n    show variable(score, "default", 30)\n',
    'global score = 0\n\nsprite A:\n  when green flag clicked:\n    show variable(score, "default", 30, 高)\n'
  ];
  for (const src of bad) {
    assert.throws(() => compile(src), PsError, `should have rejected: ${src.split('\n').pop().trim()}`);
  }
});

test('Scratch 2 legacy no-op blocks are warned about, not silently emitted as dead code', async () => {
  const src = [
    'global shake = 0',
    '',
    'sprite A:',
    '  when green flag clicked:',
    '    scroll right(3)',
    '    scroll up(0 - x scroll)',
    '    shake = y scroll',
    ''
  ].join('\n');
  const built = await buildFromSource(src);
  assert.deepEqual(built.problems, [], built.problems.join('\n'));
  // one warning per opcode (not per use), carrying the line the author wrote
  assert.equal(built.warnings.length, 4, JSON.stringify(built.warnings));
  assert.ok(built.warnings[0].startsWith('[line 5]'), built.warnings[0]);
  assert.ok(built.warnings[1].startsWith('[line 6]'), built.warnings[1]);
  assert.ok(built.warnings[2].startsWith('[line 6]'), built.warnings[2]);
  assert.ok(built.warnings[3].startsWith('[line 7]'), built.warnings[3]);
  const t = built.project.targets.find(x => x.name === 'A');
  const ops = Object.values(t.blocks).map(b => b.opcode).filter(o => o.startsWith('motion_'));
  assert.deepEqual(ops.sort(), ['motion_scroll_right', 'motion_scroll_up', 'motion_yscroll', 'motion_xscroll'].sort(), ops.join(','));
});

test("a monitor's initial visibility comes from the first script that touches it", async () => {
  const src = [
    'global msg = ""',
    '',
    'sprite A:',
    '  when green flag clicked:',
    '    show variable(msg, "large", 150, 150)',
    '    hide variable(msg)',
    '  when I receive("done"):',
    '    show variable(msg)',
    ''
  ].join('\n');
  const built = await buildFromSource(src);
  assert.deepEqual(built.problems, [], built.problems.join('\n'));
  const m = built.project.monitors[0];
  assert.equal(built.project.monitors.length, 1);
  assert.equal(m.visible, false, 'a later script must not rewrite the HUD state the project opens with');
  assert.deepEqual([m.mode, m.x, m.y], ['large', 150, 150]);
  assert.equal('script' in m, false, 'compiler bookkeeping leaked into project.monitors');
  assert.deepEqual(validateProject(built.project), [], validateProject(built.project).join('\n'));
});

test('inline # and // comments are ignored, and a # inside a string survives', async () => {
  const src = [
    'global count = 0   // trailing comment',
    '',
    'sprite A:',
    '  initially hidden        # target directive comment',
    '  when green flag clicked:',
    '    say("a#b")     # a # inside a string is not a comment',
    '    count += 1   // compound assignment',
    '    count = count / 2   // single slash is division',
    ''
  ].join('\n');
  const built = await buildFromSource(src);
  assert.deepEqual(built.problems, [], built.problems.join('\n'));
  const t = built.project.targets.find(x => x.name === 'A');
  assert.equal(t.visible, false, 'a trailing comment must not break a target-level directive');
  assert.ok(JSON.stringify(built.project).includes('a#b'), 'a # inside a string literal is content');
  assert.deepEqual(validateProject(built.project), [], validateProject(built.project).join('\n'));
});
