#!/usr/bin/env node
// Standalone smoke check for pseudo2sb3-mcp: launches `src/mcp.js` as a child process,
// talks real newline-delimited JSON-RPC over stdio, and verifies compile -> inspect -> decompile round trip
// plus catalog queries. Exits 0 and prints `MCP SELFTEST PASS` on success.
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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
  const timer = setTimeout(() => reject(new Error(`timeout waiting for ${method}; stderr=${stderrText}`)), 20000);
  pending.set(id, m => { clearTimeout(timer); resolve(m); });
  send({jsonrpc: '2.0', id, method, params});
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p2s-mcp-selftest-'));
const checks = [];
const assert = (cond, msg) => { if (!cond) throw new Error(msg); checks.push(msg); };

try {
  const init = await request(1, 'initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'mcp-selftest', version: '1'}});
  assert(init.result && init.result.capabilities && init.result.capabilities.tools, 'initialize returns tools capability');
  send({jsonrpc: '2.0', method: 'notifications/initialized'});

  const list = await request(2, 'tools/list', {});
  assert(list.result.tools.length === 6, `tools/list returns 6 tools (got ${list.result.tools.length})`);

  const syntax = await request(3, 'tools/call', {name: 'get_syntax', arguments: {}});
  assert(syntax.result.structuredContent.syntax.length > 50 && syntax.result.structuredContent.syntax.includes('sprite '), 'get_syntax returns English syntax reference by default');

  const getBlock = await request(4, 'tools/call', {name: 'get_block', arguments: {name: 'move steps'}});
  assert(getBlock.result.structuredContent.op === 'motion_movesteps', 'get_block resolves English alias "move steps" by default');

  const rejectZh = await request(5, 'tools/call', {name: 'get_block', arguments: {name: '移动步'}});
  assert(rejectZh.result.isError === true, 'get_block rejects non-English pseudocode alias');

  const search = await request(5, 'tools/call', {name: 'list_blocks', arguments: {query: 'broadcast'}});
  assert(search.result.structuredContent.total >= 2, 'list_blocks finds broadcast blocks');

  const sb3File = path.join(tmp, 'demo.sb3');
  const src = 'sprite cat:\n  when green flag clicked:\n    repeat (3):\n      move steps(10)';
  const comp = await request(6, 'tools/call', {name: 'compile_pseudo', arguments: {source: src, outputPath: sb3File, parseCheck: true}});
  assert(comp.result.structuredContent.ok && fs.existsSync(sb3File), 'compile_pseudo writes a real .sb3 file with default English settings');

  const insp = await request(7, 'tools/call', {name: 'inspect_sb3', arguments: {sb3Path: sb3File}});
  assert(insp.result.structuredContent.ok && insp.result.structuredContent.targetCount === 2, 'inspect_sb3 validates generated project');

  const pseudoFile = path.join(tmp, 'back.pseudo');
  const back = await request(8, 'tools/call', {name: 'decompile_sb3', arguments: {sb3Path: sb3File, outputPath: pseudoFile, lang: 'zh-Hans'}});
  assert(back.result.structuredContent.pseudo.includes('cat') && back.result.structuredContent.pseudo.includes('when green flag clicked') && fs.existsSync(pseudoFile),
    'decompile_sb3 returns English pseudocode even when lang=zh-Hans');

  const recomp = await request(9, 'tools/call', {name: 'compile_pseudo', arguments: {source: back.result.structuredContent.pseudo, baseDir: tmp}});
  assert(recomp.result.structuredContent.ok, 'decompiled pseudocode compiles cleanly again');

  console.log(`MCP SELFTEST PASS (${checks.length}/${checks.length} checks)`);
} catch (e) {
  console.error(`MCP SELFTEST FAIL: ${e.message}`);
  process.exitCode = 1;
} finally {
  child.stdin.end();
  await new Promise(resolve => { child.on('close', resolve); setTimeout(() => { child.kill(); resolve(); }, 3000); });
  fs.rmSync(tmp, {recursive: true, force: true});
}
