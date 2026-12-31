#!/usr/bin/env node
// Minimal pseudo2sb3 MCP client example (stdio JSON-RPC 2.0, zero npm dependencies).
//
// Run from the repository root:
//   node docs/mcp-client-example.mjs [optional-output.sb3]
//
// What it demonstrates:
//   1. Spawning `node src/mcp.js` with pipes and performing initialize -> notifications/initialized.
//   2. Calling tools/list to discover tool names and input schemas.
//   3. Calling list_blocks and get_block to look up an English block alias.
//   4. Calling compile_pseudo with English Python-style pseudocode (base64 .sb3 returned).
//   5. Calling decompile_sb3 on that .sb3 (inline base64) to round-trip back to English pseudocode.
//   6. Checking isError semantics on a deliberate Chinese-pseudocode call (English-only contract).
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outPath = path.resolve(process.argv[2] || path.join(ROOT, 'out', 'mcp-client-example.sb3'));
fs.mkdirSync(path.dirname(outPath), {recursive: true});

const child = spawn(process.execPath, [path.join(ROOT, 'src', 'mcp.js')], {
  cwd: ROOT,
  stdio: ['pipe', 'pipe', 'pipe'],
  env: {...process.env, ELECTRON_RUN_AS_NODE: ''}
});
child.stderr.on('data', chunk => process.stderr.write(`[mcp stderr] ${chunk}`));

const pending = new Map();
let nextId = 1;
createInterface({input: child.stdout}).on('line', line => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.id !== undefined && pending.has(msg.id)) {
    const {resolve, reject} = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) reject(new Error(`RPC error ${msg.error.code}: ${msg.error.message}`));
    else resolve(msg.result);
  }
});

function request(method, params = {}) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, {resolve, reject});
    child.stdin.write(JSON.stringify({jsonrpc: '2.0', id, method, params}) + '\n');
  });
}
function notify(method, params = {}) {
  child.stdin.write(JSON.stringify({jsonrpc: '2.0', method, params}) + '\n');
}
async function call(name, args) {
  const res = await request('tools/call', {name, arguments: args});
  const text = (res.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n');
  let payload;
  try { payload = JSON.parse(text); } catch { payload = res.structuredContent || {text}; }
  return {isError: Boolean(res.isError), payload};
}

const source = [
  'global score = 0',
  '',
  'sprite ball:',
  '  when green flag clicked:',
  '    score = 0',
  '    repeat (3):',
  '      move steps(10)',
  '      score += 1',
  '    say("score: " + score) // note: string concat via join below',
  ''
].join('\n').replace('say("score: " + score)', 'say(join("score: ", score))');

try {
  const init = await request('initialize', {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: {name: 'pseudo2sb3-minimal-client', version: '1.0.0'}
  });
  console.log(`Connected to ${init.serverInfo.name} ${init.serverInfo.version}`);
  notify('notifications/initialized');

  const list = await request('tools/list');
  console.log(`Tools (${list.tools.length}): ${list.tools.map(t => t.name).join(', ')}`);

  const blocks = await call('list_blocks', {query: 'move', limit: 5});
  console.log('list_blocks(query="move") isError:', blocks.isError);

  const detail = await call('get_block', {name: 'move steps'});
  if (detail.isError) throw new Error('get_block("move steps") unexpectedly failed');
  console.log('get_block("move steps") ok');

  const compiled = await call('compile_pseudo', {source, lang: 'en', outputPath: outPath});
  if (compiled.isError || !fs.existsSync(outPath)) {
    throw new Error(`compile_pseudo failed: ${compiled.payload.error || JSON.stringify(compiled.payload)}`);
  }
  console.log(`Compiled .sb3 written to ${outPath}`);

  const b64 = fs.readFileSync(outPath).toString('base64');
  const decompiled = await call('decompile_sb3', {sb3Base64: b64, lang: 'zh-Hans', includeBase64: false});
  const pseudo = decompiled.payload.pseudo || decompiled.payload.source || '';
  if (!/sprite ball:/.test(pseudo) || /角色|绿旗/.test(pseudo)) {
    throw new Error(`decompile_sb3 did not return English-only pseudocode:\n${pseudo.slice(0, 200)}`);
  }
  console.log('decompile_sb3 round-trip OK (English pseudocode even with lang=zh-Hans)');

  const rejected = await call('compile_pseudo', {source: '舞台:\n  绿旗:\n    移动(10)\n'});
  if (!rejected.isError) throw new Error('Chinese pseudocode must return isError=true under English-only contract');
  console.log('English-only check OK: Chinese pseudocode rejected with isError=true');
} finally {
  child.stdin.end();
  child.kill();
}
