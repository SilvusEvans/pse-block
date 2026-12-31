// .sb3 → .pseudo decompiler: the inverse of compiler.js.
// Every alias, menu label and monitor label is read from the same tables the compiler writes
// from (OPS / HATS / MENU_SHADOW / INFIX_OPS / MONITOR_MODE), so nothing is hand-copied here and
// the two directions can never drift apart.
import JSZip from 'jszip';
import {OPS, HATS, GEN, GENEXT, EXT, MENU_SHADOW, INFIX_OPS, MONITOR_MODE, ALIAS_INDEX, ALIAS_LANGS} from './catalog.js';
import {bareName} from './compiler.js';

const LANG_KEY = {'zh-Hans': 'zh', 'zh-Hant': 'zhHant', en: 'en', ja: 'ja'};

// op -> {key, spec, hat}  (spec.op wins over the table key; hidden entries only fill a gap)
const BY_OP = new Map();
for (const [key, spec] of Object.entries(OPS)) {
  const op = spec.op || key;
  const cur = BY_OP.get(op);
  if (!cur || (cur.spec.hidden && !spec.hidden)) BY_OP.set(op, {key, spec, op});
}
for (const [key, spec] of Object.entries(HATS)) BY_OP.set(key, {key, spec, op: key, hat: true});
// control_start_as_clone is registered in OPS as a hat; keep hat lookup uniform.
for (const e of BY_OP.values()) if (e.spec.hat) e.hat = true;

// The two data-block statements the DSL writes as assignment / change verbs.
const SETVAR = 'data_setvariableto';
const CHANGEVAR = 'data_changevariableby';
const PRIMITIVE = {num: 4, posNum: 5, wholeNum: 6, int: 7, angle: 8, color: 9, text: 10, bcast: 11, varv: 12, listv: 13};

// operator_not(operand) can be the negated form of an infix comparison (see INFIX_OPS: '!=', '<=', '>=').
const NEGATED = new Map();
for (const [sym, info] of Object.entries(INFIX_OPS)) {
  if (info.negate === 'operator_not') NEGATED.set(info.op, {sym, prec: info.prec});
}

// Expression precedence mirrors the parser's hand-written ladder in compiler.js
// (parseOr → parseAnd → parseCompare → parseAdd → parseMul → parseUnary), not the `prec`
// numbers in INFIX_OPS, which are only used by the tokenizer.
function precOf(sym) {
  if (sym === 'or') return 1;
  if (sym === 'and') return 2;
  if (['<', '>', '==', '!=', '<=', '>='].includes(sym)) return 3;
  if (['+', '-'].includes(sym)) return 4;
  if (['*', '/', '%'].includes(sym)) return 5;
  return 6;
}

function normWord(s) {
  return String(s).toLowerCase().replace(/[\s_]/g, '');
}

// Names the DSL cannot use for a variable / list / custom block: they are a single word and
// must not collide with a block alias or a structural keyword (trap #5 in references/dsl.md).
const RESERVED = (() => {
  const set = new Set();
  for (const list of Object.values(ALIAS_INDEX)) for (const e of list) set.add(normWord(e.alias));
  for (const w of ['var', 'private', 'global', 'list', 'def', 'else', 'elif', 'if', 'while', 'for', 'in', 'pass', 'break',
    'warp', 'costume', 'backdrop', 'sound', 'sprite', 'stage', 'and', 'or', 'not', 'True', 'False', 'true', 'false',
    'initial position', 'initial size', 'initial direction',
    'initial rotation style', 'initial costume', 'initial volume', 'draggable', 'by']) set.add(normWord(w));
  return set;
})();

function aliasFor(spec) {
  return (spec.en && spec.en[0]) || spec.op || 'unknown_block';
}

function menuKindOf(type) {
  return String(type).startsWith('menu:') ? String(type).slice(5) : null;
}

// value → display label, preferring the labels registered for the requested language.
function menuLabel(kind, value, langKey) {
  const menu = MENU_SHADOW[kind];
  if (!menu) return String(value);
  const hit = labels => {
    for (const l of labels) {
      const v = menu.values && menu.values[l];
      if (v !== undefined && String(v) === String(value)) return l;
    }
    return null;
  };
  const i18n = menu.i18n && menu.i18n.en;
  const ordered = [];
  if (i18n) ordered.push(Object.keys(i18n));
  if (menu.labels) ordered.push(menu.labels);
  if (menu.values) ordered.push(Object.keys(menu.values).filter(k => /^[\x20-\x7E]+$/.test(k)));
  for (const list of ordered) {
    const l = hit(list);
    if (l) return l;
  }
  return String(value);
}

// MONITOR_MODE is authored in ALIAS_LANGS order (zh, zhHant, en, ja) — see catalog.js.
function monitorModeLabel(mode, langKey) {
  const keys = Object.keys(MONITOR_MODE).filter(k => MONITOR_MODE[k] === mode);
  return keys.find(k => k === mode) || keys.find(k => /^[a-z]+$/.test(k)) || keys[0] || mode;
}

const q = s => {
  let out = '"';
  for (const ch of String(s)) {
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else out += ch;
  }
  return out + '"';
};

const numLit = v => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? String(n) : q(String(v));
};

// ---------------------------------------------------------------- name tables

function asciiIdent(raw, fallbackPrefix, takenSet, isReservedFn) {
  const orig = String(raw);
  if (takenSet._orig && takenSet._orig.has(orig)) return takenSet._orig.get(orig);
  if (!takenSet._orig) takenSet._orig = new Map();
  // strip non-ascii words but keep ascii words/numbers: e.g. "检查i" -> "i"
  const stripped = orig.replace(/[^A-Za-z0-9_\s-]+/g, ' ').replace(/\s+/g, '_').replace(/^_+|_+$/g, '');
  const hasNonAscii = /[^\x00-\x7F]/.test(orig);
  let s = (!hasNonAscii && stripped) ? stripped : (hasNonAscii && stripped && !/^\d/.test(stripped) ? stripped + '_x' : '');
  if (!s || /^\d/.test(s)) s = fallbackPrefix + '_' + (takenSet._seq = (takenSet._seq || 0) + 1) + (s ? '_' + s.replace(/^_+|_+$/g, '') : '');
  if (isReservedFn(s)) s += '_v';
  let base = s, i = 2;
  const key = x => x.toLowerCase();
  while (takenSet.has(key(s))) s = base + '_' + (i++);
  takenSet.add(key(s));
  takenSet._orig.set(orig, s);
  return s;
}

