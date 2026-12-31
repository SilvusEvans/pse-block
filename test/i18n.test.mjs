// i18n layer: pseudocode itself is English-only (Python-style keywords, English aliases, English menu labels).
// UI strings, message translations and translateMessage stay four-language; this file pins both contracts down.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {compile, PsError} from '../src/core/compiler.js';
import {aliasReference} from '../src/core/catalog.js';
import {LANGS, LANG_MENU_ORDER, uiDict, tIn, translateMessage, setLang, getLang, normalizeLang} from '../src/core/i18n.js';

const BOOT_LANG = getLang();

test('the default language is English', () => {
  assert.equal(BOOT_LANG, 'en');
  assert.equal(setLang(null), 'en', 'setLang should keep the current language when given an invalid value');
  setLang(BOOT_LANG);
});

const EX = new URL('../examples/', import.meta.url);
const read = f => fs.readFileSync(new URL(f, EX), 'utf8');

function blocksOf (src, lang) {
  const out = compile(src, {lang});
  const byOp = {};
  for (const target of out.targets) {
    for (const b of Object.values(target.blocks)) byOp[b.opcode] = (byOp[b.opcode] || 0) + 1;
  }
  return {out, byOp};
}

test('hello-en.pseudo compiles to the expected block shape regardless of message lang', () => {
  const seen = {};
  for (const lang of LANGS) {
    const {out, byOp} = blocksOf(read('hello-en.pseudo'), lang);
    assert.equal(out.totalBlocks, 50, `hello-en.pseudo should have 50 blocks, got ${out.totalBlocks}`);
    seen[lang] = JSON.stringify(Object.entries(byOp).sort());
  }
  for (const lang of LANGS) assert.equal(seen[lang], seen.en, `${lang} message lang changed block shape`);
});

test('non-English pseudocode (Chinese, Traditional Chinese, Japanese, Chinese block aliases) is rejected', () => {
  const badSources = [
    '舞台:\n  绿旗:\n    移动步(10)\n',
    '角色 球:\n  绿旗:\n    说("hi")\n',
    '舞台:\n  當綠旗被點擊:\n    移動步數(10)\n',
    'ステージ:\n  緑の旗:\n    10 歩動かす\n',
    'スプライト ボール:\n  緑の旗:\n    隠す\n',
    'stage:\n  当绿旗被点击:\n    move steps(10)\n',
    'sprite cat:\n  when green flag clicked:\n    移动 10\n',
    'sprite cat:\n  when green flag clicked:\n    move steps(10) # ok\n    if (碰到("边缘")):\n      hide\n'
  ];
  for (const src of badSources) {
    assert.throws(() => compile(src, {lang: 'en'}), e => e instanceof PsError, `should reject: ${src}`);
  }
});

test('menu tables no longer carry Chinese/Japanese labels', async () => {
  const {MENU_SHADOW} = await import('../src/core/catalog.js');
  assert.equal(MENU_SHADOW.touching.values['edge'], '_edge_');
  assert.equal(MENU_SHADOW.touching.values['边缘'], undefined);
  for (const menu of Object.values(MENU_SHADOW)) {
    for (const k of Object.keys(menu.values || {})) {
      assert.ok(!/[一-鿿぀-ヿ]/.test(k), `menu still contains non-English option ${k}`);
    }
  }
});

// Fields that carry identifiers: masked when comparing structural fingerprints.
const ID_FIELDS = new Set(['VARIABLE', 'LIST', 'BROADCAST_OPTION', 'COSTUME', 'BACKDROP', 'SOUND_MENU']);

