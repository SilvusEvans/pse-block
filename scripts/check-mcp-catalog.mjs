#!/usr/bin/env node
// Hardened catalog checks for MCP consumers (companion to scripts/check-catalog.mjs).
// Run: node scripts/check-mcp-catalog.mjs   (or npm run check-mcp-catalog once wired in package.json)
// Does NOT modify catalog.js/tools.js; it only asserts invariants those modules must uphold:
//   1. Every tool definition has a valid name, non-empty description and an object inputSchema.
//   2. Tool descriptions/schemas never advertise non-English pseudocode as an input contract.
//   3. Every spec in MCP-visible tool lookups is internally consistent: `op` matches the block
//      opcode callers pass to `get_block`, and every hat has `hat: true` (kind=hat).
//   4. `list_blocks` / `get_block` / `compile_pseudo` / `get_syntax` agree on English aliases
//      and menu options (no CJK menu labels leaking into English menus, all dslValue non-empty).
//   5. get_syntax's inline example compiles cleanly with zero problems.
//   6. Every syntaxExample returned by list_blocks (all 156 entries) and get_block compiles
//      cleanly through compile_pseudo, so MCP examples never mislead callers.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {TOOL_DEFINITIONS, callTool} from '../src/mcp/tools.js';
import {OPS, HATS, MENU_SHADOW} from '../src/core/catalog.js';
import {menuLabelsFor} from '../src/core/aliases-i18n.js';

const problems = [];
const fail = msg => problems.push(msg);
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

// 1 + 2: tool schema sanity and English-pseudocode contract
const seenToolNames = new Set();
for (const t of TOOL_DEFINITIONS) {
  if (!t || typeof t.name !== 'string' || !/^[a-z0-9_]+$/.test(t.name)) fail(`invalid tool name: ${JSON.stringify(t && t.name)}`);
  if (seenToolNames.has(t.name)) fail(`duplicate tool name: ${t.name}`);
  seenToolNames.add(t.name);
  if (typeof t.description !== 'string' || t.description.length < 10) fail(`${t.name}: missing or tiny description`);
  if (!t.inputSchema || t.inputSchema.type !== 'object') fail(`${t.name}: inputSchema must be type=object`);
}
const compileTool = TOOL_DEFINITIONS.find(t => t.name === 'compile_pseudo');
if (!compileTool) fail('compile_pseudo tool missing');
else if (!/English/.test(compileTool.description)) fail('compile_pseudo description must state English pseudocode contract');

// 3: op mapping and hat flags
for (const [key, spec] of Object.entries(HATS)) {
  if (spec.hat !== true) fail(`HATS[${key}] is missing hat:true (Patch's kind=hat coverage)`);
}
for (const [key, spec] of Object.entries(OPS)) {
  const op = spec.op || key;
  if (typeof op !== 'string' || !/^[a-z0-9_]+$/i.test(op)) fail(`OPS[${key}] has invalid opcode ${op}`);
}

// 4: menu option integrity (no CJK labels in en menu values, valid values)
for (const [kind, menu] of Object.entries(MENU_SHADOW)) {
  for (const label of menuLabelsFor(menu, 'en')) {
    if (CJK.test(label)) fail(`menu ${kind} exposes non-English label "${label}" to English callers`);
  }
  for (const [label, value] of Object.entries(menu.values || {})) {
    if (!CJK.test(label) && (value === undefined || value === null || String(value) === '')) {
      fail(`menu ${kind} option "${label}" maps to empty Scratch value`);
    }
  }
}

const unwrap = r => (r && r.payload ? r.payload : r);

// list_blocks: every entry's opcode must resolve via get_block (Patch fixed findSpecByOp to match spec.op)
const lb = unwrap(await callTool('list_blocks', {limit: 200}));
const items = lb.blocks || [];
if (!Array.isArray(items) || items.length < 50) fail(`list_blocks returned too few entries (${items.length})`);
for (const b of items) {
  const gb = unwrap(await callTool('get_block', {op: b.op}));
  if (gb.ok === false || gb.op !== b.op) fail(`get_block({op:'${b.op}'}) mismatch: ${JSON.stringify(gb).slice(0, 120)}`);
}

