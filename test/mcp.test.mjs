import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {callTool, TOOL_DEFINITIONS, McpToolError} from '../src/mcp/tools.js';
import JSZip from 'jszip';
import {createMcpServer, LATEST_PROTOCOL_VERSION} from '../src/mcp/server.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = path.join(REPO, 'out', 'tmp-mcp-test');

test('MCP tools/list exposes 6 well-formed tools with JSON schemas', async () => {
  const server = createMcpServer();
  const res = await server.handleMessage({jsonrpc: '2.0', id: 1, method: 'tools/list', params: {}});
  assert.equal(res.result.tools.length, 6);
  assert.deepEqual(res.result.tools.map(t => t.name), TOOL_DEFINITIONS.map(t => t.name));
  for (const t of res.result.tools) {
    assert.equal(t.inputSchema.type, 'object');
    assert.ok(t.description.length > 10);
  }
});

test('MCP lifecycle: initialize negotiates protocol, notifications ignored, unknown method is JSON-RPC error', async () => {
  const server = createMcpServer();
  const init = await server.handleMessage({jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2024-11-05'}});
  assert.equal(init.result.protocolVersion, '2024-11-05');
  assert.deepEqual(init.result.capabilities, {tools: {listChanged: false}});
  const future = await server.handleMessage({jsonrpc: '2.0', id: 2, method: 'initialize', params: {protocolVersion: '2099-01-01'}});
  assert.equal(future.result.protocolVersion, LATEST_PROTOCOL_VERSION);
  assert.equal(await server.handleMessage({jsonrpc: '2.0', method: 'notifications/initialized'}), null);
  const ping = await server.handleMessage({jsonrpc: '2.0', id: 3, method: 'ping'});
  assert.deepEqual(ping.result, {});
  const missing = await server.handleMessage({jsonrpc: '2.0', id: 4, method: 'no/such'});
  assert.equal(missing.error.code, -32601);
});

test('compile_pseudo + inspect_sb3 + decompile_sb3 round-trip, writes files only on valid compile', async () => {
  fs.mkdirSync(TMP, {recursive: true});
  const sb3File = path.join(TMP, 'hello-out.sb3');
  if (fs.existsSync(sb3File)) fs.unlinkSync(sb3File);
  const src = fs.readFileSync(path.join(REPO, 'examples/hello-zh-Hans.pseudo'), 'utf8');

  const badSrc = 'stage:\n  当绿旗被点击:\n    移动步(1';
  const bad = await callTool('compile_pseudo', {source: badSrc, outputPath: sb3File, lang: 'zh-Hans'});
  assert.equal(bad.isError, true);
  assert.equal(bad.payload.ok, false);
  assert.equal(fs.existsSync(sb3File), false, 'failed compile must not write output');

  const compiled = await callTool('compile_pseudo', {source: src, outputPath: sb3File, parseCheck: true, lang: 'zh-Hans'});
  assert.equal(compiled.isError, false);
  assert.equal(compiled.payload.ok, true);
  assert.equal(compiled.payload.savedTo, sb3File);
  assert.ok(compiled.payload.totalBlocks >= 25);
  assert.equal(compiled.payload.problems.length, 0);
  assert.equal(compiled.payload.parseCheck.ok, true);

  const inspected = await callTool('inspect_sb3', {sb3Path: sb3File, lang: 'zh-Hans'});
  assert.equal(inspected.payload.ok, true);
  assert.ok(inspected.payload.totalBlocks >= 25);
  assert.equal(inspected.payload.targetCount, compiled.payload.targets.length);

  const pseudoFile = path.join(TMP, 'roundtrip.pseudo');
  const dc = await callTool('decompile_sb3', {sb3Path: sb3File, outputPath: pseudoFile, lang: 'zh-Hans'});
  assert.equal(dc.payload.ok, true);
  assert.equal(dc.payload.savedTo, pseudoFile);
  assert.ok(fs.existsSync(pseudoFile));
  assert.ok(dc.payload.pseudo.includes('舞台') || dc.payload.pseudo.includes('stage'));

  // Decompiled pseudocode compiles again when baseDir points at the exported assets directory's parent.
  const re = await callTool('compile_pseudo', {source: dc.payload.pseudo, baseDir: path.dirname(pseudoFile), lang: 'zh-Hans'});
  assert.equal(re.payload.ok, true, re.payload.problems.join('; '));
});

test('decompile_sb3 supports sb3Base64 input and rejects bad input cleanly', async () => {
  const src = fs.readFileSync(path.join(REPO, 'examples/hello-en.pseudo'), 'utf8');
  const compiled = await callTool('compile_pseudo', {source: src, lang: 'en'});
  assert.equal(compiled.payload.ok, true);
  // Compile once to disk to get raw bytes via outputPath.
  const tmpSb3 = path.join(TMP, 'hello-en-base64.sb3');
  await callTool('compile_pseudo', {source: src, outputPath: tmpSb3, lang: 'en'});
  const b64 = fs.readFileSync(tmpSb3).toString('base64');
  const dc = await callTool('decompile_sb3', {sb3Base64: b64, lang: 'en'});
  assert.ok(dc.payload.pseudo.includes('when green flag clicked'));
  assert.equal(dc.payload.sb3Base64, undefined, 'includeBase64 defaults to false');

  const withB64 = await callTool('decompile_sb3', {sb3Path: tmpSb3, includeBase64: true, lang: 'en'});
  assert.equal(withB64.payload.sb3Base64, b64, 'includeBase64 returns the original .sb3 bytes as Base64');

  await assert.rejects(() => callTool('decompile_sb3', {sb3Base64: 'bm90LWEtemlw'}), /不是 \.sb3 ZIP|不是有效的 \.sb3 ZIP/);
  await assert.rejects(() => callTool('inspect_sb3', {sb3Path: path.join(TMP, 'does-not-exist.sb3')}), /不存在/);
});

test('list_blocks and get_block return accurate aliases, slots and dropdown raw values', async () => {
  const list = await callTool('list_blocks', {query: '移动', group: 'motion', lang: 'zh-Hans'});
  assert.ok(list.payload.blocks.some(b => b.op === 'motion_movesteps'));

  const move = await callTool('get_block', {op: 'motion_movesteps', lang: 'zh-Hans'});
  assert.equal(move.payload.op, 'motion_movesteps');
  assert.equal(move.payload.params[0].name, 'STEPS');
  assert.equal(move.payload.params[0].type, 'num');

  const key = await callTool('get_block', {name: '按键按下', lang: 'zh-Hans'});
  assert.equal(key.payload.op, 'sensing_keypressed');
  assert.equal(key.payload.kind, 'boolean');
  const keyMenu = key.payload.params[0].menu;
  assert.equal(keyMenu.strict, true);
  assert.ok(keyMenu.options.some(o => o.dslValue === '空格' && o.scratchValue === 'space'));

  // Menu option returned by get_block compiles directly into a program.
  const opt = keyMenu.options.find(o => o.dslValue === '空格').dslValue;
  const compiled = await callTool('compile_pseudo', {
    source: `stage:\n  when green flag clicked:\n    如果 (按键按下("${opt}")):\n      等待(0.1)`,
    lang: 'zh-Hans'
  });
  assert.equal(compiled.payload.ok, true, compiled.payload.problems.join('; '));

  const zhSyntax = await callTool('get_syntax', {lang: 'zh-Hans'});
  const enSyntax = await callTool('get_syntax', {lang: 'en'});
  assert.ok(zhSyntax.payload.syntax.includes('全局') || zhSyntax.payload.syntax.includes('角色'));
  assert.notEqual(zhSyntax.payload.syntax, enSyntax.payload.syntax);
});

test('list_blocks schema matches implementation for limit (1-200, 0 rejected)', async () => {
  const schema = TOOL_DEFINITIONS.find(t => t.name === 'list_blocks').inputSchema.properties.limit;
  assert.equal(schema.minimum, 1);
  assert.equal(schema.maximum, 200);
  assert.doesNotMatch(schema.description, /0 表示/);

  const zero = await callTool('list_blocks', {limit: 0}).catch(e => ({err: e}));
  assert.equal(zero.err?.code || zero.payload?.code, 'INVALID_PARAMS', 'limit 0 is rejected consistently with schema');
  const tooBig = await callTool('list_blocks', {limit: 201}).catch(e => ({err: e}));
  assert.equal(tooBig.err?.code || tooBig.payload?.code, 'INVALID_PARAMS');
  const ok = await callTool('list_blocks', {limit: 1});
  assert.equal(ok.payload.returned, 1);
});

// Build a minimal valid .sb3 ZIP for error-path tests (optionally corrupt project.json or omit an asset).
async function makeTestSb3({badJson = false, missingAsset = false} = {}) {
  const zip = new JSZip();
  const md5ext = 'd41d8cd98f00b204e9800998ecf8427e.png';
  const project = {
    targets: [{
      isStage: true, name: 'Stage', variables: {}, lists: {}, broadcasts: {}, blocks: {},
      costumes: [{name: 'backdrop1', md5ext, dataFormat: 'png', rotationCenterX: 0, rotationCenterY: 0, rotationX: 0, rotationY: 0, scale: 1}],
      currentCostume: 0, sounds: [], volume: 100, layerOrder: 0, tempo: 60,
      videoTransparency: 50, videoState: 'on', textToSpeechLanguage: null
    }],
    monitors: [], extensions: [], meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
  };
  zip.file('project.json', badJson ? '{not json' : JSON.stringify(project));
  if (!missingAsset) zip.file(md5ext, Buffer.from('fake-png'));
  return zip.generateAsync({type: 'nodebuffer'});
}

async function expectToolError(fn, code) {
  let err;
  try { await fn(); } catch (e) { err = e; }
  assert.ok(err instanceof McpToolError, `expected McpToolError(${code}), got ${err && err.name}`);
  assert.equal(err.code, code);
  return err;
}

test('findSpecByOp covers aliased opcodes so get_block and list_blocks agree with the compiler', async () => {
  for (const [op, params] of [
    ['control_wait_until', ['CONDITION']],
    ['control_for_each', ['@VARIABLE', 'VALUE']],
    ['sound_setvolumeto', ['VOLUME']]
  ]) {
    const b = await callTool('get_block', {op, lang: 'zh-Hans'});
    assert.equal(b.payload.op, op);
    assert.deepEqual(b.payload.params.map(p => p.name), params);
    assert.ok(b.payload.syntaxExample.includes('('), `${op} example has call syntax`);
  }
  const each = await callTool('list_blocks', {query: 'control_for_each', lang: 'zh-Hans'});
  assert.equal(each.payload.blocks.length, 1);
  assert.deepEqual(each.payload.blocks[0].params.map(p => p.name), ['@VARIABLE', 'VALUE']);
  assert.equal(each.payload.blocks[0].substack, 'SUBSTACK');
  assert.equal(each.payload.blocks[0].syntaxExample, '循环计数(项目, 10):');
});

test('non-strict menus return localized DSL options and examples use valid values', async () => {
  const cases = [
    ['control_stop', '全部', 'all'],
    ['sensing_touchingobject', '鼠标指针', '_mouse_'],
    ['event_whengreaterthan', '计时器', 'TIMER'],
    ['motion_goto', '鼠标指针', '_mouse_'],
    ['control_create_clone_of', '自己', '_myself_']
  ];
  for (const [op, zhValue, rawValue] of cases) {
    const b = await callTool('get_block', {op, lang: 'zh-Hans'});
    const menu = b.payload.params.find(p => p.menu)?.menu;
    assert.ok(menu, `${op} has a menu param`);
    assert.equal(menu.strict, false);
    assert.ok(menu.options.some(o => o.dslValue === zhValue), `${op} lists ${zhValue}`);
    if (rawValue) assert.ok(menu.options.some(o => o.scratchValue === rawValue), `${op} maps to ${rawValue}`);
    assert.ok(menu.options.every(o => o.dslValue !== op.split('_')[0]));
  }
  const stop = await callTool('get_block', {op: 'control_stop', lang: 'zh-Hans'});
  assert.equal(stop.payload.syntaxExample, '停止("全部")');
  const enStop = await callTool('get_block', {op: 'control_stop', lang: 'en'});
  assert.equal(enStop.payload.syntaxExample, 'stop("all")');
  const compiled = await callTool('compile_pseudo', {source: 'stage:\n  当绿旗被点击:\n    停止("全部")', lang: 'zh-Hans'});
  assert.equal(compiled.payload.ok, true, compiled.payload.error);
});

test('strict menus are never truncated to 80 items and cover every legal dslValue', async () => {
  const {MENU_SHADOW} = await import('../src/core/catalog.js');
  for (const [op, kind] of [
    ['music_playDrumForBeats', 'drum'],
    ['music_setInstrument', 'instrument'],
    ['sensing_keypressed', 'key'],
    ['looks_seteffectto', 'effect'],
    ['operator_mathop', 'mathop']
  ]) {
    const b = await callTool('get_block', {op, lang: 'zh-Hans'});
    const menu = b.payload.params.find(p => p.menu)?.menu;
    assert.equal(menu.strict, true);
    const values = Object.keys(MENU_SHADOW[kind].values);
    assert.ok(menu.options.length >= Math.min(80, values.length), `${kind} is not truncated at 80 (${menu.options.length} options)`);
    assert.deepEqual(new Set(menu.options.map(o => o.dslValue)), new Set(values));
  }
  const mustHave = {
    music_playDrumForBeats: '(1) 小军鼓',
    music_setInstrument: '(1) 钢琴',
    looks_seteffectto: '顏色',
    sensing_keypressed: 'スペース',
    operator_mathop: '絕對值'
  };
  for (const [op, value] of Object.entries(mustHave)) {
    const b = await callTool('get_block', {op, lang: 'zh-Hans'});
    const menu = b.payload.params.find(p => p.menu).menu;
    assert.ok(menu.options.some(o => o.dslValue === value), `${op} includes ${value}`);
    assert.equal(menu.options.find(o => o.dslValue === value).scratchValue, MENU_SHADOW[b.payload.params.find(p => p.menu).menu.kind].values[value]);
  }
  for (const src of [
    'stage:\n  当绿旗被点击:\n    击鼓("(1) 小军鼓", 10)',
    'stage:\n  当绿旗被点击:\n    乐器设为("(1) 钢琴")',
    'stage:\n  当绿旗被点击:\n    特效设为("顏色", 10)',
    'stage:\n  当绿旗被点击:\n    如果 (按键按下("スペース")):\n      等待(0.1)'
  ]) {
    const c = await callTool('compile_pseudo', {source: src, lang: 'zh-Hans'});
    assert.equal(c.payload.ok, true, `${src} compiles: ${c.payload.error}`);
  }
});

test('syntaxExample uses the requested language and compiles for menus, booleans, hats and c-blocks', async () => {
  const enEffect = await callTool('get_block', {op: 'looks_seteffectto', lang: 'en'});
  assert.equal(enEffect.payload.syntaxExample, 'set effect("color", 10)');
  const enIf = await callTool('get_block', {op: 'control_if', lang: 'en'});
  assert.equal(enIf.payload.syntaxExample, 'if(mouse down):');
  const zhHantEffect = await callTool('get_block', {op: 'looks_seteffectto', lang: 'zh-Hant'});
  assert.equal(zhHantEffect.payload.syntaxExample, '特效設為("顏色", 10)');
  const jaKey = await callTool('get_block', {op: 'sensing_keypressed', lang: 'ja'});
  assert.equal(jaKey.payload.syntaxExample, 'キーが押された("スペース")');

  const hat = await callTool('get_block', {op: 'event_whengreaterthan', lang: 'zh-Hans'});
  assert.equal(hat.payload.syntaxExample, '当大于("计时器", 10):');
  for (const [op, lang, wrap] of [
    ['control_stop', 'zh-Hans', false],
    ['control_stop', 'en', false],
    ['control_if', 'en', true],
    ['control_wait_until', 'zh-Hans', false],
    ['looks_seteffectto', 'ja', false],
    ['music_playDrumForBeats', 'zh-Hans', false],
    ['music_setInstrument', 'en', false],
    ['control_for_each', 'zh-Hans', true]
  ]) {
    const b = await callTool('get_block', {op, lang});
    const ex = b.payload.syntaxExample;
    const src = wrap
      ? `stage:\n  var 项目 = "demo"\n  ${lang === 'en' ? 'when green flag clicked' : '当绿旗被点击'}:\n    ${ex}\n      wait(0.1)\n`
      : `stage:\n  ${ex}\n`;
    const c = await callTool('compile_pseudo', {source: src, lang});
    assert.equal(c.payload.ok, true, `${lang} ${op} example "${ex}" compiles: ${c.payload.error}`);
  }
});

test('all 9 hat blocks are classified as hat and their examples end with a colon', async () => {
  const hats = await callTool('list_blocks', {kind: 'hat', limit: 200, lang: 'zh-Hans'});
  assert.equal(hats.payload.total, 9);
  assert.equal(hats.payload.returned, 9);
  for (const b of hats.payload.blocks) {
    assert.equal(b.kind, 'hat');
    assert.ok(b.syntaxExample.endsWith(':'), `${b.op} example ends with colon`);
  }
  const hat = await callTool('get_block', {op: 'event_whenflagclicked', lang: 'zh-Hans'});
  assert.equal(hat.payload.kind, 'hat');
  const byName = await callTool('get_block', {name: '当绿旗被点击', lang: 'zh-Hans'});
  assert.equal(byName.payload.kind, 'hat');
});

test('compile_pseudo validates parameter types and checks the output extension before creating directories', async () => {
  const src = 'stage:\n  当绿旗被点击:\n    移动步(1)';
  await expectToolError(() => callTool('compile_pseudo', {source: src, skipValidate: 'false'}), 'INVALID_PARAMS');
  await expectToolError(() => callTool('compile_pseudo', {source: src, parseCheck: 'false'}), 'INVALID_PARAMS');
  await expectToolError(() => callTool('compile_pseudo', {source: src, baseDir: 123}), 'INVALID_PARAMS');
  await expectToolError(() => callTool('compile_pseudo', {source: src, outputPath: 123}), 'INVALID_PARAMS');
  const neverDir = path.join(TMP, 'never-created-by-bad-extension');
  await expectToolError(() => callTool('compile_pseudo', {source: src, outputPath: path.join(neverDir, 'x.txt')}), 'INVALID_FILE_TYPE');
  assert.equal(fs.existsSync(neverDir), false, 'extension error must not create parent directories');
});

test('inspect_sb3 reports invalid project.json as INVALID_SB3', async () => {
  const badZip = await makeTestSb3({badJson: true});
  const err = await expectToolError(() => callTool('inspect_sb3', {sb3Base64: badZip.toString('base64')}), 'INVALID_SB3');
  assert.match(err.message, /project\.json/);
});

test('decompile_sb3 and inspect_sb3 set isError=true whenever ok=false', async () => {
  const zip = await makeTestSb3({missingAsset: true});
  const b64 = zip.toString('base64');
  for (const tool of ['decompile_sb3', 'inspect_sb3']) {
    const r = await callTool(tool, {sb3Base64: b64, lang: 'zh-Hans'});
    assert.equal(r.payload.ok, false);
    assert.ok(r.payload.problems.length > 0);
    assert.equal(r.isError, true, `${tool} isError reflects problems`);
  }
  const good = await callTool('inspect_sb3', {sb3Base64: (await makeTestSb3()).toString('base64')});
  assert.equal(good.payload.ok, true);
  assert.equal(good.isError, false);
});

test('readSb3Input requires exactly one of sb3Path / sb3Base64 and validates Base64 strictly', async () => {
  const zip = await makeTestSb3();
  const b64 = zip.toString('base64');
  const file = path.join(TMP, 'input-choice.sb3');
  fs.writeFileSync(file, zip);
  await expectToolError(() => callTool('inspect_sb3', {sb3Path: file, sb3Base64: b64}), 'INVALID_PARAMS');
  await expectToolError(() => callTool('inspect_sb3', {}), 'INVALID_PARAMS');
  await expectToolError(() => callTool('inspect_sb3', {sb3Base64: '!!!' + b64}), 'INVALID_BASE64');
  const ok = await callTool('inspect_sb3', {sb3Base64: b64});
  assert.equal(ok.payload.ok, true);
  assert.equal(ok.isError, false);
});

test('assetDir must be a relative subdirectory so exported media is written where pseudo references it', async () => {
  const sb3File = path.join(TMP, 'asset-dir.sb3');
  await callTool('compile_pseudo', {source: fs.readFileSync(path.join(REPO, 'examples/hello-zh-Hans.pseudo'), 'utf8'), outputPath: sb3File, lang: 'zh-Hans'});
  const outPseudo = path.join(TMP, 'asset-dir-out', 'hello.pseudo');
  await expectToolError(() => callTool('decompile_sb3', {sb3Path: sb3File, outputPath: outPseudo, assetDir: '../outside'}), 'INVALID_PARAMS');
  await expectToolError(() => callTool('decompile_sb3', {sb3Path: sb3File, outputPath: outPseudo, assetDir: path.join(REPO, 'assets')}), 'INVALID_PARAMS');
  const dc = await callTool('decompile_sb3', {sb3Path: sb3File, outputPath: outPseudo, assetDir: 'media/nested', lang: 'zh-Hans'});
  assert.equal(dc.payload.ok, true);
  assert.ok(dc.payload.mediaWritten > 0);
  for (const f of dc.payload.mediaFiles) {
    assert.ok(f.startsWith('media/nested/'));
    assert.equal(fs.existsSync(path.join(path.dirname(outPseudo), f)), true, `${f} written`);
  }
  const re = await callTool('compile_pseudo', {source: dc.payload.pseudo, baseDir: path.dirname(outPseudo), lang: 'zh-Hans'});
  assert.equal(re.payload.ok, true, re.payload.error);
});

test('real stdio process: newline-delimited JSON-RPC round trip over child stdin/stdout, stdout never polluted', async () => {
  const child = spawn(process.execPath, [path.join(REPO, 'src/mcp.js')], {cwd: REPO, stdio: ['pipe', 'pipe', 'pipe']});
  const pending = new Map();
  let buffer = '';
  let stderrText = '';
  child.stderr.on('data', d => { stderrText += d.toString(); });
  child.stdout.on('data', d => {
    buffer += d.toString('utf8');
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      const msg = JSON.parse(line); // throws if non-JSON noise is printed on stdout
      if (msg.id !== undefined && pending.has(msg.id)) {
        pending.get(msg.id)(msg);
        pending.delete(msg.id);
      }
    }
  });
  const send = obj => child.stdin.write(JSON.stringify(obj) + '\n');
  const request = (id, method, params) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`stdio timeout for ${method}; stderr=${stderrText}`)), 20000);
    pending.set(id, m => { clearTimeout(timer); resolve(m); });
    send({jsonrpc: '2.0', id, method, params});
  });

  try {
    const init = await request(1, 'initialize', {protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: {name: 'mcp-test', version: '1'}});
    assert.equal(init.result.serverInfo.name, 'pseudo2sb3-mcp');
    send({jsonrpc: '2.0', method: 'notifications/initialized'});

    const tools = await request(2, 'tools/list', {});
    assert.equal(tools.result.tools.length, 6);

    const compiled = await request(3, 'tools/call', {
      name: 'compile_pseudo',
      arguments: {source: 'stage:\n  when green flag clicked:\n    say("mcp ok")', lang: 'en', parseCheck: true}
    });
    assert.equal(compiled.result.isError, false);
    assert.equal(compiled.result.structuredContent.ok, true);
    assert.equal(compiled.result.structuredContent.parseCheck.ok, true);

    const badCall = await request(4, 'tools/call', {name: 'unknown_tool', arguments: {}});
    assert.equal(badCall.result.isError, true);
    assert.equal(badCall.result.structuredContent.code, 'UNKNOWN_TOOL');
  } finally {
    child.stdin.end();
    await new Promise(resolve => { child.on('close', resolve); setTimeout(() => { child.kill(); resolve(); }, 3000); });
  }
});
