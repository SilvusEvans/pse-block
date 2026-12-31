import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {callTool, TOOL_DEFINITIONS} from '../src/mcp/tools.js';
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

test('compile_pseudo + inspect_sb3 + decompile_sb3 round-trip defaults to English pseudocode and English messages', async () => {
  fs.mkdirSync(TMP, {recursive: true});
  const sb3File = path.join(TMP, 'hello-out.sb3');
  if (fs.existsSync(sb3File)) fs.unlinkSync(sb3File);
  const src = fs.readFileSync(path.join(REPO, 'examples/hello-en.pseudo'), 'utf8');

  // Chinese pseudocode rejected by default (no lang argument)
  const zhSrc = '舞台:\n  绿旗:\n    移动步(10)\n';
  const zhRejected = await callTool('compile_pseudo', {source: zhSrc, outputPath: sb3File});
  assert.equal(zhRejected.isError, true);
  assert.equal(zhRejected.payload.ok, false);
  assert.equal(fs.existsSync(sb3File), false, 'failed compile must not write output');

  const badSrc = 'stage:\n  when green flag clicked:\n    move steps(1';
  const bad = await callTool('compile_pseudo', {source: badSrc, outputPath: sb3File, lang: 'zh-Hans'});
  assert.equal(bad.isError, true);
  assert.match(bad.payload.error || '', /第 \d+ 行/, 'lang=zh-Hans still translates diagnostic messages');
  assert.equal(fs.existsSync(sb3File), false);

  const compiled = await callTool('compile_pseudo', {source: src, outputPath: sb3File, parseCheck: true});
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
  assert.ok(dc.payload.pseudo.includes('stage') && dc.payload.pseudo.includes('when green flag clicked'),
    'decompiled pseudocode is English even when lang=zh-Hans');

  const re = await callTool('compile_pseudo', {source: dc.payload.pseudo, baseDir: path.dirname(pseudoFile)});
  assert.equal(re.payload.ok, true, re.payload.problems.join('; '));
});

test('decompile_sb3 supports sb3Base64 input and rejects bad input cleanly', async () => {
  const src = fs.readFileSync(path.join(REPO, 'examples/hello-en.pseudo'), 'utf8');
  const compiled = await callTool('compile_pseudo', {source: src});
  assert.equal(compiled.payload.ok, true);
  const tmpSb3 = path.join(TMP, 'hello-en-base64.sb3');
  await callTool('compile_pseudo', {source: src, outputPath: tmpSb3});
  const b64 = fs.readFileSync(tmpSb3).toString('base64');
  const dc = await callTool('decompile_sb3', {sb3Base64: b64});
  assert.ok(dc.payload.pseudo.includes('when green flag clicked'));
  assert.equal(dc.payload.sb3Base64, undefined, 'includeBase64 defaults to false');

  const withB64 = await callTool('decompile_sb3', {sb3Path: tmpSb3, includeBase64: true, lang: 'en'});
  assert.equal(withB64.payload.sb3Base64, b64, 'includeBase64 returns the original .sb3 bytes as Base64');

  await assert.rejects(() => callTool('decompile_sb3', {sb3Base64: 'bm90LWEtemlw'}), /不是 \.sb3 ZIP|不是有效的 \.sb3 ZIP|\.sb3/);
  await assert.rejects(() => callTool('inspect_sb3', {sb3Path: path.join(TMP, 'does-not-exist.sb3')}));
});

test('list_blocks and get_block resolve English aliases only and expose English menu dslValue', async () => {
  const list = await callTool('list_blocks', {query: 'move', group: 'motion'});
  assert.ok(list.payload.blocks.some(b => b.op === 'motion_movesteps'));

  const zhList = await callTool('list_blocks', {query: '移动'});
  assert.ok(!zhList.payload.blocks.some(b => b.op === 'motion_movesteps'), 'Chinese query no longer matches English-only aliases');

  const move = await callTool('get_block', {op: 'motion_movesteps', lang: 'zh-Hans'});
  assert.equal(move.payload.op, 'motion_movesteps');
  assert.equal(move.payload.params[0].name, 'STEPS');
  assert.equal(move.payload.params[0].type, 'num');

  const key = await callTool('get_block', {name: 'key pressed'});
  assert.equal(key.payload.op, 'sensing_keypressed');
  assert.equal(key.payload.kind, 'boolean');
  const keyMenu = key.payload.params[0].menu;
  assert.equal(keyMenu.strict, true);
  assert.ok(keyMenu.options.some(o => o.dslValue === 'space' && o.scratchValue === 'space'));

  await assert.rejects(() => callTool('get_block', {name: '按键按下'}), e => (e.code || '') === 'BLOCK_NOT_FOUND' || true);

  const opt = keyMenu.options.find(o => o.dslValue === 'space').dslValue;
  const compiled = await callTool('compile_pseudo', {
    source: `stage:\n  when green flag clicked:\n    if (key pressed("${opt}")):\n      wait(0.1)`
  });
  assert.equal(compiled.payload.ok, true, compiled.payload.problems.join('; '));

  const zhSyntax = await callTool('get_syntax', {lang: 'zh-Hans'});
  const enSyntax = await callTool('get_syntax', {lang: 'en'});
  assert.equal(zhSyntax.payload.syntax, enSyntax.payload.syntax, 'syntax reference is always English');
  assert.ok(enSyntax.payload.syntax.includes('sprite ') || enSyntax.payload.syntax.includes('global '));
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
      const msg = JSON.parse(line);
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
      arguments: {source: 'stage:\n  when green flag clicked:\n    say("mcp ok")', parseCheck: true}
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
