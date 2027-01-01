// Pseudocode -> Scratch 3 block graph.  lexer + parser + emitter in one module.
import crypto from 'node:crypto';
import {OPS, HATS, GEN, EXT, MENU_SHADOW, FIELD_MENUS, INFIX_OPS, EXTENSION_FOR_OPCODE, MONITOR_MODE, matchAlias, aliasCandidates, verifyCatalog} from './catalog.js';
import {setLang, getLang, formatError, t} from './i18n.js';
import {menuLabelsFor} from './aliases-i18n.js';

// Messages are written in Simplified Chinese throughout the compiler (that is the pseudocode
// language's native tongue and the existing tests' baseline); PsError translates them once at
// the exit according to the current language, so under Simplified Chinese they stay byte-for-byte.
export class PsError extends Error {
  constructor(msg, line) {
    super(formatError(getLang(), msg, line));
    this.name = 'PsError';
    this.line = line || 0;
    this.zhMessage = msg;
  }
}

const md5 = s => crypto.createHash('md5').update(String(s)).digest('hex');
const makeId = key => md5('pb:' + key).slice(0, 20);
const makeVarId = key => md5('vr:' + key).slice(0, 10);

/* ------------------------------- lexer ------------------------------- */

const PUNCT3 = ['...'];
const PUNCT2 = ['<=', '>=', '!=', '==', '+=', '-=', '*=', '/='];
const PUNCT1 = list => '(),.:[]<>+-*/%=!'.includes(list);
const WORD = /[\p{L}\p{N}_][\p{L}\p{N}_'.]*/yu;

export function lex(src) {
  const toks = [];
  const indents = [0];
  const lines = src.split(/\r?\n/);
  lines.forEach((raw, i) => {
    const line = i + 1;
    if (/^\s*(#|\/\/)/.test(raw) || !raw.trim()) return;
    const m = /^([ \t]*)/.exec(raw)[1];
    let col = 0;
    for (const ch of m) col += ch === '\t' ? 4 : 1;
    while (indents.length > 1 && col < indents[indents.length - 1]) {
      indents.pop();
      toks.push({t: 'dedent', line});
    }
    if (col > indents[indents.length - 1]) {
      indents.push(col);
      toks.push({t: 'indent', line});
    }
    let p = raw.length - 1;
    while (p >= 0 && /\s/.test(raw[p])) p--;
    // 行内注释：丢掉第一个"不在字符串里"的 # 或 // 之后的内容。
    // 这两个符号从来不是运算符（PUNCT1 里没有），旧写法里出现只会报错，
    // 所以支持行内注释不会改变任何既有工程的语义。
    let cut = -1;
    for (let k = col, q = null; k <= p; k++) {
      const ch = raw[k];
      if (q) { if (ch === '\\') { k++; continue; } if (ch === q) q = null; continue; }
      if (ch === '"' || ch === "'") { q = ch; continue; }
      if (ch === '#' || (ch === '/' && raw[k + 1] === '/')) { cut = k; break; }
    }
    if (cut >= 0) {
      p = cut - 1;
      while (p >= 0 && /\s/.test(raw[p])) p--;
    }
    let s = col;
    while (s <= p) {
      const c = raw[s];
      if (/\s/.test(c)) { s++; continue; }
      if (c === '"' || c === "'") {
        const q = c;
        let j = s + 1;
        let val = '';
        let closed = false;
        while (j <= p) {
          if (raw[j] === '\\' && j + 1 <= p) {
            const nx = raw[j + 1];
            val += nx === 'n' ? '\n' : nx === 't' ? '\t' : nx === 'r' ? '\r' : nx;
            j += 2;
            continue;
          }
          if (raw[j] === q) { closed = true; break; }
          val += raw[j++];
        }
        if (!closed) throw new PsError('字符串引号未闭合（字符串需写在同一行）', line);
        toks.push({t: 'str', v: val, line});
        s = j + 1;
        continue;
      }
      if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(raw[s + 1] || ''))) {
        const mm = /^[0-9]*\.?[0-9]*(e[-+]?[0-9]+)?/i.exec(raw.slice(s));
        // raw keeps the source spelling (parseFloat turns 「01」 into 1), which the 角色 head
        // needs to read a name like 「Sprite 1」 back unchanged.
        toks.push({t: 'num', v: parseFloat(mm[0]), raw: mm[0], line});
        s += mm[0].length;
        continue;
      }
      WORD.lastIndex = s;
      const wm = WORD.exec(raw);
      if (wm && (/[a-zA-Z]/.test(wm[0][0]) || wm[0][0].charCodeAt(0) > 127)) {
        const w = wm[0].replace(/[.']+$/, '');
        toks.push({t: 'name', v: w, line});
        s += w.length;
        continue;
      }
      const three = PUNCT3.find(x => raw.startsWith(x, s));
      const two = three ? null : PUNCT2.find(x => raw.startsWith(x, s));
      const one = three || two ? null : raw[s];
      if (one && !PUNCT1(one)) throw new PsError(`无法识别的字符 "${one}"`, line);
      toks.push({t: 'punct', v: three || two || one, line});
      s += (three || two || one).length;
    }
    toks.push({t: 'nl', line});
  });
  toks.push({t: 'eof', line: lines.length});
  return toks;
}

/* ------------------------------- parser ------------------------------ */

// Can this name be written bare after 角色? True only when the lexer reads the very same string
// back out of the name tokens the head accepts (letters/digits, single spaces between them).
// Used by the decompiler so a name it writes bare can never fail to parse; anything else — a
// leading digit, punctuation, a tab, an unpaired quote — gets the quoted form instead.
export function bareName(value) {
  const s = String(value);
  if (!s || s !== s.trim()) return null;
  const parts = [];
  try {
    for (const tok of lex(s)) {
      if (tok.t === 'nl' || tok.t === 'eof') continue;
      if (tok.t === 'name') parts.push(tok.v);
      else if (tok.t === 'num') parts.push(tok.raw ?? String(tok.v));
      else return null;
    }
  } catch {
    return null;
  }
  return parts.join(' ') === s ? s : null;
}

class Reader {
  constructor(toks) {
    this.t = toks;
    this.i = 0;
  }
  get cur() { return this.t[this.i]; }
  next() { return this.t[this.i++]; }
  is(t, v) { const c = this.cur; return c.t === t && (v === undefined || c.v === v); }
  eat(t, v) { if (this.is(t, v)) { return this.next(); } return null; }
  expect(t, v, what) {
    const c = this.cur;
    if (c.t !== t || (v !== undefined && c.v !== v)) throw new PsError(`期望 ${what || v || t}，实际得到 ${describe(c)}`, c.line);
    return this.next();
  }
  skipNl() { while (this.is('nl')) this.next(); }
}

const describe = c => c.t === 'eof' ? '文件结尾' : c.t === 'nl' ? '换行'
  : c.t === 'indent' ? '缩进' : c.t === 'dedent' ? '退格' : `"${c.v}"`;

// Structural keywords: Simplified / Traditional / English / Japanese are all usable (additive, same as block aliases).
// English-only structural keywords for Python-style pseudocode.
const HEAD_ALIASES = new Set(['sprite', 'stage']);
const VAR_ALIASES = new Set(['var']);
const PRIVATE_ALIASES = new Set(['private']);
const GLOBAL_ALIASES = new Set(['global']);
const LIST_ALIASES = new Set(['list']);
const DEF_ALIASES = new Set(['def']);
// Target-level directive: 初始隐藏 (initially hidden). It only sets the sprite's saved `visible`
// flag to false, so the original never shows in the editor, in the packaged player, or in the
// one frame before the green-flag script's own 隐藏 runs. Not a statement — it never enters the
// block graph. This is the honest fix for the clone-pool pattern's "the original only builds the
// pool and never shows itself" (a 隐藏 as the first green-flag block still leaves the original
// drawn until the flag is pressed).
const HIDDEN_ALIASES = new Set(['initially hidden', 'start hidden']);
// Target-level attribute declarations (2026-10-03): the saved body attributes a .sb3 carries per
// target. Before these the decompiler could only report them as 结构问题 ("伪代码里没有声明方式"),
// so a project that opens with a sprite off-centre, hidden behind another costume, or with a
// non-default rotation style could never round-trip. Like 初始隐藏 they are not statements and
// never enter the block graph — they only set fields on the target record.
const ATTR_WORDS = [
  ['pos', new Set(['initial position'])],
  ['size', new Set(['initial size'])],
  ['dir', new Set(['initial direction'])],
  ['rot', new Set(['initial rotation style'])],
  ['costume', new Set(['initial costume'])],
  ['volume', new Set(['initial volume'])],
  ['drag', new Set(['draggable'])]
];
const ATTR_NAMES = {pos: '初始坐标', size: '初始大小', dir: '初始朝向', rot: '初始旋转', costume: '起始造型', volume: '初始音量', drag: '可拖拽'};
// The genuinely-local declaration words (everything else is emitted as a stage-shared variable)
const LOCAL_WORDS = new Set(['private']);
// Stage detection: 舞台 / stage / ステージ
const STAGE_RE = /^stage$/i;
// The change-variable verbs (增加/减少/…) and the 减少 (decrease) side test
const CHANGE_VERBS = /^change$/;
const NEG_VERBS = /^decrease$/;
// Asset declarations. They belong at the target level, are not statements, and never enter the block graph.
const ASSET_ALIASES = new Map([
  ['costume', 'costume'], ['backdrop', 'backdrop'], ['sound', 'sound']
]);

function parseProgram(toks) {
  const r = new Reader(toks);
  const doc = {targets: [], globals: [], lists: [], broadcasts: [], options: {}};
  const implicitStage = {name: 'Stage', isStage: true, items: []};
  let current = null;

  const ensureTarget = () => {
    if (!current) {
      current = implicitStage;
      doc.targets.push(implicitStage);
    }
    return current;
  };

  while (!r.is('eof')) {
    r.skipNl();
    if (r.is('eof')) break;
    const c = r.cur;
    if (c.t === 'name' && HEAD_ALIASES.has(c.v)) {
      const isStage = STAGE_RE.test(c.v);
      r.next();
      let name = isStage ? 'Stage' : 'Sprite1';
      // The name runs up to the colon, so 「Sprite 1」 (a name Scratch itself writes) stays as it
      // is instead of needing a placeholder spelling. A quoted name additionally covers names that
      // start with a digit or contain punctuation; only `"` and newlines cannot survive the quoting.
      if (r.is('str')) name = r.next().v;
      else {
        const parts = [];
        while (r.is('name') || r.is('num')) {
          const tok = r.next();
          parts.push(tok.t === 'num' ? (tok.raw ?? String(tok.v)) : tok.v);
        }
        if (parts.length) name = parts.join(' ');
      }
      if (!isStage && !r.eat('punct', ':')) throw new PsError(`角色声明后需要冒号`, c.line);
      if (isStage) r.eat('punct', ':');
      current = {name, isStage, items: []};
      doc.targets.push(current);
      parseTargetBody(r, current, doc);
      continue;
    }
    if (c.t === 'name' && (GLOBAL_ALIASES.has(c.v))) {
      r.next();
      do {
        const nm = r.expect('name', undefined, '变量名').v;
        let init = null;
        if (r.eat('punct', '=') || r.eat('punct', '←')) init = parseExpr(r);
        doc.globals.push({name: nm, init, line: c.line});
      } while (r.eat('punct', ','));
      continue;
    }
    if (c.t === 'name' && c.v === '#meta') { r.next(); continue; }
    const body = parseBodyItem(r, ensureTarget(), doc);
    if (!body) throw new PsError(`无法开始的语句 ${describe(c)}`, c.line);
  }
  if (!doc.targets.length) {
    doc.targets.push(implicitStage);
  }
  return doc;
}

function parseTargetBody(r, target, doc) {
  r.skipNl();
  if (r.is('indent')) {
    r.next();
    for (;;) {
      r.skipNl();
      if (r.is('dedent') || r.is('eof')) break;
      if (r.is('indent')) throw new PsError(`上一行不是块语句，下面不应有缩进`, r.cur.line);
      if (!parseBodyItem(r, target, doc)) throw new PsError(`无法开始的语句 ${describe(r.cur)}`, r.cur.line);
    }
    r.eat('dedent');
  }
  r.skipNl();
}

function parseBodyItem(r, target, doc) {
  const c = r.cur;
  if (c.t !== 'name') {
    if (c.t === 'punct' && c.v === ':') { r.next(); return true; }
    return null;
  }
  const word = c.v;
  if (VAR_ALIASES.has(word) || PRIVATE_ALIASES.has(word) || LIST_ALIASES.has(word)) {
    r.next();
    const isList = LIST_ALIASES.has(word);
    const isPriv = PRIVATE_ALIASES.has(word);
    const items = [];
    do {
      const nm = r.expect('name', undefined, '变量名').v;
      let init = '';
      if (!isList && r.eat('punct', '=')) init = parseExpr(r);
      // Python-like default: a variable declared directly on a sprite body is sprite-local (like Python's local scope);
      // use global declarations at top level or private on stage for sprite-local.
      const localScope = isPriv || (target.isStage ? true : false);
      items.push({name: nm, init, scope: localScope ? 'local' : 'global-ish', line: c.line, isList});
    } while (r.eat('punct', ','));
    for (const it of items) {
      if (isList) target.items.push({t: 'list', ...it});
      else target.items.push({t: 'var', ...it});
    }
    r.skipNl();
    return true;
  }
  if (ASSET_ALIASES.has(word)) {
    const kind = ASSET_ALIASES.get(word);
    r.next();
    const files = [];
    for (;;) {
      const s = r.cur;
      if (s.t !== 'str') break;
      r.next();
      if (!s.v.trim()) throw new PsError(`${word} 的路径不能为空`, s.line);
      files.push({path: s.v.trim(), line: s.line});
      if (!r.eat('punct', ',')) break;
    }
    if (!files.length) throw new PsError(`${word} 后面需要引号里的文件路径，例如 ${word} "assets/cat.svg"`, c.line);
    if (kind === 'backdrop' && !target.isStage) throw new PsError(`背景 只能用在舞台里，角色请用 造型`, c.line);
    target.items.push({t: 'asset', kind, files, line: c.line});
    r.skipNl();
    return true;
  }
  if (matchDirective(r, HIDDEN_ALIASES)) {
    if (target.isStage) throw new PsError(`初始隐藏 只能写在角色里，舞台没有本体`, c.line);
    target.hidden = true;
    r.skipNl();
    return true;
  }
  if (word === 'pass') {
    r.next();
    r.skipNl();
    return true;
  }
  // Python-style declaration: name = value directly in a sprite/stage body declares a variable (sprite-local on sprites).
  if (r.t[r.i + 1] && r.t[r.i + 1].t === 'punct' && r.t[r.i + 1].v === '=' && !(r.t[r.i + 2] && r.t[r.i + 2].t === 'punct' && r.t[r.i + 2].v === '=')) {
    r.next();
    r.next();
    const init = parseExpr(r);
    target.items.push({t: 'var', name: word, init, scope: target.isStage ? 'global-ish' : 'local', line: c.line});
    r.skipNl();
    return true;
  }
  const attr = matchAttr(r);
  if (attr) {
    parseAttrDecl(r, target, attr, c.line);
    r.skipNl();
    return true;
  }
  if (DEF_ALIASES.has(word)) {
    r.next();
    const name = r.expect('name', undefined, '自定义块名').v;
    const params = [];
    if (r.eat('punct', '(')) {
      if (!r.is('punct', ')')) {
        do {
          const pn = r.expect('name', undefined, '参数名').v;
          let ptype = 'num';
          if (r.eat('punct', ':')) {
            const tn = r.expect('name', undefined, '参数类型').v;
            ptype = /^(bool|boolean)$/i.test(tn) ? 'bool' : /^(str|text)$/i.test(tn) ? 'str' : 'num';
          }
          params.push({name: pn, type: ptype});
        } while (r.eat('punct', ','));
      }
      r.expect('punct', ')', ')');
    }
    // 不刷新 (warp): the whole block runs to completion within a single frame, with no render
    // and no yield in between. Batch-stamp and list-rebuild operations — the ones that either
    // finish entirely or look broken — must enable it.
    let warp = false;
    if (r.is('name') && r.cur.v === 'warp') {
      warp = true;
      r.next();
    }
    r.expect('punct', ':', ':');
    const body = parseBlock(r, {procName: name, params, doc, target});
    target.items.push({t: 'proc', name, params, warp, body, line: c.line});
    return true;
  }
  // hats: alias from HATS table, longest match over name tokens
  const hat = matchHat(r);
  if (hat) {
    const spec = hat.spec;
    const args = hat.args;
    r.expect('punct', ':', ':');
    const body = parseBlock(r, {doc, target});
    target.items.push({t: 'hat', op: spec.op || hat.key, spec, args, body, line: c.line});
    return true;
  }
  const stmt = parseStmt(r, {doc, target});
  if (stmt) { target.items.push(stmt); return true; }
  return null;
}

// Matches a target-level directive written as 1..3 name tokens (so `初始隐藏` and
// `initially hidden` both work). Consumes the tokens and returns true on a hit.
function matchDirective(r, set) {
  if (!r.is('name')) return false;
  for (let words = 3; words >= 1; words--) {
    const parts = [];
    let j = r.i, ok = true;
    for (let k = 0; k < words; k++) {
      const tok = r.t[j];
      if (tok && tok.t === 'name') parts.push(tok.v);
      else { ok = false; break; }
      j++;
    }
    if (ok && set.has(parts.join(' '))) { r.i = j; return true; }
  }
  return false;
}

// Matches a target-level attribute declaration keyword and consumes it. 3 words down to 1, so
// `initial rotation style` wins over `initial`. Returns the kind, or null (leaving the reader put).
function matchAttr(r) {
  if (!r.is('name')) return null;
  for (let words = 3; words >= 1; words--) {
    const parts = [];
    let j = r.i, ok = true;
    for (let k = 0; k < words; k++) {
      const tok = r.t[j];
      if (tok && tok.t === 'name') parts.push(tok.v);
      else { ok = false; break; }
      j++;
    }
    if (!ok) continue;
    const key = parts.join(' ');
    for (const [kind, set] of ATTR_WORDS) if (set.has(key)) { r.i = j; return kind; }
  }
  return null;
}

// The 舞台 has no body: coordinates, size, direction, rotation style and dragging are all
// sprite-only, so writing them there is a compile error rather than a silently ignored line.
const SPRITE_ONLY_ATTR = new Set(['pos', 'size', 'dir', 'rot', 'drag']);

// Parses the argument of a target attribute declaration whose keyword was just consumed.
// Values land in target.attrs, which finish() turns into the target record; 起始造型 keeps its
// name because the index can only be known once the declared files have been read (build.js).
function parseAttrDecl(r, target, kind, line) {
  if (target.isStage && SPRITE_ONLY_ATTR.has(kind)) {
    throw new PsError(`${ATTR_NAMES[kind]} 只能写在角色里，舞台没有本体`, line);
  }
  const attrs = target.attrs || (target.attrs = {});
  if (attrs[kind] !== undefined) throw new PsError(`${ATTR_NAMES[kind]} 在一个角色里只能写一次`, line);
  // Coordinates and directions are routinely negative (the stage center is 0,0), so the number
  // readers below accept a leading sign; the lexer emits '-' as its own token.
  const signed = () => {
    if (r.eat('punct', '-')) return -r.expect('num', undefined, '数字').v;
    r.eat('punct', '+');
    return r.expect('num', undefined, '数字').v;
  };
  const num = () => {
    r.eat('punct', '(');
    const v = signed();
    r.eat('punct', ')');
    return v;
  };
  const text = () => r.expect('str', undefined, '引号里的名称').v;
  switch (kind) {
    case 'pos': {
      r.expect('punct', '(', '(');
      const x = signed();
      r.expect('punct', ',', ',');
      const y = signed();
      r.expect('punct', ')', ')');
      attrs.pos = [x, y];
      break;
    }
    case 'size': {
      const v = num();
      if (!(v > 0)) throw new PsError(`初始大小 要大于 0`, line);
      attrs.size = v;
      break;
    }
    case 'dir': attrs.dir = num(); break;
    case 'volume': {
      const v = num();
      if (v < 0 || v > 100) throw new PsError(`初始音量 要在 0 到 100 之间`, line);
      attrs.volume = v;
      break;
    }
    case 'rot': attrs.rot = menuValue('rotation', text(), '旋转方式', line); break;
    case 'drag': attrs.drag = true; break;
    case 'costume': {
      const name = text();
      if (!name.trim()) throw new PsError(`起始造型 的名称不能为空`, line);
      attrs.costume = {name, line};
      break;
    }
  }
}

function matchHat(r) {
  const start = r.i;  if (!r.is('name')) return null;
  for (let words = 5; words >= 1; words--) {
    const slice = [];
    let j = start;
    let ok = true;
    for (let k = 0; k < words; k++) {
      if (r.t[j] && r.t[j].t === 'name') slice.push(r.t[j].v);
      else { ok = false; break; }
      j++;
    }
    if (!ok) continue;
    const m = matchAlias('hat', slice);
    if (m) {
      r.i = j;
      const args = parseHatArgs(r, m.spec);
      return {...m, args};
    }
  }
  return null;
}

// Argument positions align 1:1 with spec.params (field slots included), so
// `当收到("消息1"):` lands the name in the BROADCAST_OPTION field.
function parseHatArgs(r, spec) {
  const params = spec.params || [];
  const args = new Array(params.length).fill(null);
  if (r.is('punct', '(')) {
    r.next();
    let i = 0;
    if (!r.is('punct', ')')) {
      do {
        const a = parseExpr(r);
        const ptype = String((params[i] || [])[1] || '');
        // Quoted hat arguments get flattened into names, but menus like 造型/背景/声音
        // (costume/backdrop/sound) only accept the quoted name; bare words must be left for
        // variable/reporter resolution, so str is preserved here.
        const quotedMenu = ptype.startsWith('menu:') && MENU_SHADOW[ptype.slice(5)] && MENU_SHADOW[ptype.slice(5)].quoted;
        args[i++] = a.t === 'str' && !quotedMenu ? {t: 'name', v: a.v} : a;
      } while (i < params.length && r.eat('punct', ','));
    }
    r.expect('punct', ')', ')');
    if (i !== params.length) throw new PsError(`事件帽子需要 ${params.length} 个参数，实际给了 ${i}`, r.cur.line);
    return args;
  }
  params.forEach((p, i) => {
    if (p[0].startsWith('@')) throw new PsError(`${spec.op || '事件'} 的 ${p[0]} 必须写在括号里`, r.cur.line);
    args[i] = parseExpr(r);
  });
  return args;
}

// Extract a bare identifier-ish value from a parsed argument (for fields/menus).
function nameOf(arg) {
  if (!arg) return null;
  if (arg.t === 'name' || arg.t === 'str' || arg.t === 'ident') return arg.v;
  if (arg.t === 'num') return String(arg.v);
  if (arg.t === 'rep' && arg.args.length === 0 && arg.spec.params.length === 0) return null;
  return null;
}

// Strict menus (the ones whose options came from the extension sources) reject unknown names:
// writing them through would land a bogus value in the field, which the VM casts to 0.
function menuValue(menuKind, raw, slotName, line) {
  const menu = MENU_SHADOW[menuKind];
  if (!menu) throw new PsError(`未知菜单类型 ${menuKind}`, line);
  if (raw === null) throw new PsError(`${slotName} 处应为菜单选项名称`, line);
  if (menu.values && Object.prototype.hasOwnProperty.call(menu.values, raw)) return menu.values[raw];
  // The option list is data, so it is printed in the UI's language: menus whose Chinese text
  // is not in the source (TurboWarp's `tw` mouse-button dropdown) get theirs from MENU_I18N.
  if (menu.strict) throw new PsError(`${slotName} 没有选项 "${raw}"，可选：${menuLabelsFor(menu, getLang()).join('、')}`, line);
  return raw;
}

// The costume a target gets when the .pseudo declares none. It is a real name shown in the
// editor's costume list (and written back by the decompiler as `costume "assets/<name>.png"`),
// so an English project must not come back with 造型1. zh-Hant reads the same glyphs; ja keeps
// the Simplified default, exactly like the structural keywords routed through aliasFor.
export const placeholderCostume = isStage => (isStage ? 'backdrop1' : 'costume1');

function parseBlock(r, ctx) {
  r.expect('nl', undefined, '换行');
  if (!r.is('indent')) throw new PsError(`块内容需要缩进`, r.cur.line);
  r.next();
  const list = [];
  for (;;) {
    r.skipNl();
    if (r.is('dedent') || r.is('eof')) break;
    const item = parseStmt(r, ctx);
    if (!item) throw new PsError(`无法解析的语句 ${describe(r.cur)}`, r.cur.line);
    list.push(item);
  }
  r.eat('dedent');
  return list;
}

const ELSE_OR_END = t => t.t === 'name' && t.v === 'else';

function parseStmt(r, ctx) {
  const c = r.cur;
  if (c.t === 'name' && (c.v === 'var' || c.v === 'private' || c.v === 'list')) {
    const isList = c.v === 'list';
    const isPriv = c.v === 'private';
    r.next();
    const nm = r.expect('name', undefined, '变量名').v;
    let init = null;
    if (!isList && r.eat('punct', '=')) init = parseExpr(r);
    r.skipNl();
    return isList ? {t: 'listdecl', name: nm, scope: 'local', line: c.line} : {t: 'vardecl', name: nm, init, isGlobal: !isPriv && ctx && ctx.inStage, line: c.line};
  }
  if (c.t === 'name' && c.v === 'pass') {
    r.next();
    r.skipNl();
    return {t: 'pass', line: c.line};
  }
  if (c.t !== 'name') {
    throw new PsError(`语句应以名称开始，实际是 ${describe(c)}`, c.line);
  }
  const startLine = c.line;

  // multi-word alias, longest first
  const tryAlias = kind => {
    const save = r.i;
    for (let words = 5; words >= 1; words--) {
      const slice = [];
      let j = r.i;
      let ok = true;
      for (let k = 0; k < words; k++) {
        if (r.t[j] && r.t[j].t === 'name') slice.push(r.t[j].v);
        else { ok = false; break; }
        j++;
      }
      if (!ok) continue;
      const m = matchAlias(kind, slice);
      if (m) { r.i = j; return m; }
      r.i = save;
    }
    return null;
  };

  // Python-style assignment: NAME = expr, or augmented NAME += expr / -= expr / *= expr / /= expr
  const n1 = r.t[r.i + 1];
  const n2 = r.t[r.i + 2];
  if (n1 && n1.t === 'punct' && (n1.v === '=' || n1.v === '+=' || n1.v === '-=' || n1.v === '*=' || n1.v === '/=') && !(n2 && n2.t === 'punct' && n2.v === '=')) {
    const name = r.next().v;
    const assignOp = r.next().v;
    const rhs = parseExpr(r);
    const value = assignOp === '=' ? rhs : {t: 'binop', op: assignOp[0], left: {t: 'ident', v: name, line: startLine}, right: rhs, line: startLine};
    return {t: 'setvar', name, value, line: startLine};
  }
  if (r.t[r.i + 1] && r.t[r.i + 1].t === 'name' && CHANGE_VERBS.test(r.t[r.i + 1].v)) {
    const name = r.next().v;
    const op = r.next().v;
    if (r.t[r.i] && r.t[r.i].t === 'name' && r.cur.v === 'by') r.next();
    const value = parseExpr(r);
    return {t: 'changevar', name, value, negative: NEG_VERBS.test(op), line: startLine};
  }
  // Bare Python-like variable change: change score by 1  ->  handled by data_changevariableby alias too

  // A plain statement alias wins over a c-block alias with the same prefix: e.g.
  // "if on edge bounce" starts with "if" (control_if), but has no colon/body.
  const stFirst = tryAlias('stmt');
  const cb = stFirst ? null : tryAlias('c');
  if (cb) {
    const spec = cb.spec;
    const args = parseCBlockArgs(r, spec);
    r.expect('punct', ':', ':');
    let body = parseBlock(r, ctx);
    let body2 = null;
    let tailIf = null;
    for (;;) {
      const saveI = r.i;
      r.skipNl();
      if (r.is('name') && r.cur.v === 'elif' && (spec.op || cb.key) === 'control_if') {
        r.next();
        const elifArgs = parseCBlockArgs(r, spec);
        r.expect('punct', ':', ':');
        const elifBody = parseBlock(r, ctx);
        const nested = {t: 'cblock', op: 'control_if_else', spec: {...OPS.control_if_else, op: 'control_if_else'}, args: elifArgs, body: elifBody.length ? elifBody : [passMarker(startLine)], body2: null, line: r.cur.line};
        if (!body2) { body2 = [nested]; tailIf = nested; }
        else { tailIf.body2 = [nested]; tailIf = nested; }
        continue;
      }
      if (ELSE_OR_END(r.cur)) {
        r.next();
        r.expect('punct', ':', ':');
        const eb = parseBlock(r, ctx);
        const filled = eb.length ? eb : [passMarker(startLine)];
        if (tailIf) tailIf.body2 = filled;
        else body2 = filled;
        continue;
      }
      r.i = saveI;
      break;
    }
    if (!body.length) body = [passMarker(startLine)];
    const isIf = (spec.op || cb.key) === 'control_if';
    const op = body2 ? (isIf ? 'control_if_else' : (spec.op || cb.key)) : (spec.op || cb.key);
    const realSpec = OPS[op] ? {...OPS[op], op} : spec;
    if (body2 && !isIf && op !== 'control_if_else') {
      // Non-if C block followed by else shouldn't merge bodies as if-else; only control_if uses body2.
      throw new PsError('else 只能跟在 if 后面', startLine);
    }
    const isForever = op === 'control_forever' || cb.key === 'control_forever' || cb.alias === 'forever';
    return {t: 'cblock', op, spec: realSpec, args, body, body2, line: startLine, forever: isForever};
  }

  const st = stFirst || tryAlias('stmt');
  if (st && !(r.is('punct') && r.cur.v === '=')) {
    const spec = st.spec;
    let args;
    if (r.is('punct', '(')) {
      args = parseArgList(r, spec);
    } else {
      args = parseBareArgs(r, spec);
    }
    return {t: 'stmt', op: spec.op || st.key, spec, args, line: startLine};
  }

  // procedure call:  名字 (name)(ARGS)
  if (r.t[r.i + 1] && r.t[r.i + 1].t === 'punct' && r.t[r.i + 1].v === '(') {
    const name = r.next().v;
    const args = [];
    r.next();
    if (!r.is('punct', ')')) {
      do { args.push(parseExpr(r)); } while (r.eat('punct', ','));
    }
    r.expect('punct', ')', ')');
    return {t: 'call', name, args, line: startLine};
  }
  if (r.t[r.i + 1] && r.t[r.i + 1].t === 'punct' && r.t[r.i + 1].v === ':') {
    throw new PsError(`"${r.cur.v}" 不是可用的块名，也不是事件帽子或控制积木`, startLine);
  }

  // bare-word statement already covered; nothing matched
  return null;
}

// Parse Python-style arguments without outer parentheses: stop at ':' for c-blocks, or end of line (nl/dedent/eof).
// Field/menu slots accept bare identifiers or quoted strings; value slots parse full expressions.
function parseCBlockArgs(r, spec) {
  if (r.is('punct', '(')) {
    const args = parseArgList(r, spec);
    if (args.length !== (spec.params || []).length) throw new PsError('参数个数不匹配', r.cur.line);
    return args;
  }
  if (r.is('punct', ':')) return (spec.params || []).map(() => ({t: 'num', v: 0}));
  const params = spec.params || [];
  const out = [];
  for (let i = 0; i < params.length; i++) {
    if (r.is('punct', ':') || r.is('nl') || r.is('dedent') || r.is('eof')) break;
    out.push(parseOneParam(r, params[i]));
    if (!r.eat('punct', ',')) {
      // Without commas, next param starts if not at ':' — expressions naturally consume their operands, so only break on ':'
      if (!r.is('punct', ':')) continue;
      break;
    }
  }
  while (out.length < params.length) out.push({t: 'num', v: 0});
  return out;
}

function parseBareArgs(r, spec) {
  const params = spec.params || [];
  if (!params.length) return [];
  const args = [];
  for (let i = 0; i < params.length; i++) {
    if (r.is('nl') || r.is('dedent') || r.is('eof')) break;
    args.push(parseOneParam(r, params[i]));
    if (i + 1 < params.length) r.eat('punct', ',');
  }
  if (args.length < params.length && !spec.defaultArgs) {
    throw new PsError((spec.en && spec.en[0] || spec.op) + ' 缺少参数（需要 ' + params.length + ' 个，给了 ' + args.length + ' 个）', r.cur.line);
  }
  return args.length ? args : (spec.defaultArgs || []);
}

function parseOneParam(r, param) {
  const ptype = String((param && param[1]) || '');
  const isField = param && String(param[0] || '').startsWith('@');
  const quotedMenu = ptype.startsWith('menu:') && MENU_SHADOW[ptype.slice(5)] && MENU_SHADOW[ptype.slice(5)].quoted;
  if (isField || (ptype.startsWith('menu:') && !quotedMenu)) {
    if (r.is('name')) {
      // A multi-word menu value? Try reading up to comma / next param boundary is tricky; keep single word unless quoted.
      return {t: 'name', v: r.next().v};
    }
    if (r.is('str')) return {t: 'name', v: r.next().v};
  }
  const a = parseExpr(r);
  if (isField && a.t === 'str' && !(quotedMenu)) return {t: 'name', v: a.v};
  if (isField && a.t === 'str') return a; // quoted menu (costume/sound/broadcast) accepts str via nameOf
  if (isField && a.t === 'ident') return {t: 'name', v: a.v};
  return a;
}

function parseArgList(r, spec) {
  if (!r.is('punct', '(')) {
    if (spec.infix) return [];
    // allow "repeat" without parens: no args
    return [];
  }
  r.next();
  const args = [];
  if (!r.is('punct', ')')) {
    do {
      args.push(parseExpr(r));
    } while (r.eat('punct', ','));
  }
  r.expect('punct', ')', ')');
  return args;
}

/* --------------------------- expression parser --------------------------- */



function parseExpr(r) {
  return parseOr(r);
}
function parseOr(r) {
  let left = parseAnd(r);
  while (r.is('name') && r.cur.v === 'or') {
    r.next();
    left = {t: 'binop', op: 'or', left, right: parseAnd(r), line: r.cur.line};
  }
  return left;
}
function parseAnd(r) {
  let left = parseCmp(r);
  while (r.is('name') && r.cur.v === 'and') {
    r.next();
    left = {t: 'binop', op: 'and', left, right: parseCmp(r), line: r.cur.line};
  }
  return left;
}
function parseCmp(r) {
  let left = parseAdd(r);
  for (;;) {
    if (r.is('name') && r.cur.v === 'in') {
      r.next();
      const right = parseAdd(r);
      left = {t: 'rep', name: 'contains', key: 'operator_contains', spec: OPS.operator_contains, args: [left, right], line: r.cur.line};
      continue;
    }
    if (r.is('punct') && ['<', '>', '=', '==', '!=', '<=', '>='].includes(r.cur.v)) {
      const rawOp = r.next().v;
      const op = rawOp === '=' ? '==' : rawOp;
      left = {t: 'binop', op, left, right: parseAdd(r), line: r.cur.line};
      if ((r.is('punct') && ['<', '>', '=', '==', '!=', '<=', '>='].includes(r.cur.v)) || (r.is('name') && r.cur.v === 'in')) {
        throw new PsError('不支持链式比较，请用 and 连接两个比较', r.cur.line);
      }
      continue;
    }
    break;
  }
  return left;
}
function parseAdd(r) {
  let left = parseMul(r);
  while (r.is('punct') && (r.cur.v === '+' || r.cur.v === '-')) {
    const op = r.next().v;
    left = {t: 'binop', op, left, right: parseMul(r)};
  }
  return left;
}
function parseMul(r) {
  let left = parseUnary(r);
  while (r.is('punct') && (r.cur.v === '*' || r.cur.v === '/' || r.cur.v === '%')) {
    const op = r.next().v;
    left = {t: 'binop', op, left, right: parseUnary(r)};
  }
  return left;
}
function parseUnary(r) {
  if (r.is('name') && r.cur.v === 'not') {
    r.next();
    return {t: 'not', operand: parseUnary(r)};
  }
  if (r.is('punct', '-')) {
    r.next();
    const inner = parseUnary(r);
    if (inner.t === 'num') return {t: 'num', v: -inner.v};
    return {t: 'binop', op: '-', left: {t: 'num', v: 0}, right: inner};
  }
  return parsePrimary(r);
}

const NO_ARG_REPORTERS = new Set(['timer', 'answer', 'mouse down', 'size', 'direction', 'x position', 'y position', 'mouse x', 'mouse y', 'loudness', 'username', 'volume', 'counter', 'tempo']);

// Longest-alias match from the current position; mergeNum allows the first word to be a digit
// glued to a word (e.g. 2000年以来的天数 / days since 2000). On a failed match the read position
// is restored and the caller continues with ordinary tokens.
function tryReporter(r, mergeNum) {
  const save = r.i;
  const line = r.t[save].line;
  for (let words = 4; words >= 1; words--) {
    const slice = [];
    let j = save;
    let ok = true;
    for (let k = 0; k < words; k++) {
      const a = r.t[j];
      if (a && a.t === 'name') { slice.push(a.v); j++; continue; }
      const b = r.t[j + 1];
      if (k === 0 && mergeNum && a && a.t === 'num' && b && b.t === 'name') {
        slice.push(String(a.v) + b.v); j += 2; continue;
      }
      // Trailing numeric word of an English alias such as `days since 2000` (2000 lexes as num).
      const prev = r.t[j - 1];
      if (mergeNum && a && a.t === 'num' && slice.length >= 1) {
        slice.push(' ' + String(a.v)); j++; continue;
      }
      void prev;
      ok = false; break;
    }
    if (!ok) continue;
    const m = matchAlias('rep', slice);
    if (!m) continue;
    const after = r.t[j];
    const wantsArgs = (m.spec.params || []).length > 0;
    if (after && after.t === 'punct' && after.v === '(') {
      const args = [];
      r.i = j + 1;
      if (!r.is('punct', ')')) {
        do { args.push(parseExpr(r)); } while (r.eat('punct', ','));
      }
      r.expect('punct', ')', ')');
      return {t: 'rep', name: m.alias, key: m.key, spec: m.spec, args, line};
    }
    if (wantsArgs && !NO_ARG_REPORTERS.has(m.alias)) continue; // looks more like a bare variable
    r.i = j;
    return {t: 'rep', name: m.alias, key: m.key, spec: m.spec, args: [], line};
  }
  r.i = save;
  return null;
}

function parsePrimary(r) {
  const c = r.cur;
  if (c.t === 'num') {
    // Some Scratch labels start with a digit ("2000 年以来的天数" / days since 2000); the lexer splits them into num + name, so try to stitch them back together first.
    const nxt = r.t[r.i + 1];
    if (nxt && nxt.t === 'name') {
      const rep = tryReporter(r, true);
      if (rep) return rep;
    }
    r.next();
    return {t: 'num', v: c.v, line: c.line};
  }
  if (c.t === 'str') { r.next(); return {t: 'str', v: c.v, line: c.line}; }
  if (r.eat('punct', '(')) {
    const e = parseExpr(r);
    r.expect('punct', ')', ')');
    return e;
  }
  if (c.t === 'name') {
    if (c.v === 'True' || c.v === 'true') { r.next(); return {t: 'bool', v: true, line: c.line}; }
    if (c.v === 'False' || c.v === 'false') { r.next(); return {t: 'bool', v: false, line: c.line}; }
    const rep = tryReporter(r, true);
    if (rep) return rep;
    r.next();
    return {t: 'ident', v: c.v, line: c.line};
  }
  throw new PsError(`表达式位置不对，遇到 ${describe(c)}`, c.line);
}

/* ------------------------------- emitter ------------------------------- */

const PRIMITIVE = {num: 4, str: 10, color: 9, varv: 12, listv: 13, bcast: 11};

class TargetBuilder {
  constructor(decl, ctx) {
    this.decl = decl;
    this.ctx = ctx;
    this.blocks = {};
    this.variables = {};
    this.lists = {};
    this.broadcasts = {};
    this.procs = {};
    this.seq = 0;
    this.x = 80 + ctx.index * 420;
    this.y = 60;
  }
  addBlock(op, {inputs = {}, fields = {}, parent = null, topLevel = false, shadow = false, mutation = null, line = 0, key = ''}) {
    const id = makeId(`${this.decl.name}|${op}|${key}|${this.seq++}`);
    const b = {
      opcode: op,
      next: null,
      parent: topLevel ? null : parent,
      inputs,
      fields,
      shadow
    };
    if (topLevel) {
      b.topLevel = true;
      b.x = this.x;
      b.y = this.y;
      this.y += scriptHeight(op, inputs, this);
    } else {
      b.topLevel = false;
    }
    if (mutation) b.mutation = mutation;
    this.blocks[id] = b;
    this.ctx.stats[op] = (this.ctx.stats[op] || 0) + 1;
    const ext = extensionFor(op);
    if (ext) this.ctx.extensions.add(ext);
    return id;
  }
}

function scriptHeight() {
  return 400;
}

function extensionFor(op) {
  const ext = EXTENSION_FOR_OPCODE(op);
  return ext ? ext.id : null;
}

function catalogOf(op) {
  return GEN[op] || EXT[op] || null;
}

class Compiler {
  constructor(doc, opts = {}) {
    this.doc = doc;
    this.opts = opts;
    this.stats = {};
    this.extensions = new Set();
    this.warnings = [];
    this.errors = [];
    this.builders = [];
    this.globals = {};
    this.monitors = new Map();
    this.noOpWarned = new Set();
    this.scriptSeq = 0;
    this.seq = 0;
  }

  run() {
    const problems = verifyCatalog();
    if (problems.length) throw new PsError('catalog 自检失败:\n  ' + problems.join('\n  '));
    const ctx = {index: 0, stats: this.stats, extensions: this.extensions, warnings: this.warnings};
    // Scratch requires targets[0] to be the stage, and it is the owner of globals/broadcasts.
    const decls = this.doc.targets;
    const stageAt = decls.findIndex(t => t.isStage);
    if (decls.filter(t => t.isStage).length > 1) throw new PsError(`只能有一个舞台`);
    if (stageAt > 0) decls.unshift(decls.splice(stageAt, 1)[0]);
    else if (stageAt < 0) decls.unshift({name: 'Stage', isStage: true, items: []});
    for (const decl of this.doc.targets) {
      ctx.index++;
      const tb = new TargetBuilder(decl, ctx);
      this.builders.push(tb);
      tb.decl = decl;
      tb.builder = tb;
      // declare data first so later scripts can reference them.
      // Scratch stores "for all sprites" data on the stage; 私有/局部 stays in the sprite.
      for (const it of decl.items) {
        if (it.t === 'var') this.declareVar(tb, it.name, it.init, it.scope !== 'local', it.line);
        if (it.t === 'list') this.declareList(tb, it.name, it.scope === 'local');
        if (it.t === 'proc') {
          const pid = makeVarId(`${decl.name}:proc:${it.name}`);
          const argIds = it.params.map((p, i) => makeVarId(`${decl.name}:proc:${it.name}:a${i}`));
          const argByName = {};
          it.params.forEach((p, i) => { argByName[p.name] = {name: p.name, type: p.type, id: argIds[i]}; });
          const proccode = `${it.name}${it.params.map(p => ' ' + (p.type === 'bool' ? '%b' : p.type === 'str' ? '%s' : '%n')).join('')}`;
          tb.procs[it.name] = {name: it.name, params: it.params, warp: it.warp, body: it.body, line: it.line, id: pid, argIds, argByName, proccode};
        }
      }
      if (ctx.index === 1) {
        for (const g of this.doc.globals) this.declareVar(this.builders[0], g.name, g.init, true, g.line);
      }
    }
    // second pass: emit scripts
    for (let i = 0; i < this.doc.targets.length; i++) {
      const decl = this.doc.targets[i];
      const tb = this.builders[i];
      this.scopeTarget = tb;
      this.scopeDecl = decl;
      for (const it of decl.items) {
        // One id per top-level script: 显示变量/隐藏变量 use it to keep the first script's
        // decision as the monitor's initial visibility (see registerMonitor).
        this.scriptSeq++;
        if (it.t === 'hat') this.emitHat(tb, it);
        if (it.t === 'proc') this.emitProc(tb, it);
      }
    }
    return this.finish();
  }

  declareVar(tb, name, init, isGlobal, line) {
    const owner = isGlobal ? this.builders[0] : tb;
    const key = `${owner.decl.name}:${name}`;
    if (owner.variables[name]) {
      this.warnings.push(new PsError(`变量 "${name}" 重复声明`, line).message);
      return;
    }
    const id = makeVarId(key);
    owner.variables[name] = [id, name, isGlobal];
    this.globals[name] = {target: owner.decl.name, id, name};
    if (init && init.t) {
      owner.pendingInit = owner.pendingInit || [];
      owner.pendingInit.push({name, init, line, via: tb});
    }
  }
  declareList(tb, name, isLocal) {
    const owner = isLocal ? tb : this.builders[0];
    if (owner.lists[name]) {
      this.warnings.push(new PsError(`列表 "${name}" 重复声明`, 0).message);
      return;
    }
    const id = makeVarId(`${owner.decl.name}:${name}`);
    owner.lists[name] = [id, name, []];
  }
  findList(name) {
    const tb = this.scopeTarget;
    return (tb && tb.lists[name]) || this.builders[0].lists[name] || null;
  }

  resolveVar(name) {
    const tb = this.scopeTarget;
    if (tb.variables[name]) return tb.variables[name];
    const stage = this.builders[0];
    if (stage.variables[name]) return stage.variables[name];
    for (const b of this.builders) if (b.lists[name]) return b.lists[name];
    if (tb.lists[name]) return tb.lists[name];
    if (stage.lists[name]) return stage.lists[name];
    return null;
  }

  // Which target owns this variable record — a monitor for a 私有 variable must carry its spriteName.
  ownerOf(record) {
    for (const b of this.builders) {
      for (const v of Object.values(b.variables)) if (v === record) return b;
    }
    return this.builders[0];
  }

  // 显示变量/隐藏变量 are ordinary one-slot blocks; everything after the variable name is
  // watcher metadata (mode, position, slider range) that belongs in project.monitors[], not in
  // the block. Extra args are consumed here strictly: an unused arg would be a silent drop.
  registerMonitor(tb, op, it, line) {
    const showing = op === 'data_showvariable';
    const args = it.args || [];
    const [name, id] = this.fieldValue(tb, ['@VARIABLE', 'var'], 'VARIABLE', args[0], line);
    const owner = this.ownerOf(this.resolveVar(name));
    const known = this.monitors.get(id);
    const rec = known || {
      id,
      mode: 'default',
      opcode: 'data_variable',
      params: {VARIABLE: name},
      spriteName: owner.decl.isStage ? null : owner.decl.name,
      value: initValue(owner, name),
      width: 0,
      height: 0,
      x: null,
      y: null,
      visible: true,
      sliderMin: 0,
      sliderMax: 100,
      isDiscrete: true,
      script: this.scriptSeq
    };
    const rest = args.slice(1);
    if (rest.length) {
      if (rest[0].t !== 'str') throw new PsError(`监视器模式要写成引号字符串`, line);
      const mode = MONITOR_MODE[String(rest[0].v)];
      if (!mode) throw new PsError(`未知监视器模式 "${rest[0].v}"`, line);
      rec.mode = mode;
      const nums = rest.slice(1);
      if (nums.length) {
        if (nums.length !== 2) throw new PsError(`监视器的数字参数要成对给出（位置 x y，或滑杆的 最小 最大）`, line);
        const [a, b] = nums.map(n => {
          if (n.t !== 'num') throw new PsError(`监视器的数字参数处需要数字`, line);
          return n.v;
        });
        if (mode === 'slider') { rec.sliderMin = a; rec.sliderMax = b; } else { rec.x = a; rec.y = b; }
      }
    }
    // 监视器的初始可见性由"第一个碰它的脚本"决定（同一脚本内后写的算数）：
    // 后面的脚本里的 显示/隐藏 是运行时行为，不该改写工程打开时的 HUD 状态。
    if (rec.script === this.scriptSeq) rec.visible = showing;
    this.monitors.set(id, rec);
  }

  // Once per opcode: a block used inside a loop is still one dead block, not N.
  warnNoOp(spec, line) {
    const name = (spec.en && spec.en[0]) || spec.zh[0] || spec.op;
    if (this.noOpWarned.has(name)) return;
    this.noOpWarned.add(name);
    this.warnings.push(new PsError(`"${name}" 是 Scratch 2 遗留的空操作积木：块会正常导出，运行时什么都不做`, line).message);
  }

  emitHat(tb, it) {
    const fields = {};
    const inputs = {};
    const params = it.spec.params || [];
    params.forEach((p, i) => {
      const isField = p[0].startsWith('@');
      const fname = isField ? p[0].slice(1) : p[0];
      const arg = it.args ? it.args[i] : null;
      if (isField) fields[fname] = this.fieldValue(tb, p, fname, arg, it.line);
      else inputs[fname] = this.emitSlot(tb, p, arg, null, it.line);
    });
    const id = tb.addBlock(it.op, {inputs, fields, topLevel: true, key: 'hat' + it.line, line: it.line});
    this.linkChildren(tb, id, inputs);
    const first = this.emitSeq(tb, it.body, id, {});
    tb.blocks[id].next = first;
  }

  fieldValue(tb, p, fname, arg, line) {
    const raw = nameOf(arg);
    if (raw === null) throw new PsError(`字段 ${fname} 需要名称或文本`, line);
    if (p[1] === 'broadcast') return [raw, this.ensureBroadcast(tb, raw)];
    if (p[1] === 'var') {
      const v = this.resolveVar(raw);
      if (!v) throw new PsError(`未声明的变量 "${raw}"`, line);
      return [v[1], v[0]];
    }
    if (p[1] === 'list') {
      const l = tb.lists[raw] || this.builders[0].lists[raw];
      if (!l) throw new PsError(`未声明的列表 "${raw}"`, line);
      return [l[1], l[0]];
    }
    if (String(p[1]).startsWith('menu:')) {
      const menuKind = String(p[1]).slice(5);
      const menu = MENU_SHADOW[menuKind];
      if (menu && menu.field !== fname && !menu.isField) throw new PsError(`菜单字段名不匹配: ${fname} vs ${menu.field}`, line);
      return [menuValue(menuKind, raw, fname, line)];
    }
    const map = FIELD_MENUS[p[1]];
    return [map ? map[raw] ?? raw : raw];
  }

  ensureBroadcast(tb, name) {
    const stage = this.builders[0];
    for (const b of this.builders) {
      for (const [id, nm] of Object.entries(b.broadcasts)) if (nm === name) return id;
    }
    const id = makeVarId('bc:' + name);
    stage.broadcasts[id] = name;
    return id;
  }

  emitProc(tb, it) {
    const proc = tb.procs[it.name];
    // mutation.warp is the string 'true'/'false': the sequencer JSON.parse()s it.
    const warp = it.warp ? 'true' : 'false';
    const argIds = proc.params.map((p, i) => makeVarId(`${tb.decl.name}:proc:${it.name}:a${i}`));
    proc.argIds = argIds;
    proc.argByName = {};
    proc.params.forEach((p, i) => { proc.argByName[p.name] = {name: p.name, type: p.type, id: argIds[i]}; });
    proc.proccode = `${it.name}${proc.params.map(p => ' ' + (p.type === 'bool' ? '%b' : p.type === 'str' ? '%s' : '%n')).join('')}`;
    const protoInputs = {};
    // prototype block, then definition hat, then body
    const protoId = tb.addBlock('procedures_prototype', {
      shadow: true,
      key: 'proto:' + it.name,
      mutation: {
        tagName: 'mutation',
        children: [],
        proccode: proc.proccode,
        argumentnames: JSON.stringify(proc.params.map(p => p.name)),
        argumentids: JSON.stringify(argIds),
        argumentdefaults: JSON.stringify(proc.params.map(() => '')),
        warp
      }
    });
    tb.blocks[protoId].topLevel = false;
    const defId = tb.addBlock('procedures_definition', {
      inputs: {custom_block: [1, protoId]},
      topLevel: true,
      key: 'def:' + it.name,
      mutation: {
        tagName: 'mutation',
        children: [],
        proccode: proc.proccode,
        argumentnames: JSON.stringify(proc.params.map(p => p.name)),
        argumentids: JSON.stringify(argIds),
        argumentdefaults: JSON.stringify(proc.params.map(() => '')),
        warp
      }
    });
    tb.blocks[protoId].parent = defId;
    proc.defId = defId;
    const scope = {proc, argIds};
    const first = this.emitSeq(tb, it.body, defId, scope);
    tb.blocks[defId].next = first;
  }

  emitSeq(tb, list, consumerId, scope) {
    let first = null;
    let prev = null;
    let afterCap = false;
    for (const it of list) {
      const id = this.emitOne(tb, it, scope);
      if (id === null) continue;
      const b = tb.blocks[id];
      if (prev) {
        // Blockly parents a statement to the block above it, so a stack hangs off
        // its predecessor and only its head points at the hat / C-block.
        tb.blocks[prev].next = id;
        b.parent = prev;
        b.topLevel = false;
        delete b.x;
        delete b.y;
      } else if (!afterCap) {
        b.parent = consumerId;
        b.topLevel = false;
        delete b.x;
        delete b.y;
        if (first === null) first = id;
      } else {
        // A cap block (永远/停止/删除克隆体) ends the stack; Scratch starts a new
        // script for whatever follows it, so the leftovers need their own position.
        b.topLevel = true;
        b.parent = null;
        b.x = tb.x;
        b.y = tb.y;
        tb.y += scriptHeight(b.opcode);
      }
      prev = id;
      if (isCap(b)) {
        prev = null;
        afterCap = true;
      }
    }
    return first;
  }

  emitOne(tb, it, scope) {
    const line = it.line || 0;
    const proc = scope && scope.proc || null;
    switch (it.t) {
      case 'vardecl': {
        const isGlobal = !!it.isGlobal;
        this.declareVar(tb, it.name, null, isGlobal, line);
        const owner = isGlobal ? this.builders[0] : tb;
        const v = owner.variables[it.name];
        if (!it.init) return {t: 'pass_emit'} && (() => {
          const wid = tb.addBlock('control_wait', {inputs: {DURATION: [1, [PRIMITIVE.num, 0]]}, key: 'var' + line + '_' + (this.passSeq = (this.passSeq || 0) + 1), line});
          return this.linkChildren(tb, wid, tb.blocks[wid].inputs);
        })();
        const valPayload = this.emitSlot(tb, ['VALUE', 'any'], it.init, proc, line);
        const id = tb.addBlock('data_setvariableto', {
          fields: {VARIABLE: [v[1], v[0]]},
          inputs: {VALUE: valPayload},
          key: 'varinit' + line + '_' + it.name, line
        });
        return this.linkChildren(tb, id, tb.blocks[id].inputs);
      }
      case 'listdecl': {
        this.declareList(tb, it.name, true);
        const wid = tb.addBlock('control_wait', {inputs: {DURATION: [1, [PRIMITIVE.num, 0]]}, key: 'ldecl' + line + '_' + it.name, line});
        return this.linkChildren(tb, wid, tb.blocks[wid].inputs);
      }
      case 'pass': {
        // Python pass: a harmless 0-second wait keeps the Scratch script chain well-formed.
        const id = tb.addBlock('control_wait', {inputs: {DURATION: [1, [PRIMITIVE.num, 0]]}, key: 'pass' + line + '_' + (this.passSeq = (this.passSeq || 0) + 1), line});
        return this.linkChildren(tb, id, tb.blocks[id].inputs);
      }
      case 'setvar': {
        let v = this.resolveVar(it.name);
        if (!v) {
          // Python-like convenience: assigning an undeclared name declares a variable.
          // Sprite scripts get a sprite-local variable; the stage gets a global one.
          const tbTarget = tb;
          const isGlobal = tbTarget.decl.isStage;
          this.declareVar(tbTarget, it.name, null, isGlobal, line);
          const owner = isGlobal ? this.builders[0] : tbTarget;
          v = owner.variables[it.name];
        }
        if (this.findList(it.name)) throw new PsError(`"${it.name}" 是列表，请用列表积木`, line);
        const id = tb.addBlock('data_setvariableto', {
          fields: {VARIABLE: [v[1], v[0]]},
          inputs: {VALUE: this.emitSlot(tb, ['VALUE', 'any'], it.value, proc, line)},
          key: 'set' + line,
          line
        });
        return this.linkChildren(tb, id, tb.blocks[id].inputs);
      }
      case 'changevar': {
        const v = this.resolveVar(it.name);
        if (!v) throw new PsError(`未声明的变量 "${it.name}"`, line);
        let payload = this.emitSlot(tb, ['VALUE', 'num'], it.value, proc, line);
        if (it.negative) {
          const negId = tb.addBlock('operator_subtract', {
            inputs: {NUM1: [1, [PRIMITIVE.num, 0]], NUM2: payload},
            key: 'neg' + line, line
          });
          this.linkChildren(tb, negId, tb.blocks[negId].inputs);
          payload = [2, negId];
        }
        const id = tb.addBlock('data_changevariableby', {
          fields: {VARIABLE: [v[1], v[0]]},
          inputs: {VALUE: payload},
          key: 'chg' + line, line
        });
        return this.linkChildren(tb, id, tb.blocks[id].inputs);
      }
      case 'stmt':
      case 'cblock':
      case 'call':
        return this.emitCall(tb, it, scope, line);
      default:
        throw new PsError(`内部错误: 未知语句类型 ${it.t}`, line);
    }
  }

  emitCall(tb, it, scope, line) {
    if (it.t === 'call') {
      const proc = this.findProc(tb, it.name);
      if (!proc) throw new PsError(`未定义的自定义块 "${it.name}"`, line);
      return this.emitProcCall(tb, proc, it.args, scope, line);
    }
    const op = it.op;
    const spec = it.spec;
    const proc = scope && scope.proc || null;
    const params = (spec.params || []);
    if (op === 'data_showvariable' || op === 'data_hidevariable') this.registerMonitor(tb, op, it, line);
    if (spec.noOp) this.warnNoOp(spec, line);
    const inputs = {};
    const fields = {};
    let positional = 0;
    for (const p of params) {
      if (p[0].startsWith('@')) {
        const fname = p[0].slice(1);
        fields[fname] = this.fieldValue(tb, p, fname, it.args[positional], line);
        positional++;
        continue;
      }
      const arg = it.args[positional];
      if (arg === undefined && !spec.cblock && p[1] !== 'stop') {
        // missing argument tolerated only for zero-arity menu slots handled above
      }
      inputs[p[0]] = this.emitSlot(tb, p, arg, proc, line);
      positional++;
    }
    if (spec.sub) {
      const first = it.body ? this.emitSeq(tb, it.body, null, scope) : null;
      if (first) inputs[spec.sub] = [2, first];
    }
    if (it.body2) {
      const first2 = this.emitSeq(tb, it.body2, null, scope);
      if (first2) inputs.SUBSTACK2 = [2, first2];
    }
    const id = tb.addBlock(op, {inputs, fields, key: op + line, line});
    return this.linkChildren(tb, id, inputs);
  }

  // Point every block plugged into `inputs` back at its consumer.
  linkChildren(tb, id, inputs) {
    for (const slot of Object.values(inputs || {})) {
      if (slot && typeof slot[1] === 'string') this.reparent(tb, slot[1], id);
    }
    return id;
  }

  reparent(tb, id, parent) {    const b = tb.blocks[id];
    if (!b) return;
    b.parent = parent;
    if (b.topLevel) {
      b.topLevel = false;
      delete b.x;
      delete b.y;
    }
  }

  findProc(tb, name) {
    return tb.procs[name] || this.builders[0].procs[name] || null;
  }

  emitProcCall(tb, proc, args, scope, line) {
    if (args.length !== proc.params.length) throw new PsError(`"${proc.name}" 需要 ${proc.params.length} 个参数，实际 ${args.length}`, line);
    const inputs = {};
    // Argument expressions belong to the CALLER's scope: if we resolved them with the callee's
    // proc, a caller variable whose name matches one of the callee's parameters would silently
    // turn into that parameter (e.g. `引爆一颗(扫描)` forwarding 扫描 into itself).
    const callerProc = scope && scope.proc || null;
    proc.argIds.forEach((aid, i) => {
      inputs[aid] = this.emitSlot(tb, ['arg', proc.params[i].type], args[i], callerProc, line);
    });
    const id = tb.addBlock('procedures_call', {
      inputs,
      key: 'call:' + proc.name + line,
      line,
      mutation: {
        tagName: 'mutation',
        children: [],
        proccode: proc.proccode,
        argumentids: JSON.stringify(proc.argIds)
      }
    });
    for (const aid of Object.keys(inputs)) {
      const slot = inputs[aid];
      if (slot && typeof slot[1] === 'string') this.reparent(tb, slot[1], id);
    }
    return id;
  }
  // Build one serialized input slot from a slot spec + parsed arg.
  // Names the editor would show in the costume/sound menus: the file name without extension.
  mediaNames(tb, kind) {
    const names = [];
    for (const it of tb.decl.items) {
      if (it.t !== 'asset') continue;
      if ((it.kind === 'backdrop' ? 'costume' : it.kind) !== kind) continue;
      for (const f of it.files) names.push(String(f.path).split(/[\\/]/).pop().replace(/\.[^.]+$/, ''));
    }
    return names;
  }

  checkMediaName(tb, kind, value, line) {
    // Labels stay in Simplified Chinese (the message-template baseline); translation happens at the PsError exit.
    const label = kind === 'sound' ? '声音' : '造型';
    const names = this.mediaNames(tb, kind);
    if (names.length) {
      if (!names.includes(value)) {
        throw new PsError(`${label} "${value}" 没有被 ${label} 语句导入，可选：${[...new Set(names)].join('、')}`, line);
      }
      return;
    }
    const placeholder = kind === 'costume' ? placeholderCostume(tb.decl.isStage, getLang()) : null;
    if (kind === 'costume' && value === placeholder) return;
    // Not importing the asset is not an error (a bare index may be intended), but the project really has no such name; a reminder beats staying silent.
    this.warnings.push(new PsError(kind === 'sound'
      ? `${tb.decl.name} 没有用 声音 导入素材，"${value}" 放不出来`
      : `${tb.decl.name} 没有用 造型 导入素材，工程里只有占位造型 ${placeholder}，没有 "${value}"`, line).message);
  }

  emitSlot(tb, [ /* name */ slotName, type], arg, proc, line) {
    const def = defaultSlotFor(type);
    if (arg === undefined || arg === null) return def;
    // name-valued slots (var/list/broadcast) come as {t:'name'} or quoted strings
    if (type === 'var' || type === 'list' || type === 'broadcast') {
      const raw = nameOf(arg);
      if (raw === null) throw new PsError(`${slotName} 处应为名称`, line);
      if (type === 'list') {
        const l = tb.lists[raw] || this.builders[0].lists[raw];
        if (!l) throw new PsError(`未声明的列表 "${raw}"`, line);
        return [1, [PRIMITIVE.listv, l[1], l[0]]];
      }
      if (type === 'broadcast') return [1, [PRIMITIVE.bcast, raw, this.ensureBroadcast(tb, raw)]];
      const v = this.resolveVar(raw);
      if (!v) throw new PsError(`未声明的变量 "${raw}"`, line);
      return [1, [PRIMITIVE.varv, v[1], v[0]]];
    }
    // Costume/sound/backdrop menus hold plain names: an unknown name compiles fine and then
    // silently matches nothing at run time, so compare it with what this target imports.
    if (slotName === 'COSTUME' || slotName === 'SOUND_MENU' || slotName === 'BACKDROP') {
      if (arg.t === 'str') {
        this.checkMediaName(tb, slotName === 'SOUND_MENU' ? 'sound' : 'costume', String(arg.v), line);
      }
    }
    if (type.startsWith('menu:')) {
      const menuKind = type.slice(5);
      const menu = MENU_SHADOW[menuKind];
      const raw = nameOf(arg);
      // 造型/背景/声音 (costume/backdrop/sound) menu options are file names; only the quoted
      // name belongs in the dropdown, while bare words (variables) and reporters are emitted as
      // ordinary expressions (the Scratch runtime accepts numbers too). Other menus (including
      // strict extension menus) have no expression form, so an unresolved option name is an error.
      const asExpr = menu.quoted ? arg.t !== 'str' : raw === null && !menu.strict;
      if (!asExpr) {
        const value = menuValue(menuKind, raw, slotName, line);
        // Menus whose shadow opcode has no definition in the sources we scanned are
        // emitted as a plain text input; the VM resolves args.<NAME> the same way.
        if (menu.isField || !menu.block) return [1, [PRIMITIVE.str, value]];
        // A broadcast menu field is [名字 (name), broadcast id], and the id must be registered in
        // stage.broadcasts for the editor to treat the message as pre-existing.
        const fieldValue = menuKind === 'broadcast' ? [value, this.ensureBroadcast(tb, value)] : [value];
        const shadowId = tb.addBlock(menu.block, {fields: {[menu.field]: fieldValue}, key: 'menu:' + menuKind + raw + line, line, shadow: true});
        return [1, shadowId];
      }
    }
    if (type === 'color' && arg.t === 'str') {
      const v = String(arg.v);
      if (!/^#[0-9a-fA-F]{6}$/.test(v)) throw new PsError(`${slotName} 处颜色需为 #RRGGBB 形式，实际 "${v}"`, line);
      return [1, [PRIMITIVE.color, v]];
    }
    const {payload, inferred} = this.emitExpr(tb, arg, proc, line);
    checkSlotType(slotName, type, inferred, line);
    if (payload === null) return def;
    if (Array.isArray(payload)) return [1, payload];
    return [2, payload];
  }

  emitExpr(tb, ast, proc, line) {
    switch (ast.t) {
      case 'num': return {payload: [PRIMITIVE.num, ast.v], inferred: 'num'};
      case 'bool': {
        const id = tb.addBlock('operator_equals', {
          inputs: {OPERAND1: [1, [PRIMITIVE.num, 1]], OPERAND2: [1, [PRIMITIVE.num, ast.v ? 1 : 0]]},
          key: 'bool' + line + (ast.v ? 'T' : 'F'), line
        });
        return {payload: id, inferred: 'bool'};
      }
      case 'str': return {payload: [PRIMITIVE.str, ast.v], inferred: 'str'};
      case 'not': {
        const {payload, inferred} = this.emitExpr(tb, ast.operand, proc, line);
        checkSlotType('OPERAND', 'bool', inferred, line);
        const id = tb.addBlock('operator_not', {
          inputs: {OPERAND: Array.isArray(payload) ? [1, payload] : [2, payload]},
          key: 'not' + line, line
        });
        if (typeof payload === 'string') this.reparent(tb, payload, id);
        return {payload: id, inferred: 'bool'};
      }
      case 'binop': {
        const info = INFIX_OPS[ast.op];
        if (!info) throw new PsError(`不支持的运算符 ${ast.op}`, line);
        const L = this.emitExpr(tb, ast.left, proc, line);
        const R = this.emitExpr(tb, ast.right, proc, line);
        const cat = catalogOf(info.op) || GEN.operator_add;
        const names = (cat && cat.inputs || []).filter(i => !i.stmt && i.name).map(i => i.name);
        if (info.op === 'operator_and' || info.op === 'operator_or') {
          checkSlotType(names[0], 'bool', L.inferred, line);
          checkSlotType(names[1], 'bool', R.inferred, line);
        }
        const inputs = {};
        names.slice(0, 2).forEach((n, i) => {
          const p = i === 0 ? L.payload : R.payload;
          inputs[n] = p === null ? defaultSlotFor('any') : Array.isArray(p) ? [1, p] : [2, p];
          if (typeof p === 'string') this.reparent(tb, p, 'pending');
        });
        const id = tb.addBlock(info.op, {inputs, key: 'bin' + line, line});
        for (const n of Object.keys(inputs)) {
          const slot = inputs[n];
          if (slot && typeof slot[1] === 'string' && slot[1] !== 'pending') this.reparent(tb, slot[1], id);
        }
        if (info.negate) {
          const nid = tb.addBlock('operator_not', {inputs: {OPERAND: [2, id]}, key: 'negwrap' + line, line});
          this.reparent(tb, id, nid);
          return {payload: nid, inferred: 'bool'};
        }
        return {payload: id, inferred: info.out};
      }
      case 'rep': {
        const spec = ast.spec;
        const op = spec.op || ast.key;
        if (spec.noOp) this.warnNoOp(spec, line);
        const params = spec.params || [];
        const inputs = {};
        const fields = {};
        params.forEach((p, i) => {
          const arg = ast.args[i];
          if (p[0].startsWith('@')) {
            const fname = p[0].slice(1);
            // Fields always go through fieldValue: variables/lists need their id and menus need
            // the value from the sources; copying a shortcut here would emit 列表长度(...)
            // (length of list) as an id-less shape like ["队列"] (["queue"]).
            fields[fname] = this.fieldValue(tb, p, fname, arg, line);
            return;
          }
          const slot = this.emitSlot(tb, p, arg, proc, line);
          inputs[p[0]] = slot;
        });
        if (op === 'procedures_call' || op === 'procedures_callreturn') throw new PsError(`自定义块只能作为语句调用`, line);
        const id = tb.addBlock(op, {inputs, fields, key: 'rep' + line, line});
        for (const n of Object.keys(inputs)) {
          const slot = inputs[n];
          if (slot && typeof slot[1] === 'string') this.reparent(tb, slot[1], id);
        }
        return {payload: id, inferred: spec.out || 'any'};
      }
      case 'ident': {
        if (proc && proc.argByName[ast.v]) {
          const p = proc.argByName[ast.v];
          const id = tb.addBlock(p.type === 'bool' ? 'argument_reporter_boolean' : 'argument_reporter_string_number', {
            fields: {VALUE: [p.name, p.id]},
            key: 'arg:' + p.name + line, line
          });
          return {payload: id, inferred: p.type === 'bool' ? 'bool' : 'any'};
        }
        const v = this.resolveVar(ast.v);
        if (v) {
          const isList = !!(tb.lists[ast.v] || this.builders[0].lists[ast.v]);
          if (isList) return {payload: [PRIMITIVE.listv, v[1], v[0]], inferred: 'str'};
          return {payload: [PRIMITIVE.varv, v[1], v[0]], inferred: 'any'};
        }
        if (/^计时器$|^計時器$|^timer$|^タイマー$/i.test(ast.v)) return this.emitExpr(tb, {t: 'rep', name: '计时器', key: 'sensing_timer', spec: OPS.sensing_timer, args: []}, proc, line);
        throw new PsError(`未声明的变量 "${ast.v}"`, line);
      }
      default:
        throw new PsError(`内部错误：未知表达式 ${ast.t}`, line || ast.v);
    }
  }

  finish() {
    const targets = [];
    const stage = this.builders[0];
    const costume = this.opts.costumes || {};
    const assetSpecs = [];
    const costumeStart = [];
    let order = 0;
    for (const tb of this.builders) {
      const isStage = tb.decl.isStage;
      const attrs = tb.decl.attrs || {};
      const index = order++;
      for (const it of tb.decl.items) {
        if (it.t !== 'asset') continue;
        // kind 'backdrop' is just a costume on the stage; Scratch stores both in costumes[]
        assetSpecs.push({index, name: tb.decl.name, kind: it.kind === 'backdrop' ? 'costume' : it.kind, files: it.files, line: it.line});
      }
      const varsObj = {};
      for (const [name, [id]] of Object.entries(tb.variables)) varsObj[id] = [name, initValue(tb, name)];
      const listsObj = {};
      for (const [name, [id, nm, items]] of Object.entries(tb.lists)) listsObj[id] = [name, items];
      const bcObj = {};
      for (const [id, nm] of Object.entries(tb.broadcasts)) bcObj[id] = nm;
      // patch argument reporters' parent links to the procedure definition
      const target = {
        isStage,
        name: tb.decl.name,
        variables: varsObj,
        lists: listsObj,
        broadcasts: bcObj,
        blocks: tb.blocks,
        comments: {},
        currentCostume: 0,
        costumes: [],
        sounds: [],
        volume: 100,
        layerOrder: index
      };
      if (isStage) Object.assign(target, {tempo: 60, videoTransparency: 50, videoState: 'on', textToSpeechLanguage: null});
      else Object.assign(target, {visible: !tb.decl.hidden, x: attrs.pos ? attrs.pos[0] : 0, y: attrs.pos ? attrs.pos[1] : 0, size: attrs.size ?? 100, direction: attrs.dir ?? 90, draggable: !!attrs.drag, rotationStyle: attrs.rot ?? 'all around'});
      if (attrs.volume !== undefined) target.volume = attrs.volume;
      if (attrs.costume) costumeStart.push({index, target: tb.decl.name, isStage, name: attrs.costume.name, line: attrs.costume.line});
      targets.push(target);
    }
    return {
      targets,
      costumeStart,
      // `script` is only the compiler's bookkeeping for "which script decided the initial
      // visibility" — it must not leak into the .sb3, where Scratch expects exactly MonitorRecord.
      monitors: [...this.monitors.values()].map(({script, ...m}) => m),
      extensions: [...this.extensions],
      stats: this.stats,
      warnings: this.warnings,
      assetSpecs,
      totalBlocks: Object.values(this.stats).reduce((a, b) => a + b, 0)
    };
  }
}

function initValue(tb, name) {
  const [id, nm, isGlobal] = tb.variables[name];
  for (const t of tb.pendingInit || []) {
    if (t.name === name) {
      if (t.init.t === 'num') return t.init.v;
      if (t.init.t === 'str') return t.init.v;
    }
  }
  return isGlobal ? 0 : 0;
}

function defaultSlotFor(type) {
  if (type === 'num') return [1, [PRIMITIVE.num, 0]];
  if (type === 'str' || type === 'any' || type === 'soundname') return [1, [PRIMITIVE.str, '']];
  if (type === 'color') return [1, [PRIMITIVE.color, '#FF0000']];
  return null;
}

function checkSlotType(slotName, expected, inferred, line) {
  if (expected === 'bool') {
    if (inferred === 'num' || inferred === 'str') throw new PsError(`条件槽 ${slotName} 需要布尔(六边形)积木，但得到${inferred === 'num' ? '数字' : '文本'}`, line);
    return;
  }
  if (expected === 'num') {
    if (inferred === 'bool') throw new PsError(`数值槽 ${slotName} 不能插入布尔积木`, line);
    return;
  }
  if (expected === 'str') {
    if (inferred === 'bool') throw new PsError(`文本槽 ${slotName} 不能插入布尔积木`, line);
  }
}

function isCap(b) {
  return b.opcode === 'control_stop' || b.opcode === 'control_delete_this_clone' || b.opcode === 'control_forever';
}

export function compile(source, opts = {}) {
  // Message language: opts.lang wins, otherwise the current language is kept (the CLI/desktop sets it further out).
  if (opts.lang) setLang(opts.lang);
  const toks = lex(source);
  const doc = parseProgram(toks);
  // attach parameter name->id maps for emitExpr
  for (const t of doc.targets) for (const it of t.items) if (it.t === 'proc') it.argByName = Object.fromEntries(it.params.map(p => [p.name, p]));
  const c = new Compiler(doc, opts);
  const out = c.run();
  return {...out, doc};
}

export {verifyCatalog};
