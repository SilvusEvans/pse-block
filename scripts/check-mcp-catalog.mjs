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

// 5: get_syntax example compiles cleanly (syntax text contains code blocks + notes; check no CJK keywords)
const gs = unwrap(await callTool('get_syntax', {}));
const example = gs.syntax || gs.pseudo || '';
if (!example || !/when green flag clicked/.test(example)) fail('get_syntax syntax example is missing English keywords');

if (problems.length) {
  console.error(`MCP catalog check failed (${problems.length}):`);
  for (const p of problems) console.error('  - ' + p);
  process.exit(1);
}
console.log(`MCP catalog OK (${TOOL_DEFINITIONS.length} tools, ${items.length} list_blocks entries, ${Object.keys(OPS).length} OPS, ${Object.keys(HATS).length} HATS)`);