function fingerprint (out) {
  const lines = [];
  for (const t of out.targets) {
    const blocks = t.blocks;
    const expr = v => {
      if (v == null) return '<empty>';
      if (typeof v === 'number') return String(v);
      if (typeof v === 'string') return '<str>';
      if (!Array.isArray(v)) return '<obj>';
      if (typeof v[0] === 'number' && v[0] >= 10 && v[0] <= 13) return '<id>';
      if (v.length === 2 && typeof v[0] === 'number') return expr(v[1]);
      return v.map(expr).join(',');
    };
    const block = (id, depth) => {
      const b = blocks[id];
      if (!b) return ' '.repeat(depth) + `<missing ${id}>`;
      const parts = [' '.repeat(depth) + b.opcode];
      for (const [k, f] of Object.entries(b.fields || {})) {
        parts.push(ID_FIELDS.has(k) ? `${k}=<id>` : `${k}=${JSON.stringify(f[0])}`);
      }
      for (const [k, inp] of Object.entries(b.inputs || {})) {
        const ref = inp[1];
        const shadow = inp[0] === 1 ? inp[1] : inp[0] === 3 ? inp[2] : null;
        if (typeof ref === 'string' && blocks[ref]) {
          parts.push(`\n${' '.repeat(depth + 2)}${k}:`);
          parts.push(block(ref, depth + 4));
        } else if (Array.isArray(ref)) {
          parts.push(`${k}=${expr(ref)}`);
        } else {
          parts.push(`${k}=${shadow === null ? '<none>' : expr(shadow)}`);
        }
      }
      const mu = b.mutation;
      if (mu) {
        if (mu.proccode) parts.push(`proccode=<${String(mu.proccode).split(' ').slice(1).join(' ')}>`);
        if (mu.warp !== undefined) parts.push(`warp=${mu.warp}`);
        if (mu.argumentdefaults) parts.push(`argdefaults=${mu.argumentdefaults}`);
      }
      if (b.shadow) parts.push('<shadow>');
      return b.next ? parts.join(' ') + '\n' + block(b.next, depth) : parts.join(' ');
    };
    lines.push(`# target ${t.isStage ? 'stage' : 'sprite'} costumes=${t.costumes.length} vars=${Object.keys(t.variables).length}`);
    lines.push(...Object.keys(blocks).filter(id => blocks[id].topLevel).map(id => block(id, 1)).sort());
  }
  return lines.join('\n');
}

test('Python-style spelling variants (underscore alias, parentheses optional, True/and) compile identically', () => {
  const a = compile('sprite cat:\n  var x = 1\n  when green flag clicked:\n    if x == 1 and True:\n      say "ok"\n', {lang: 'en'});
  const b = compile('sprite cat:\n  var x = 1\n  when green flag clicked:\n    if (x == 1 and True):\n      say("ok")\n', {lang: 'en'});
  assert.equal(a.totalBlocks, b.totalBlocks);
  assert.equal(fingerprint(a), fingerprint(b));
});

test('the in-app syntax cheat sheet is English in all four UI languages and compiles cleanly', () => {
  const counts = {};
  for (const lang of LANGS) {
    const text = uiDict(lang)['ref.syntax.text'];
    assert.ok(text.includes('sprite ball:'), `${lang}: syntax cheat sheet should use English sprite keyword`);
    const out = compile(text, {lang});
    assert.deepEqual(out.warnings, [], `${lang}: the syntax cheat sheet should compile without warnings`);
    counts[lang] = out.totalBlocks;
  }
  const base = counts.en;
  for (const [lang, n] of Object.entries(counts)) {
    assert.equal(n, base, `${lang} compiles to ${n} blocks, en to ${base}`);
  }
});

test('dynamic menu: English edge emits the editor-recognized _edge_', () => {
  for (const lang of ['en', 'ja', 'zh-Hant']) {
    const {out} = blocksOf('stage:\n  when green flag clicked:\n    if (touching("edge")):\n      hide\n', lang);
    const shadow = Object.values(out.targets[0].blocks).find(b => b.opcode === 'sensing_touchingobjectmenu');
    assert.ok(shadow, `${lang}: no dropdown block emitted`);
    assert.deepEqual(shadow.fields.TOUCHINGOBJECTMENU, ['_edge_'], `${lang}: menu value should be _edge_`);
  }
});