// get_block by alias: English alias works, non-English alias is rejected
const gbAlias = unwrap(await callTool('get_block', {name: 'move steps'}));
if (gbAlias.ok !== true) fail(`get_block({name:'move steps'}) failed: ${JSON.stringify(gbAlias).slice(0, 120)}`);
let zhRejected = false;
try { await callTool('get_block', {name: '移动步'}); } catch { zhRejected = true; }
if (!zhRejected) fail('get_block({name:"移动步"}) must reject Chinese aliases in English-only mode');

// 5: get_syntax's inline syntax reference compiles cleanly once its placeholder asset paths exist.
const gs = unwrap(await callTool('get_syntax', {}));
const syntax = gs.syntax || '';
if (!syntax || !/when green flag clicked/.test(syntax)) fail('get_syntax syntax example is missing English keywords');
const assetPaths = [...syntax.matchAll(/(?:costume|sound|backdrop)\s+"([^"]+)"/g)].map(m => m[1]);
const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'pseudo2sb3-check-syntax-'));
try {
  for (const rel of assetPaths) {
    const file = path.join(tmpBase, rel);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    if (rel.endsWith('.svg')) fs.writeFileSync(file, '<svg xmlns="http://www.w3.org/2000/svg"/>');
    else if (rel.endsWith('.png')) fs.writeFileSync(file, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64'));
    else if (rel.endsWith('.wav')) {
      // Minimal 1-sample 8-bit PCM WAV header so the media detector accepts it.
      const wav = Buffer.alloc(45);
      wav.write('RIFF', 0); wav.writeUInt32LE(37, 4); wav.write('WAVE', 8);
      wav.write('fmt ', 12); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20);
      wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28);
      wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write('data', 36);
      wav.writeUInt32LE(1, 40); wav[44] = 0;
      fs.writeFileSync(file, wav);
    } else fs.writeFileSync(file, 'placeholder');
  }
  const syntaxCheck = await callTool('compile_pseudo', {source: syntax, lang: 'en', baseDir: tmpBase});
  if (syntaxCheck.isError || syntaxCheck.payload?.ok !== true) {
    fail(`get_syntax example fails to compile: ${syntaxCheck.payload?.error || 'unknown error'}`);
  }
} finally {
  fs.rmSync(tmpBase, {recursive: true, force: true});
}

// 6: every syntaxExample from list_blocks / get_block must compile in a realistic scaffold.
// Reporters/booleans are embedded in a statement; hats/C-blocks get an indented body;
// declared `item` (var), `left`/`right` (bool vars) and `trail` (list) cover name-valued slots.
const DECLS = 'stage:\n  var item = 0\n  var left = true\n  var right = true\n  list trail\n';
const SCRIPT = DECLS + '  when green flag clicked:\n    ';

function wrapExample(example, meta) {
  if (meta.kind === 'hat' || meta.substack) return DECLS + example + '\n    pass\n';
  if (meta.kind === 'boolean') return SCRIPT + `if (${example}):\n      pass\n`;
  if (meta.kind === 'reporter') return SCRIPT + `say(${example})\n`;
  return SCRIPT + example + '\n';
}

async function checkExample(label, example, meta) {
  const result = await callTool('compile_pseudo', {source: wrapExample(example, meta), lang: 'en'});
  if (result.isError || result.payload?.ok !== true) {
    fail(`${label} syntaxExample "${example}" fails to compile: ${result.payload?.error || 'unknown error'}`);
  }
}

const metas = new Map();
for (const b of items) {
  metas.set(b.op, unwrap(await callTool('get_block', {op: b.op, lang: 'en'})));
  await checkExample(`list_blocks(${b.op})`, b.syntaxExample, metas.get(b.op));
}
// get_block also resolves via English aliases; check its example alongside the opcode lookups.
for (const op of ['operator_and', 'operator_or', 'motion_ifonedgebounce', 'pen_setPenColorToColor', 'data_addtolist']) {
  const gb = unwrap(await callTool('get_block', {op, lang: 'en'}));
  await checkExample(`get_block(${op})`, gb.syntaxExample, gb);
}

if (problems.length) {
  console.error(`MCP catalog check failed (${problems.length}):`);
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}
console.log(`MCP catalog OK (${TOOL_DEFINITIONS.length} tools, ${items.length} list_blocks entries, ${Object.keys(OPS).length} OPS, ${Object.keys(HATS).length} HATS, all syntaxExamples compile)`);