function nameTables(project, langKey) {
  const vars = new Map(); // id -> name (already decompiler-safe)
  const lists = new Map();
  const bcasts = new Map();
  const renames = new Map(); // original -> final, only where the name actually had to change
  const seen = new Map(); // memo for every name, changed or not (a repeat must reuse the same one)
  const taken = new Set();
  const safe = name => {
    const orig = String(name);
    if (seen.has(orig)) return seen.get(orig);
    const s = asciiIdent(orig, 'v', taken, x => RESERVED.has(normWord(x)));
    if (s !== orig) renames.set(orig, s);
    return s;
  };
  for (const t of project.targets || []) {
    for (const [id, v] of Object.entries(t.variables || {})) vars.set(id, safe(v[0]));
    for (const [id, v] of Object.entries(t.lists || {})) lists.set(id, safe(v[0]));
    for (const [id, nm] of Object.entries(t.broadcasts || {})) bcasts.set(id, String(nm));
  }
  // The rename pass above only protects against alias/keyword collisions, not against two
  // sprites having a same-named private variable — that is legal in .sb3 but not in one file.
  return {vars, lists, bcasts, renames, rawName: id => vars.get(id) || lists.get(id)};
}

// ---------------------------------------------------------------- scope

class Scope {
  constructor(project, opts) {
    this.project = project;
    this.langKey = 'en';
    this.lang = 'en';
    const n = nameTables(project, this.langKey);
    this.vars = n.vars;
    this.lists = n.lists;
    this.bcasts = n.bcasts;
    this.renames = n.renames;
    this.problems = [];
    this.notes = [];
    // monitors keyed by variable id, consumed while emitting the 显示/隐藏 blocks
    this.monitors = new Map();
    for (const m of project.monitors || []) {
      if (m.opcode === 'data_variable') this.monitors.set(m.id, m);
    }
    this.usedMonitors = new Set();
    this.monitored = new Set();
    // stage-owned ids: those are the file's 全局, a sprite's own are 私有
    this.globals = new Set();
    const stage = (project.targets || []).find(t => t.isStage);
    if (stage) {
      for (const id of Object.keys(stage.variables || {})) this.globals.add(id);
      for (const id of Object.keys(stage.lists || {})) this.globals.add(id);
    }
    // proc id -> {name, params:[{id,name,type}], warp, defId}
    this.procs = new Map();
    this.args = null;
    this.block = {};
    this.procNames = new Map();
    this.spriteNames = new Map();
    this.media = new Map(); // md5ext -> extracted file path
    this.mediaByPath = new Map(); // path -> md5ext (collision guard)
    this.safeProcName = name => {
      const raw = String(name);
      if (this.procNames.has(raw)) return this.procNames.get(raw);
  let s = raw.replace(/\s+/g, '_').replace(/[^A-Za-z0-9_]/g, '') || 'custom_block';
      if (RESERVED.has(normWord(s))) s += '_block';
      let final = s, i = 2;
      while ([...this.procNames.values()].includes(final)) final = `${s}${i++}`;
      this.procNames.set(raw, final);
      return final;
    };
    this.safeSpriteName = name => {
      const raw = String(name);
      if (this.spriteNames.has(raw)) return this.spriteNames.get(raw);
      // Scratch's own default is 「Sprite 1」 — a name with a space in it. The DSL can say that out
      // loud (the 角色 head takes a quoted name, and bare names may hold spaces), so a name is only
      // rewritten when it genuinely cannot be written: it holds a quote character or a newline
      // (the string lexer has no escapes), or it is blank.
      let s2 = raw.replace(/[^A-Za-z0-9_ ]/g, ' ').replace(/\s+/g, ' ').trim(); if (!s2 || /^\d/.test(s2)) s2 = 'Sprite' + (this._spriteSeq = (this._spriteSeq || 0) + 1);
      let final = s2, i = 2;
      while ([...this.spriteNames.values()].includes(final)) final = `${s2}${i++}`;
      this.spriteNames.set(raw, final);
      return final;
    };
    // assets keep their Scratch name as the file name, so that 造型 "assets/<名>.svg" gives the
    // menu the same label the original project had.
    this.assetPath = (opts, name, md5ext, format) => {
      if (this.media.has(md5ext)) return this.media.get(md5ext);
      const dir = String(opts.assetDir || 'assets').replace(/[\\/]+$/, '');
      const ext = String(format || String(md5ext).split('.').pop() || 'png').toLowerCase();
      const base = String(name).replace(/[\\/:*?"<>|\s]/g, '_') || String(md5ext).slice(0, 8);
      let path = `${dir}/${base}.${ext}`, i = 2;
      while (this.mediaByPath.has(path) && this.mediaByPath.get(path) !== md5ext) path = `${dir}/${base}_${i++}.${ext}`;
      this.media.set(md5ext, path);
      this.mediaByPath.set(path, md5ext);
      return path;
    };
  }

  note(msg) {
    if (!this.notes.includes(msg)) this.notes.push(msg);
  }
  problem(msg) {
    if (!this.problems.includes(msg)) this.problems.push(msg);
  }
}

// ---------------------------------------------------------------- expressions

// Slot shapes (scratch-vm sb3.js: INPUT_SAME_BLOCK_SHADOW / INPUT_BLOCK_NO_SHADOW /
// INPUT_DIFF_BLOCK_SHADOW) are [tag, block, shadow?]:
//   1 → the slot's block *is* its shadow: a literal ([1,[4,"10"]]) or an unobscured menu/shadow block
//   2 → a plugged block with no shadow: substacks, booleans, and value slots the block has no shadow for
//   3 → an *obscured* shadow: a real block plugged into a slot that also carries a shadow, e.g.
//       stretch_setStretchX's X = [3,"<operator_multiply id>",[4,"100"]] — 100 is only the shadow's
//       default and must never win over the plugged block, or the expression (and its blocks) is lost.
function exprFromSlot(sc, slot, minPrec) {
  if (!Array.isArray(slot)) return '';
  return exprFromValue(sc, slot[1] === undefined || slot[1] === null ? slot[2] : slot[1], minPrec);
}

function exprFromValue(sc, val, minPrec) {
  if (typeof val === 'string') return exprFromBlock(sc, val, minPrec);
  if (Array.isArray(val)) return primitiveLiteral(sc, val);
  if (val === null || val === undefined) return '';
  return q(String(val));
}

function primitiveLiteral(sc, prim) {
  const kind = prim[0];
  if (kind === PRIMITIVE.varv) {
    const id = prim[2];
    if (sc.vars.has(id)) return sc.vars.get(id);
    if (sc.lists.has(id)) return sc.lists.get(id);
    sc.problem(`变量 id ${id} 未在任何角色中注册（写出的是 ${JSON.stringify(prim[1])}）`);
    return q(String(prim[1] === undefined ? '' : prim[1]));
  }
  if (kind === PRIMITIVE.listv) {
    const id = prim[2];
    if (sc.lists.has(id)) return sc.lists.get(id);
    if (sc.vars.has(id)) return sc.vars.get(id);
    sc.problem(`列表 id ${id} 未在任何角色中注册（写出的是 ${JSON.stringify(prim[1])}）`);
    return q(String(prim[1] === undefined ? '' : prim[1]));
  }
  if (kind === PRIMITIVE.bcast) return q(String(sc.bcasts.get(prim[2]) ?? prim[1]));
  if (kind === PRIMITIVE.color) return q(String(prim[1]));
  if (kind === PRIMITIVE.text) return q(prim[1] === undefined ? '' : prim[1]);
  if ([PRIMITIVE.num, PRIMITIVE.posNum, PRIMITIVE.wholeNum, PRIMITIVE.int, PRIMITIVE.angle].includes(kind)) {
    return numLit(prim[1]);
  }
  sc.problem(`未知的原始值类型 ${kind}`);
  return q(String(prim[1]));
}

function exprFromBlock(sc, id, minPrec) {
  const blk = sc.block[id];
  if (!blk) {
    sc.problem(`槽位引用了不存在的块 ${id}`);
    return '';
  }
  const menu = menuShadowOf(sc, blk);
  if (menu) return q(menuLabel(menu.kind, menu.value, sc.langKey));
  if (blk.opcode === 'data_variable') return fieldVarName(sc, blk, 'VARIABLE');
  if (blk.opcode === 'argument_reporter_boolean' || blk.opcode === 'argument_reporter_string_number') {
    const f = blk.fields && blk.fields.VALUE;
    const name = Array.isArray(f) ? f[0] : f;
    const renamed = Array.isArray(f) && sc.args ? sc.args.get(f[1]) : null;
    return String(renamed || name);
  }
  if (blk.opcode === 'procedures_callreturn' || blk.opcode === 'procedures_call') {
    if (blk.opcode === 'procedures_callreturn') {
      sc.problem(`带返回值的自定义块在伪代码里只能当语句调用，返回值会丢失`);
    }
    return procCallOf(sc, blk).text;
  }
  if (blk.opcode === 'operator_not') {
    const _op = blk.inputs && blk.inputs.OPERAND;
    const _inner = _op && typeof _op[1] === 'string' ? sc.block[_op[1]] : null;
    const _lit = _inner && boolLitOf(_inner);
    if (_lit !== null) return _lit === 'True' ? 'False' : 'True';
    const operand = blk.inputs && blk.inputs.OPERAND;
    const inner = operand && typeof operand[1] === 'string' ? sc.block[operand[1]] : null;
    const neg = inner && NEGATED.get(inner.opcode);
    if (neg) {
      const names = inputNames(inner.opcode);
      const p = precOf(neg.sym);
      const text = `${exprFromSlot(sc, inner.inputs[names[0]], p)} ${neg.sym} ${exprFromSlot(sc, inner.inputs[names[1]], p + 1)}`;
      return wrap(text, p, minPrec);
    }
    return `not ${exprFromSlot(sc, operand, 2) || 'False'}`;
  }
  if (boolLitOf(blk) !== null) return boolLitOf(blk);
  const inf = infixOf(blk.opcode);
  if (inf) {
    const names = inputNames(blk.opcode);
    const p = precOf(inf.sym);
    const left = exprFromSlot(sc, blk.inputs && blk.inputs[names[0]], p);
    // Left-associative in the DSL, so an equal-precision child on the *right* needs parentheses:
    // without them 0 - (甲 - 1) would come back as (0 - 甲) - 1.
    const right = exprFromSlot(sc, blk.inputs && blk.inputs[names[1]], p + 1);
    const text = `${left} ${inf.sym} ${right}`;
    return wrap(text, p, minPrec);
  }
  const e = BY_OP.get(blk.opcode);
  if (!e || e.hat) {
    sc.problem(`报值位置出现无法还原的积木 ${blk.opcode}`);
    return q(`?${blk.opcode}`);
  }
  return `${aliasFor(e.spec, sc.langKey)}(${argList(sc, blk, e.spec)})`;
}

function boolLitOf(blk) {
  if (!blk || blk.opcode !== 'operator_equals') return null;
  const names = inputNames(blk.opcode);
  const a = literalNum(blk.inputs && blk.inputs[names[0]]);
  const b = literalNum(blk.inputs && blk.inputs[names[1]]);
  if (a === 1 && b === 1) return 'True';
  if (a === 1 && b === 0) return 'False';
  return null;
}

function literalNum(slot) {
  if (!Array.isArray(slot) || !Array.isArray(slot[1])) return null;
  const n = Number(slot[1][1]);
  return Number.isFinite(n) ? n : null;
}

function inputNames(opcode) {
  const cat = GEN[opcode] || EXT[opcode] || {inputs: [{name: 'OPERAND1'}, {name: 'OPERAND2'}]};
  return (cat.inputs || []).filter(i => !i.stmt && i.name).map(i => i.name);
}

function wrap(text, prec, minPrec) {
  return prec < minPrec ? `(${text})` : text;
}

const INFIX_BY_OP = new Map();
for (const [sym, info] of Object.entries(INFIX_OPS)) {
  if (!info.negate && (!INFIX_BY_OP.has(info.op) || (sym === '==' && INFIX_BY_OP.get(info.op) === '='))) INFIX_BY_OP.set(info.op, sym);
}
INFIX_BY_OP.set('operator_and', 'and');
INFIX_BY_OP.set('operator_or', 'or');

function infixOf(opcode) {
  if (!INFIX_BY_OP.has(opcode)) return null;
  const sym = INFIX_BY_OP.get(opcode);
  return {sym, boolop: sym === 'and' || sym === 'or'};
}

// menu dropdown shadow blocks: opcode is MENU_SHADOW[kind].block and the value sits in its field.
const MENU_BY_BLOCK = new Map();
for (const [kind, menu] of Object.entries(MENU_SHADOW)) {
  if (menu.block && !MENU_BY_BLOCK.has(menu.block)) MENU_BY_BLOCK.set(menu.block, {kind, field: menu.field});
}
function menuShadowOf(sc, blk) {
  if (!blk.shadow) return null;
  const m = MENU_BY_BLOCK.get(blk.opcode);
  if (!m) return null;
  const field = blk.fields && blk.fields[m.field];
  const value = Array.isArray(field) ? field[0] : field;
  if (value === undefined) return null;
  return {kind: m.kind, value};
}

function fieldVarName(sc, blk, fname) {
  const f = blk.fields && blk.fields[fname];
  const id = Array.isArray(f) ? f[1] : null;
  const name = Array.isArray(f) ? f[0] : f;
  if (id && sc.vars.has(id)) return sc.vars.get(id);
  if (id && sc.lists.has(id)) return sc.lists.get(id);
  if (id && sc.bcasts.has(id)) return q(sc.bcasts.get(id));
  return typeof name === 'string' ? q(name) : q(String(name));
}

// positional argument list, in spec.params order
function argList(sc, blk, spec) {
  const out = [];
  for (const p of spec.params || []) {
    if (p[0].startsWith('@')) {
      out.push(fieldArg(sc, blk, p[0].slice(1), p));
      continue;
    }
    const slot = blk.inputs && blk.inputs[p[0]];
    const text = slot === undefined ? '' : exprFromSlot(sc, slot, 0);
    out.push(text || defaultArgFor(p[1]));
  }
  return out.join(', ');
}

function defaultArgFor(type) {
  if (type === 'num') return '0';
  if (type === 'bool') return 'False';
  return '""';
}

function fieldArg(sc, blk, fname, p) {
  const f = blk.fields && blk.fields[fname];
  const kind = menuKindOf(p[1]);
  if (kind) {
    const value = Array.isArray(f) ? f[0] : f;
    return q(value === undefined || value === null ? '' : menuLabel(kind, value, sc.langKey));
  }
  if (p[1] === 'var' || p[1] === 'list') return fieldVarName(sc, blk, fname);
  if (p[1] === 'broadcast') {
    const id = Array.isArray(f) ? f[1] : null;
    return q(id && sc.bcasts.get(id) || (Array.isArray(f) ? f[0] : f));
  }
  const value = Array.isArray(f) ? f[0] : f;
  return q(value === undefined ? '' : value);
}

// ---------------------------------------------------------------- procedures

function procDefOf(sc, blk) {
  const mut = blk.mutation || {};
  let names = [], ids = [];
  try { names = JSON.parse(mut.argumentnames || '[]'); ids = JSON.parse(mut.argumentids || '[]'); } catch { sc.problem(`自定义块的 mutation 参数表不是合法 JSON`); }
  const code = String(mut.proccode || '');
  const cut = code.indexOf('%');
  const rawName = (cut < 0 ? code : code.slice(0, cut)).trim();
  const types = (code.slice(cut < 0 ? code.length : cut).match(/%[nsb]/g) || []).map(t => (t === '%b' ? 'bool' : t === '%s' ? 'str' : 'num'));
    let _pseq = 0;
  const params = ids.map((id, i) => {
    const rawP = String(names[i] || '');
    const cleanP = rawP.replace(/[^A-Za-z0-9_]/g, '');
    const pn = (cleanP && !/^\d/.test(cleanP) && !RESERVED.has(normWord(cleanP))) ? cleanP : ('arg' + (i + 1));
    return {id, name: pn, type: types[i] || 'num'};
  });
  return {rawName, name: sc.safeProcName(rawName), params, warp: String(mut.warp) === 'true', defId: null};
}

function procCallOf(sc, blk) {
  const mut = blk.mutation || {};
  const code = String(mut.proccode || '');
  const cut = code.indexOf('%');
  const rawName = (cut < 0 ? code : code.slice(0, cut)).trim();
  let ids = [];
  try { ids = JSON.parse(mut.argumentids || '[]'); } catch { sc.problem(`自定义块调用的 mutation.argumentids 不是合法 JSON`); }
  const args = ids.map(id => exprFromSlot(sc, blk.inputs && blk.inputs[id], 0) || '""');
  return {name: rawName, text: `${sc.safeProcName(rawName)}(${args.join(', ')})`};
}

// ---------------------------------------------------------------- statements

const INDENT = '  ';

function chain(sc, firstId) {
  const out = [];
  let id = firstId;
  const seen = new Set();
  while (id) {
    if (seen.has(id)) { sc.problem(`块链出现循环引用，已在 ${id} 处截断`); break; }
    seen.add(id);
    const b = sc.block[id];
    if (!b) { sc.problem(`next 指向不存在的块 ${id}`); break; }
    out.push(id);
    id = b.next;
  }
  return out;
}

function emitBody(sc, lines, firstId, depth) {
  const ids = chain(sc, firstId);
  if (!ids.length) {
    // The DSL cannot express an empty C-block body, so keep the shape with an inert 等待 (0)
    // and say why (rule 2: never let information leave the file silently).
    lines.push(`${INDENT.repeat(depth)}${T(sc, '# 这里原本是一个空的子分支', '# an empty sub-branch body was here')}`);
    lines.push(`${INDENT.repeat(depth)}${aliasFor(OPS.control_wait, sc.langKey)} (0)`);
    return;
  }
  for (const id of ids) emitBlock(sc, lines, id, depth);
}

// The generated catalog records which inputs are statement slots (`stmt`); the slot tag alone
// cannot tell them apart, because compiler.js also writes a reporter plugged into a value slot
// as [2, blockId]. Guessing from the tag turned 特效设为("像素化", 乘法(...)) into a C-block.
function catOf(op) {
  return GEN[op] || GENEXT[op] || null;
}
function isReporterish(op) {
  const kind = (catOf(op) || {}).kind;
  if (kind === 'reporter' || kind === 'boolean' || kind === 'dynamic-menu') return true;
  return INFIX_BY_OP.has(op) || op === 'operator_not' || op === 'argument_reporter_boolean'
    || op === 'argument_reporter_string_number' || op === 'data_variable'
    || op === 'procedures_callreturn' || op === 'procedures_call';
}
function isStmtSlot(sc, blk, name) {
  const cat = catOf(blk.opcode);
  const decl = cat && (cat.inputs || []).find(i => i.name === name);
  if (decl && decl.stmt !== undefined) return !!decl.stmt;
  const slot = blk.inputs && blk.inputs[name];
  if (!Array.isArray(slot) || typeof slot[1] !== 'string') return false;
  if (slot[0] === 1 || slot[0] === 3) return false; // shadow or nested reporter in a value slot
  const child = sc.block[slot[1]];
  // control_if_else is hidden from the catalog, so its slots have no `stmt` flag and the tag has to
  // be read on its own merits: tag 2 means a substack unless the child is a pure reporter (a boolean
  // in CONDITION). A 自制积木 call is a statement — only procedures_callreturn reports a value.
  return !!child && !(isReporterish(child.opcode) && child.opcode !== 'procedures_call');
}

function substackOf(sc, blk, name) {
  const slot = blk.inputs && blk.inputs[name];
  if (!Array.isArray(slot) || typeof slot[1] !== 'string') return null;
  return isStmtSlot(sc, blk, name) ? slot[1] : null;
}

function emitBlock(sc, lines, id, depth) {
  const blk = sc.block[id];
  const pad = INDENT.repeat(depth);
  const op = blk.opcode;

  if (blk.shadow && MENU_BY_BLOCK.has(op)) return; // consumed by its parent slot
  if (op === 'procedures_prototype') return;

  // ---- variable read blocks are values, never statements
  if (op === SETVAR) {
    const name = fieldVarName(sc, blk, 'VARIABLE');
    const value = exprFromSlot(sc, blk.inputs && blk.inputs.VALUE, 0);
    const rhs = value || '""';
    const plusPrefix = name + ' + ';
    const minusPrefix = name + ' - ';
    if (rhs.startsWith(plusPrefix)) lines.push(`${pad}${name} += ${rhs.slice(plusPrefix.length)}`);
    else if (rhs.startsWith(minusPrefix)) lines.push(`${pad}${name} -= ${rhs.slice(minusPrefix.length)}`);
    else lines.push(`${pad}${name} = ${rhs}`);
    return;
  }
  if (op === CHANGEVAR) {
    const name = fieldVarName(sc, blk, 'VARIABLE');
    const slot = blk.inputs && blk.inputs.VALUE;
    const neg = minusZero(sc, slot);
    if (neg) {
      const v = exprFromSlot(sc, neg, 0) || '1';
      lines.push(`${pad}${name} -= ${v}`);
      return;
    }
    lines.push(`${pad}${name} += ${exprFromSlot(sc, slot, 0) || '1'}`);
    return;
  }

  // ---- monitors: remember the record so no synthetic script is needed for it
  if (op === 'data_showvariable' || op === 'data_hidevariable') {
    const f = blk.fields && blk.fields.VARIABLE;
    const idv = Array.isArray(f) ? f[1] : null;
    const mon = idv && sc.monitors.get(idv);
    const name = fieldVarName(sc, blk, 'VARIABLE');
    if (mon) {
      // The block chain already contains the matching 隐藏变量, so only the metadata goes into
      // this line; adding a hide here too would duplicate a block the original file has once.
      sc.usedMonitors.add(idv);
      if (idv && !sc.monitored.has(idv)) {
        sc.monitored.add(idv);
        // A hidden monitor has no position to lose: the pseudo only writes 隐藏变量, so only
        // a visible auto-arranged monitor is worth a note.
        if (mon.x === null && mon.mode !== 'slider' && mon.visible !== false) sc.note(`监视器「${name}」打开时是自动排布（x/y 为 null），伪代码里省略位置`);
      }
    }
    if (op === 'data_showvariable' && mon) {
      const mode = monitorModeLabel(mon.mode || 'default', sc.langKey);
      const nums = mon.mode === 'slider'
        ? [mon.sliderMin, mon.sliderMax]
        : (mon.x === null || mon.x === undefined ? [] : [mon.x, mon.y]);
      lines.push(`${pad}${aliasFor(OPS.data_showvariable, sc.langKey)}(${name}, ${q(mode)}${nums.length ? ', ' + nums.map(n => numLit(n)).join(', ') : ''})`);
    } else {
      if (mon && op === 'data_hidevariable') sc.usedMonitors.add(idv);
      lines.push(`${pad}${aliasFor(BY_OP.get(op).spec, sc.langKey)}(${name})`);
    }
    return;
  }

  // ---- custom-block call
  if (op === 'procedures_call' || op === 'procedures_callreturn') {
    lines.push(`${pad}${procCallOf(sc, blk).text}`);
    if (op === 'procedures_callreturn') sc.problem(`带返回值的自定义块在伪代码里只能当语句，返回值会丢失`);
    return;
  }

  // ---- if / else: control_if_else is hidden in the catalog, so write it as 如果…否则
  if (op === 'control_if_else') {
    const e = BY_OP.get('control_if');
    lines.push(`${pad}if ${exprFromSlot(sc, blk.inputs.CONDITION, 0) || 'False'}:`);
    emitBody(sc, lines, substackOf(sc, blk, 'SUBSTACK'), depth + 1);
    lines.push(`${pad}${elseWord(sc)}:`);
    emitBody(sc, lines, substackOf(sc, blk, 'SUBSTACK2'), depth + 1);
    return;
  }

  if (isReporterish(op) || (catOf(op) || {}).kind === 'reporter' || (catOf(op) || {}).kind === 'boolean') {
    sc.problem(`${op} 是报值/布尔积木，却出现在语句链上（原工程里它没有接进任何槽位），已保留为注释`);
    lines.push(`${pad}${T(sc, '# 悬空的报值积木', '# dangling reporter block')} ${op}`);
    return;
  }

  const entry = BY_OP.get(op);
  if (!entry) return emitUnknown(sc, lines, id, depth);

  const spec = entry.spec;
  const subName = spec.sub && substackOf(sc, blk, spec.sub) ? spec.sub : stmtInputNames(sc, blk)[0] || null;
  const extraSubs = stmtInputNames(sc, blk).filter(n => n !== subName);
  if (entry.hat || op === 'control_start_as_clone') {
    const args = argList(sc, blk, spec);
    lines.push(`${pad}${aliasFor(spec, sc.langKey)}${args ? `(${args})` : ''}:`);
  } else if (spec.cblock || subName) {
    const args = argList(sc, blk, spec);
    const forever = op === 'control_forever';
    if (forever) lines.push(`${pad}forever:`);
    else {
      const name = aliasFor(spec, sc.langKey);
      // Python style: conditions of if/while/repeat until without outer parentheses, with parentheses for C-blocks with other slots
      const bareCond = (op === 'control_if' || op === 'control_while' || op === 'control_repeat_until') && args && !args.includes(', ');
      lines.push(bareCond ? `${pad}${name} ${args}:` : `${pad}${name}${args ? `(${args})` : ''}:`);
    }
    emitBody(sc, lines, substackOf(sc, blk, subName), depth + 1);
    for (const n of extraSubs) {
      lines.push(`${pad}${T(sc, `# 分支槽 ${n} 没有对应的伪代码写法，内容按顺序放在下面`, `# branch slot ${n} has no pseudocode form; its blocks follow in order`)}`);
      emitBody(sc, lines, substackOf(sc, blk, n), depth + 1);
    }
    return;
  } else {
    const args = argList(sc, blk, spec);
    const zero = (spec.params || []).length === 0;
    lines.push(`${pad}${aliasFor(spec, sc.langKey)}${zero && !spec.cblock ? '' : `(${args})`}`);
    // a reporter used as a statement is dropped by the VM, so say so instead of going quiet
    if (spec.kind === 'reporter' || spec.out === 'bool') sc.problem(`${aliasFor(spec, sc.langKey)} 是报值积木，却出现在语句位置，反解后需要放入表达式`);
    return;
  }
}

// the parser only accepts these verbs as a change-variable statement (compiler.js CHANGE_VERBS)
function changeWords(sc) {
  if (sc.lang === 'en') return {inc: 'change by', dec: 'change by'};
  if (sc.lang === 'ja') return {inc: '増やす', dec: '減らす'};
  if (sc.lang === 'zh-Hant') return {inc: '增加', dec: '減少'};
  return {inc: '增加', dec: '减少'};
}

// `名 减少 X` compiles to operator_subtract(0, X); recognise that shape again.
function minusZero(sc, slot) {
  const inner = slot && typeof slot[1] === 'string' ? sc.block[slot[1]] : null;
  if (!inner || inner.opcode !== 'operator_subtract') return null;
  const names = inputNames('operator_subtract');
  const a = inner.inputs && inner.inputs[names[0]];
  if (!Array.isArray(a) || a[0] !== 1 || !Array.isArray(a[1]) || Number(a[1][1]) !== 0) return null;
  return inner.inputs && inner.inputs[names[1]];
}

function elseWord(sc) {
  return sc.lang === 'en' ? 'else' : '否则';
}
// Comment text inside the emitted .pseudo. The output is a source file the user reads, so an
// English project must not come back with Chinese comments; zh-Hant / ja keep 简体中文 here,
// exactly like the structural keywords emitted through aliasFor.
function T(sc, zh, en) {
  return sc.lang === 'en' ? en : zh;
}
function foreverText(sc) {
  if (sc.lang === 'en') return 'forever';
  const zh = aliasFor(OPS.control_forever, 'zh');
  return zh === '永远' ? '重复 永远' : `重复${zh.replace(/^重复/, '')}`;
}

function stmtInputNames(sc, blk) {
  return Object.entries(blk.inputs || {})
    .filter(([n, slot]) => Array.isArray(slot) && slot[1] && isStmtSlot(sc, blk, n))
    .map(([n]) => n);
}

// Anything the compiler has no alias for: keep the opcode and its literal arguments in a
// comment (so nothing is silently dropped) and still emit its substack bodies.
function emitUnknown(sc, lines, id, depth) {
  const blk = sc.block[id];
  const pad = INDENT.repeat(depth);
  const parts = [];
  for (const [n, slot] of Object.entries(blk.inputs || {})) {
    if (!Array.isArray(slot) || slot[0] === 2) continue;
    const v = exprFromValue(sc, slot[1] === undefined || slot[1] === null ? slot[2] : slot[1], 0);
    if (v) parts.push(`${n}=${v}`);
  }
  for (const [n, f] of Object.entries(blk.fields || {})) {
    const v = Array.isArray(f) ? f[0] : f;
    parts.push(`${n}=${q(String(v))}`);
  }
  const subs = stmtInputNames(sc, blk);
  sc.problem(`积木 ${blk.opcode} 暂不能还原成伪代码${subs.length ? '，其子分支内容已保留' : '，且没有内容可保留'}`);
  lines.push(`${pad}${T(sc, '# 反解不支持:', '# decompiler cannot express this block:')} ${blk.opcode}${parts.length ? ` (${parts.join(', ')})` : ''}`);
  if (!subs.length) return;
  lines.push(`${pad}${T(sc, `# 以下子分支原属于 ${blk.opcode}，用`, `# the sub-branches below belonged to ${blk.opcode}; kept inside a`)} ${aliasFor(OPS.control_all_at_once, sc.langKey)}${T(sc, ' 容器保留：', ':')}`);
  lines.push(`${pad}${aliasFor(OPS.control_all_at_once, sc.langKey)}:`);
  for (const n of subs) emitBody(sc, lines, substackOf(sc, blk, n), depth + 1);
}

// ---------------------------------------------------------------- whole project

function targetScripts(target) {
  const blocks = target.blocks || {};
  const defs = [];
  const hats = [];
  const orphans = [];
  for (const [id, b] of Object.entries(blocks)) {
    if (!b.topLevel || b.shadow) continue;
    if (b.opcode === 'procedures_definition') defs.push(id);
    else if (HATS[b.opcode] || b.opcode === 'control_start_as_clone') hats.push(id);
    else orphans.push(id);
  }
  const order = (a, z) => {
    const ba = blocks[a], bb = blocks[z];
    return (ba.x || 0) - (bb.x || 0) || (ba.y || 0) - (bb.y || 0);
  };
  return {defs: defs.sort(order), hats: hats.sort(order), orphans: orphans.sort(order), blocks};
}

function pseudoFromProject(project, opts = {}) {
  const lang = 'en';
  const sc = new Scope(project, {lang});
  const langKey = sc.langKey;
  const W = words => aliasFor({zh: [words[0]], en: [words[1]]}, langKey);

  // ---- first pass: procedure definitions, so a call resolves the same name the 定义 uses
  for (const t of project.targets || []) {
    for (const [id, b] of Object.entries(t.blocks || {})) {
      if (b.opcode !== 'procedures_definition') continue;
      const proc = procDefOf(sc, b);
      proc.defId = id;
      proc.target = t.name;
      sc.procs.set(id, proc);
    }
  }
  // ---- which monitors already have a 显示/隐藏变量 block somewhere (then no synthetic script is needed)
  for (const t of project.targets || []) {
    for (const b of Object.values(t.blocks || {})) {
      if (b.opcode !== 'data_showvariable' && b.opcode !== 'data_hidevariable') continue;
      const f = b.fields && b.fields.VARIABLE;
      const id = Array.isArray(f) ? f[1] : null;
      if (id && sc.monitors.has(id)) sc.usedMonitors.add(id);
    }
  }

  const lines = [];

  // ---- globals: the stage's variables are file-global (see references/dsl.md)
  const stage = (project.targets || []).find(t => t.isStage) || (project.targets || [])[0];
  const globalLines = [];
  if (stage) {
    for (const [id, v] of Object.entries(stage.variables || {})) {
      globalLines.push(`${W(['全局', 'global'])} ${sc.vars.get(id)} = ${initLiteral(v[1])}`);
    }
  }
  if (globalLines.length) lines.push('', `# ${T(sc, '全局变量（舞台注册，所有角色都能读写）', 'global variables (registered on the stage, readable by every sprite)')}`, ...globalLines);

  // the readout HUD the project opens with, for monitors that no block creates
  const monitorLines = [];
  for (const [id, m] of sc.monitors) {
    if (sc.usedMonitors.has(id)) continue;
    const known = sc.vars.get(id);
    // Scratch stores the display name on the monitor record itself (variableName), which is the only
    // thing to fall back on when the id is missing from target.variables (hand-edited / foreign files).
    const name = known || m.variableName || (m.params && m.params.VARIABLE) || '';
    if (!known) {
      if (!name) {
        monitorLines.push(`${INDENT}${INDENT}# ${T(sc, `监视器 ${id} 引用的变量没有注册，也没有名字，已忽略`, `monitor ${id} points at a variable that is not registered and has no name; skipped`)}`);
        sc.problem(`监视器 ${id} 引用的变量未在工程中注册，监视器无法还原`);
        continue;
      }
      sc.problem(`监视器「${name}」引用的变量未在工程中注册，需在伪代码里先声明同名变量`);
    }
    monitorLines.push(...monitorCall(sc, name, m, INDENT + INDENT));
  }
  for (const m of (project.monitors || []).filter(x => x.opcode === 'data_listcontents')) {
    const name = sc.lists.get(m.id) || (m.params && m.params.LIST) || m.id;
    monitorLines.push(`${INDENT}${INDENT}# ${T(sc, `列表监视器「${name}」无法还原：显示列表 积木不会创建 monitors[] 记录`, `list monitor "${name}" cannot be restored: a show-list block creates no monitors[] entry`)}`);
    sc.problem(`列表监视器「${name}」无法还原（本项目尚未实现列表 watcher）`);
  }
  for (const m of (project.monitors || []).filter(x => x.opcode !== 'data_variable' && x.opcode !== 'data_listcontents')) {
    const what = `${m.opcode}${m.params && m.params.VARIABLE ? ` ${m.params.VARIABLE}` : ''}`;
    monitorLines.push(`${INDENT}${INDENT}# ${T(sc, `监视器 ${what} 无法还原（伪代码只支持变量监视器）`, `monitor ${what} cannot be restored (the DSL only supports variable monitors)`)}`);
    sc.problem(`监视器 ${what} 无法还原`);
  }

  for (const t of project.targets || []) {
    lines.push('');
    const tname = sc.safeSpriteName(t.name);
    if (tname !== t.name) sc.note(`角色名「${t.name}」里有引号或换行，不能原样写出，伪代码里写作 ${tname}`);
    if (t.isStage) {
      if (t.name !== 'Stage') sc.note(`舞台名「${t.name}」在伪代码里固定写作 Stage`);
      lines.push(`${W(['舞台', 'stage'])}:`);
    } else {
      // 「Sprite 1」 keeps its space: the 角色 head reads bare words up to the colon, and only
      // falls back to the quoted form for names the lexer could not hand back unchanged.
      lines.push(`${W(['角色', 'sprite'])} ${bareName(tname) ?? q(tname)}:`);
    }
    const body = [];
    const sp = targetScripts(t);
    sc.block = sp.blocks;

    if (!t.isStage && t.visible === false) body.push(`${INDENT}${W(['初始隐藏', 'initially hidden'])}`);

    // ---- media: the file names are built from the costume/sound names, because that is what a
    // recompiled 造型 statement registers as the menu label.
    const media = [];
    const costumeLabels = [];
    // …and that label is the file name without its extension, not Scratch's costume name: assetPath
    // sanitizes spaces and quotes. 起始造型 has to name the label or the recompile cannot find it.
    const labelOf = p => String(p).split(/[\\/]/).pop().replace(/\.[^.]+$/, '');
    for (const c of t.costumes || []) {
      if (!c.md5ext) { costumeLabels.push(null); sc.problem(`${t.name}: 造型「${c.name}」没有 md5ext，无法导出素材`); continue; }
      const file = sc.assetPath(opts, c.name, c.md5ext, c.dataFormat);
      costumeLabels.push(labelOf(file));
      media.push(`${INDENT}${W(t.isStage ? ['背景', 'backdrop'] : ['造型', 'costume'])} ${q(file)}`);
    }
    for (const s2 of t.sounds || []) {
      if (!s2.md5ext) { sc.problem(`${t.name}: 声音「${s2.name}」没有 md5ext`); continue; }
      media.push(`${INDENT}${W(['声音', 'sound'])} ${q(sc.assetPath(opts, s2.name, s2.md5ext, String(s2.md5ext).split('.').pop()))}`);
    }
    // One line per costume/sound entry, even when two entries share the same bytes: assetPath
    // memoizes md5ext → path, so identical costumes repeat the same file. Deduping that would
    // silently shrink 造型数 (and make 起始造型 point at the wrong slot).
    body.push(...media);

    // ---- local variables / lists
    for (const [id, v] of Object.entries(t.variables || {})) {
      if (sc.globals.has(id)) continue;
      body.push(`${INDENT}${W(['私有', 'private'])} ${sc.vars.get(id)} = ${initLiteral(v[1])}`);
    }
    for (const [id, v] of Object.entries(t.lists || {})) {
      body.push(`${INDENT}${W(['列表', 'list'])} ${sc.lists.get(id)}`);
      if (Array.isArray(v[1]) && v[1].length) {
        sc.problem(`列表「${v[0]}」的 ${v[1].length} 个初值无法声明，需在 绿旗 里逐个 加入列表`);
        body.push(`${INDENT}# ${T(sc, `原初值: ${v[1].map(x => q(String(x))).join(', ')}`, `initial value: ${v[1].map(x => q(String(x))).join(', ')}`)}`);
      }
    }

    // ---- saved body attributes, all of them declarable (初始坐标 / 初始大小 / …). Defaults are
    // left unwritten, so a project that never moved a sprite stays clean.
    const finite = v => typeof v === 'number' && Number.isFinite(v);
    if (!t.isStage) {
      if (finite(t.x) && finite(t.y)) {
        if (t.x !== 0 || t.y !== 0) body.push(`${INDENT}${W(['初始坐标', 'initial position'])} (${numLit(t.x)}, ${numLit(t.y)})`);
      } else if (t.x !== undefined || t.y !== undefined) {
        sc.problem(`${t.name}: 坐标 ${JSON.stringify([t.x, t.y])} 不是数字，无法声明`);
      }
      if (finite(t.size)) {
        if (t.size !== 100) {
          if (t.size > 0) body.push(`${INDENT}${W(['初始大小', 'initial size'])} ${numLit(t.size)}`);
          else sc.problem(`${t.name}: 大小 ${t.size} 不合法（初始大小 要大于 0）`);
        }
      } else if (t.size !== undefined) sc.problem(`${t.name}: 大小 ${JSON.stringify(t.size)} 不是数字，无法声明`);
      if (finite(t.direction)) {
        if (t.direction !== 90) body.push(`${INDENT}${W(['初始朝向', 'initial direction'])} ${numLit(t.direction)}`);
      } else if (t.direction !== undefined) sc.problem(`${t.name}: 方向 ${JSON.stringify(t.direction)} 不是数字，无法声明`);
      const rot = t.rotationStyle;
      if (rot && rot !== 'all around') {
        // Emit the label only if it maps back to the raw value: an extension or a hand-edited
        // project could carry a style the 旋转方式 menu has no option for.
        const label = menuLabel('rotation', rot, langKey);
        const back = MENU_SHADOW.rotation && MENU_SHADOW.rotation.values[label];
        if (String(back) === String(rot)) body.push(`${INDENT}${W(['初始旋转', 'initial rotation style'])} ${q(label)}`);
        else sc.problem(`${t.name}: 旋转方式 ${JSON.stringify(rot)} 不在 初始旋转 的选项里，无法声明`);
      }
      if (t.draggable) body.push(`${INDENT}${W(['可拖拽', 'draggable'])}`);
    }
    if (finite(t.volume) && t.volume !== 100) body.push(`${INDENT}${W(['初始音量', 'initial volume'])} ${numLit(t.volume)}`);
    // 起始造型 names the costume, not the index, so adding a 造型 line in front of it still works.
    // Inside 舞台 it selects a 背景.
    if (t.currentCostume) {
      const label = costumeLabels[t.currentCostume];
      if (label) body.push(`${INDENT}${W(['起始造型', 'initial costume'])} ${q(label)}`);
      else sc.problem(`${t.name}: 起始造型序号 ${t.currentCostume} 没有对应的造型，无法声明`);
    }
    lines.push(...body);

    // ---- definitions first (a custom block should be defined before it is called)
    for (const defId of sp.defs) {
      const proc = sc.procs.get(defId);
      const blk = sp.blocks[defId];
      const params = proc.params.map(p => `${p.name}: ${typeWord(p.type, langKey)}`);
      lines.push('');
      lines.push(`${INDENT}${W(['定义', 'def'])} ${proc.name}${params.length ? `(${params.join(', ')})` : ''}${proc.warp ? ` ${W(['不刷新', 'warp'])}` : ''}:`);
      sc.args = new Map(proc.params.map(p => [p.id, p.name]));
      emitBody(sc, lines, blk.next, 2);
      sc.args = null;
    }

    for (const hatId of sp.hats) {
      lines.push('');
      sc.args = null;
      const blk = sp.blocks[hatId];
      const entry = BY_OP.get(blk.opcode);
      if (!entry) {
        sc.problem(`帽子积木 ${blk.opcode} 没有对应的伪代码写法，其脚本内容保留为注释`);
        const buf = [];
        emitBody(sc, buf, blk.next, 2);
        lines.push(`${INDENT}# ${T(sc, `无法还原的帽子 ${blk.opcode}:`, `unrestorable hat ${blk.opcode}:`)}`);
        lines.push(...buf.map(l => `# ${l.trimEnd()}`));
        continue;
      }
      const args = argList(sc, blk, entry.spec);
      lines.push(`${INDENT}${aliasFor(entry.spec, langKey)}${args ? `(${args})` : ''}:`);
      emitBody(sc, lines, blk.next, 2);
    }

    // ---- monitors no block owns: rebuild the readout inside the stage's own scripts
    if (monitorLines.length && t === stage) {
      lines.push('');
      lines.push(`${INDENT}${aliasFor(HATS.event_whenflagclicked, langKey)}:`);
      lines.push(`${INDENT}${INDENT}# ${T(sc, '工程打开时的表头监视器：原文件里没有对应积木，按 monitors[] 记录重建', 'readout monitors present when the project opened: the original file has no blocks for them, rebuilt from the monitors[] records')}`);
      lines.push(...monitorLines);
    }

    for (const id of sp.orphans) {
      const stack = chain(sc, id);
      if (!stack.length) continue;
      sc.problem(`${t.name}: 有 ${stack.length} 块顶层积木既没有帽子也没有自制积木定义，已保留为注释，需手工放入某个 绿旗/定义`);
      lines.push('');
      lines.push(`${INDENT}# ${T(sc, '游离脚本（无帽子），内容如下：', 'orphan script (no hat), its blocks follow:')}`);
      const buf = [];
      for (const bid of stack) emitBlock(sc, buf, bid, 2);
      lines.push(...buf.map(l => `# ${l.trimEnd()}`));
    }
  }

  while (lines.length && lines[0] === '') lines.shift();
  return {pseudo: lines.join('\n') + '\n', problems: sc.problems, notes: sc.notes, renames: [...sc.renames], paths: sc.media};
}

// 显示变量(名, "模式", x, y) — the pair after the mode is the position, or the slider range when
// the mode is 滑杆 (references/dsl.md §HUD monitors). 隐藏变量 goes last so the record keeps
// mode/position but opens hidden.
function monitorCall(sc, name, m, pad) {
  const out = [];
  const mode = monitorModeLabel(m.mode || 'default', sc.langKey);
  const nums = m.mode === 'slider'
    ? [m.sliderMin, m.sliderMax]
    : (m.x === null || m.x === undefined ? [] : [m.x, m.y]);
  out.push(`${pad}${aliasFor(OPS.data_showvariable, sc.langKey)}(${name}, ${q(mode)}${nums.length ? ', ' + nums.map(n => numLit(n)).join(', ') : ''})`);
  if (!nums.length && m.mode !== 'slider') out.push(`${pad}# ${T(sc, `${name} 的监视器位置是自动排布（x/y 为 null）`, `${name}'s monitor position is auto-arranged (x/y are null)`)}`);
  if (!m.visible) out.push(`${pad}${aliasFor(OPS.data_hidevariable, sc.langKey)}(${name})`);
  return out;
}

function typeWord(type, langKey) {
  if (langKey === 'en') return type === 'bool' ? 'bool' : type === 'str' ? 'str' : 'num';
  return type === 'bool' ? '布尔' : type === 'str' ? '文本' : '数';
}

function initLiteral(v) {
  if (typeof v === 'number') return numLit(v);
  if (typeof v === 'string') return v === '' ? '""' : (isFinite(Number(v)) && String(Number(v)) === v ? v : q(v));
  if (v === undefined || v === null) return '0';
  return q(String(v));
}

// Decompile a project.json buffer (no zip) — used by the tests and by callers that already
// unpacked the file.
export function pseudoFromJson(text, opts = {}) {
  return pseudoFromProject(typeof text === 'string' ? JSON.parse(text) : text, opts);
}

// Read a .sb3 (zip) and return the pseudocode plus the media files it references, so the
// emitted 造型/背景/声音 paths really exist next to the output file.
export async function decompileSb3(buffer, opts = {}) {
  const zip = await JSZip.loadAsync(buffer);
  const entry = zip.file('project.json');
  if (!entry) throw new Error('不是合法的 .sb3：压缩包里缺少 project.json');
  const project = JSON.parse(await entry.async('string'));
  const out = pseudoFromProject(project, opts);
  const media = [];
  const need = new Map(); // md5ext -> extracted path
  for (const t of project.targets || []) {
    for (const c of t.costumes || []) if (c.md5ext) need.set(c.md5ext, out.paths.get(c.md5ext));
    for (const snd of t.sounds || []) if (snd.md5ext) need.set(snd.md5ext, out.paths.get(snd.md5ext));
  }
  if (opts.extractMedia !== false) {
    for (const [md5ext, dest] of need) {
      if (!dest) continue;
      const f = zip.file(md5ext) || zip.file(md5ext.replace(/\.(jpeg|jpg)$/i, '.jpg'));
      if (!f) { out.problems.push(`素材文件缺失 ${md5ext}（工程引用了 zip 里没有的文件）`); continue; }
      media.push({file: dest, buffer: await f.async('nodebuffer')});
    }
  }
  return {
    ...out,
    project,
    media,
    totalBlocks: (project.targets || []).reduce((n, t) => n + Object.keys(t.blocks || {}).length, 0),
    targetCount: (project.targets || []).length
  };
}