test('compiler messages are translated per language while pseudocode stays English', () => {
  const bad = 'stage:\n  when green flag clicked:\n    say missingVar\n';
  const zh = (() => { try { compile(bad, {lang: 'zh-Hans'}); } catch (e) { return e.message; } })();
  assert.equal(zh, '[第 3 行] 未声明的变量 "missingVar"');

  const expect = {
    'zh-Hant': '[第 3 行] 未宣告的變數 "missingVar"',
    en: '[line 3] Undeclared variable "missingVar"',
    ja: '[3 行目] 宣言されていない変数 "missingVar"'
  };
  for (const [lang, want] of Object.entries(expect)) {
    let msg = null;
    try { compile(bad, {lang}); } catch (e) { assert.ok(e instanceof PsError); msg = e.message; }
    assert.equal(msg, want, `${lang} message is wrong`);
  }
});

test('structural self-check problems are translated too', () => {
  const zh = translateMessage('zh-Hans', 'a: 没有造型');
  assert.equal(zh, 'a: 没有造型');
  assert.equal(translateMessage('en', 'a: 没有造型'), 'a: no costumes');
  assert.equal(translateMessage('ja', 'a: 没有造型'), 'a: コスチュームがありません');
  assert.equal(translateMessage('zh-Hant', 'a: 声音 喵 缺 rate'), 'a: 聲音 喵 缺少 rate');
});

test('aliasReference exposes English labels and English aliases for every UI language', () => {
  for (const lang of LANGS) {
    const rows = aliasReference(lang);
    assert.ok(rows.length >= 90, `${lang}: too few entries`);
    for (const r of rows) {
      assert.ok(r.groupLabel && r.groupLabel !== '其他', `${lang}: ${r.op} has no group name`);
      assert.ok(r.kindLabel, `${lang}: ${r.op} has no shape name`);
      assert.ok(r.aliases.length, `${lang}: ${r.op} has no aliases`);
      assert.ok(!/[一-鿿぀-ヿ]/.test(r.aliases.join(' ')), `${lang}: ${r.op} has non-English alias ${r.aliases}`);
      assert.ok(!/[一-鿿぀-ヿ]/.test(r.groupLabel + r.kindLabel), `${lang}: non-English group/kind label`);
    }
    assert.ok(rows.some(r => r.groupLabel === 'Pen'), 'group names are English');
    assert.equal(rows.find(r => r.op === 'pen_stamp').groupLabel, 'Pen');
  }
});

test('UI strings are complete in all four languages with no missing keys', () => {
  const dicts = LANGS.map(l => uiDict(l));
  const keys = Object.keys(dicts[0]);
  for (let i = 1; i < dicts.length; i++) {
    for (const k of keys) {
      assert.ok(dicts[i][k] !== undefined && dicts[i][k] !== '', `${LANGS[i]} is missing string ${k}`);
    }
  }
  assert.equal(tIn('en', 'btn.save'), 'Save');
  assert.equal(tIn('ja', 'btn.save'), '保存');
  assert.equal(tIn('zh-Hant', 'btn.save'), '儲存');
});

test('language dropdown order: English/Japanese first, the two Chinese variants last', () => {
  assert.deepEqual(LANG_MENU_ORDER, ['en', 'ja', 'zh-Hans', 'zh-Hant']);
  assert.deepEqual([...LANG_MENU_ORDER].sort(), [...LANGS].sort());
});

test('language code normalization', () => {
  assert.equal(normalizeLang('zh-TW'), 'zh-Hant');
  assert.equal(normalizeLang('zh_CN'), 'zh-Hans');
  assert.equal(normalizeLang('ja-JP'), 'ja');
  assert.equal(normalizeLang('en-US'), 'en');
  assert.equal(normalizeLang('xx'), null);
  assert.equal(setLang('ja'), 'ja');
  setLang('zh-Hans');
});
