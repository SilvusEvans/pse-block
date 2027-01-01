// MCP tools for pseudo2sb3: pure functions over the existing compiler / decompiler / catalog.
// No Electron dependency and no global i18n mutation (language is passed explicitly or scoped via getLang/setLang).
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {buildFromSource} from '../build.js';
import {decompileSb3} from '../core/decompile.js';
import {validateProject} from '../core/validate.js';
import {aliasReference, specOf, GEN, EXT, OPS, HATS, MENU_SHADOW} from '../core/catalog.js';
import {menuLabelsFor, groupLabel} from '../core/aliases-i18n.js';
import {normalizeLang, SYNTAX_TEXT, translateMessage} from '../core/i18n.js';

const require = createRequire(import.meta.url);
// fileURLToPath handles Windows drive letters and spaces cleanly.
export const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const LANGS = ['en', 'zh-Hans', 'zh-Hant', 'ja'];

export function resolveLang(lang, fallback = 'en') {
  if (lang === undefined || lang === null || lang === '') return fallback;
  const n = normalizeLang(lang);
  if (!n || !LANGS.includes(n)) {
    throw new McpToolError(`不支持的语言 "${lang}"，可选：${LANGS.join(' / ')}`, 'INVALID_LANG');
  }
  return n;
}

export class McpToolError extends Error {
  constructor(message, code = 'TOOL_ERROR', details = undefined) {
    super(message);
    this.name = 'McpToolError';
    this.code = code;
    this.details = details;
  }
}

function requireObject(args) {
  if (args === undefined || args === null) return {};
  if (typeof args !== 'object' || Array.isArray(args)) throw new McpToolError('工具参数必须是 JSON 对象', 'INVALID_PARAMS');
  return args;
}

function requireString(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new McpToolError(`参数 ${field} 必须是非空字符串`, 'INVALID_PARAMS');
  return value;
}

function requireOptionalString(value, field) {
  if (value === undefined || value === null) return undefined;
  return requireString(value, field);
}

function requireBoolean(value, field) {
  if (value === undefined || value === null) return false;
  if (typeof value !== 'boolean') throw new McpToolError(`参数 ${field} 必须是布尔值`, 'INVALID_PARAMS');
  return value;
}

function existingFile(filePath, label = '文件') {
  const p = requireString(filePath, label);
  const abs = path.resolve(p);
  let st;
  try { st = fs.statSync(abs); } catch { throw new McpToolError(`${label}不存在：${abs}`, 'FILE_NOT_FOUND'); }
  if (!st.isFile()) throw new McpToolError(`${label}不是普通文件：${abs}`, 'FILE_NOT_FOUND');
  return abs;
}

function resolveOutputFile(outputPath, ext) {
  const abs = path.resolve(requireString(outputPath, 'outputPath'));
  // Validate the extension before touching the filesystem so rejected calls never leave empty directories.
  if (!abs.toLowerCase().endsWith(ext.toLowerCase())) {
    throw new McpToolError(`outputPath 扩展名应为 ${ext}：${abs}`, 'INVALID_FILE_TYPE');
  }
  if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) {
    throw new McpToolError(`输出路径是目录，不能写入文件：${abs}`, 'OUTPUT_IS_DIRECTORY');
  }
  return abs;
}

function prepareOutputFile(outputPath, ext) {
  const abs = resolveOutputFile(outputPath, ext);
  fs.mkdirSync(path.dirname(abs), {recursive: true});
  return abs;
}

function validateAssetDir(value) {
  const s = requireString(value, 'assetDir');
  if (path.isAbsolute(s) || /^[a-zA-Z]:/.test(s) || /^[\\/]/.test(s)) {
    throw new McpToolError(`assetDir 必须是输出目录下的相对子目录：${s}`, 'INVALID_PARAMS');
  }
  const parts = s.split(/[\\/]/);
  if (parts.some(p => p === '..' || p === '.' || p === '')) {
    throw new McpToolError(`assetDir 必须是输出目录下的相对子目录，不能包含 ".."：${s}`, 'INVALID_PARAMS');
  }
  return parts.join('/');
}

function safeWriteFile(file, data) {
  // Refuse to leave a half-written .sb3 if packing succeeded earlier; write atomically via a sibling temp file.
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, file);
  } catch (e) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
    throw new McpToolError(`写入文件失败 ${file}：${e.message}`, 'WRITE_FAILED');
  }
}

async function runParseCheck(buffer) {
  const parse = require('scratch-parser');
  const fn = parse.default || parse;
  const [json, meta] = await new Promise((resolve, reject) => {
    fn(buffer, false, (err, pair) => err ? reject(err) : resolve(pair));
  });
  const names = Object.keys(meta.files || {});
  return {
    ok: true,
    semver: json.meta && json.meta.semver,
    fileCount: names.length,
    assetCount: names.filter(n => n !== 'project.json').length
  };
}

export const TOOL_DEFINITIONS = [
  {
    name: 'compile_pseudo',
    description: 'Compile English Python-style pseudocode (.pseudo DSL) into a Scratch .sb3 project. Pseudocode keywords, block aliases and menu labels are English-only; lang selects message language only. Media paths resolve relative to baseDir. Failed compiles return isError=true with line numbers and never write output files.',
    inputSchema: {
      type: 'object',
      properties: {
        source: {type: 'string', description: '伪代码源码字符串（与 sourcePath 二选一）'},
        sourcePath: {type: 'string', description: '本地 .pseudo 文件路径（与 source 二选一，默认 baseDir 为该文件所在目录）'},
        outputPath: {type: 'string', description: '可选：把生成的 .sb3 写到该路径（自动创建父目录，原子替换）'},
        baseDir: {type: 'string', description: '伪代码里相对素材路径（造型/背景/声音）的基准目录'},
        lang: {type: 'string', enum: LANGS, description: 'Message language for diagnostics (default: en). Pseudocode itself is always English.'},
        skipValidate: {type: 'boolean', description: '跳过编译后结构自检（默认 false）'},
        parseCheck: {type: 'boolean', description: '额外用 scratch-parser 解析生成的 .sb3（默认 false）'}
      }
    }
  },
  {
    name: 'decompile_sb3',
    description: '把 .sb3 工程反解回可重新编译的伪代码。可返回源码文本、角色/积木统计、重命名与有损提示；指定 outputPath 时同时写出 .pseudo 与素材目录（或按 includeMedia=false 跳过素材）。',
    inputSchema: {
      type: 'object',
      properties: {
        sb3Path: {type: 'string', description: '本地 .sb3 文件路径（与 sb3Base64 二选一）'},
        sb3Base64: {type: 'string', description: 'Base64 编码的 .sb3 内容（与 sb3Path 二选一）'},
        outputPath: {type: 'string', description: '可选：输出 .pseudo 文件路径；父目录下会写入引用的素材文件'},
        lang: {type: 'string', enum: LANGS, description: '诊断消息语言（输出伪代码固定为英文 Python 风格）'},
        assetDir: {type: 'string', description: '伪代码中素材路径的相对子目录名（不能包含 ".." 或绝对路径），默认 assets'},
        includeMedia: {type: 'boolean', description: '写文件时是否同时导出素材，默认 true'},
        includeBase64: {type: 'boolean', description: '是否在返回中附带完整 .sb3 Base64（字段 sb3Base64，通常无需开启）'}
      }
    }
  },
  {
    name: 'inspect_sb3',
    description: '只读检查一个 .sb3 文件：运行结构自检并统计舞台/角色数量、顶层脚本数、积木总数、扩展、监视器与 opcode 分布。',
    inputSchema: {
      type: 'object',
      properties: {
        sb3Path: {type: 'string', description: '本地 .sb3 文件路径（与 sb3Base64 二选一）'},
        sb3Base64: {type: 'string', description: 'Base64 编码的 .sb3 内容（与 sb3Path 二选一）'},
        lang: {type: 'string', enum: LANGS, description: 'Message language for structural problems (default: en)'}
      }
    }
  },
  {
    name: 'list_blocks',
    description: 'Query available English-only pseudocode blocks (hat, stack, cblock, reporter, boolean) from the compiler catalog, with slots and dropdown values.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {type: 'string', description: '关键词：匹配 opcode、任意语言别名、槽位文本或英文模板'},
        group: {type: 'string', description: '分组键或分组名，如 motion / control / events / 运动 / 控制'},
        kind: {type: 'string', description: '形状筛选：hat / stack / cblock / reporter / boolean（也接受中文 帽子/执行/C形/报值/布尔）'},
        lang: {type: 'string', enum: LANGS, description: 'Display label language for groups/menus in results (default: en)'},
        limit: {type: 'integer', minimum: 1, maximum: 200, description: '最多返回条数，1-200，默认 50'},
        offset: {type: 'integer', minimum: 0, description: '分页偏移，默认 0'}
      }
    }
  },
  {
    name: 'get_block',
    description: '按 Scratch opcode 或任一语言的伪代码别名精确查询单个积木的完整插槽定义（参数名、是否字段 @、类型、菜单选项与对应 Scratch 原始值、参数数量）。',
    inputSchema: {
      type: 'object',
      properties: {
        op: {type: 'string', description: 'Scratch opcode（如 motion_movesteps、control_if、sensing_keypressed）'},
        name: {type: 'string', description: 'English pseudocode alias (e.g. "move steps") — exclusive with op; op wins'},
        lang: {type: 'string', enum: LANGS, description: 'Menu/group label language in results (default: en)'}
      }
    }
  },
  {
    name: 'get_syntax',
    description: 'Get the English Python-style pseudocode syntax cheat sheet (pseudocode is English-only; lang only labels the response).',
    inputSchema: {
      type: 'object',
      properties: {
        lang: {type: 'string', enum: LANGS, description: 'Message label language: en / zh-Hans / zh-Hant / ja (default: en); syntax examples are always English'}
      }
    }
  }
];

const KIND_MAP = new Map([
  ['hat', '帽子'], ['hats', '帽子'], ['帽子', '帽子'], ['event', '帽子'],
  ['stack', '执行'], ['stmt', '执行'], ['statement', '执行'], ['执行', '执行'],
  ['cblock', 'C形'], ['c-block', 'C形'], ['c', 'C形'], ['c形', 'C形'],
  ['reporter', '报值'], ['报值', '报值'],
  ['boolean', '布尔'], ['bool', '布尔'], ['布尔', '布尔']
]);

const KIND_KEY = {'帽子': 'hat', '执行': 'stack', 'C形': 'cblock', '报值': 'reporter', '布尔': 'boolean'};

// All valid DSL spellings of a menu, in a deterministic order: the base (English) labels first,
// then the localized labels of the other languages, then any remaining keys of menu.values.
// Every key of menu.values is included (no truncation), so a strict menu's returned options are
// exactly the values the compiler accepts, and every language gets its own localized choices.
function menuOptions(menu, lang = 'zh-Hans') {
  const values = menu.values || {};
  if (!Object.keys(values).length) return [];
  const byLang = Object.fromEntries(LANGS.map(l => [l, menuLabelsFor(menu, l)]));
  const base = byLang.en.length ? byLang.en : Object.keys(values);
  const ordered = [];
  const seen = new Set();
  const add = label => {
    if (seen.has(label) || !Object.prototype.hasOwnProperty.call(values, label)) return;
    seen.add(label);
    ordered.push({label: String(label), dslValue: String(label), scratchValue: values[label]});
  };
  // Menus without i18n[lang] (stop, touching, current, …) store localized spellings only in
  // menu.values. Pick the first spelling of each Scratch value as its localized representative,
  // which gives 全部 / 鼠标指针 / 计时器 for zh-Hans and all / mouse-pointer / timer for en.
  const derived = !byLang[lang].length
    ? Object.keys(values).filter(label => {
      const sv = values[label];
      return Object.entries(values).find(([k, v]) => v === sv)[0] === label;
    })
    : [];
  // Start with the requested language's labels (falling back to the Simplified-Chinese labels
  // for static menus without i18n[lang]), then the base English labels, then the other
  // languages, and finally any raw/numeric keys in menu.values. Every legal DSL spelling is included.
  // English-only pseudocode: expose English labels plus non-CJK raw/numeric keys from menu.values
  // (e.g. '10' for mouse button or instrument numbers); never non-English aliases that the compiler rejects.
  const CJK = /[\u3040-\u30ff\u3400-\u9fff]/;
  const primary = byLang.en.length ? byLang.en : (menu.labels?.length ? menu.labels.filter(l => !CJK.test(l)) : derived.filter(l => !CJK.test(l)));
  for (const label of [...primary, ...base]) add(label);
  for (const label of Object.keys(values)) {
    if (!CJK.test(label)) add(label);
  }
  return ordered;
}

function menuDetail(menuKind, lang) {
  const menu = MENU_SHADOW[menuKind];
  if (!menu) return {kind: menuKind, strict: true, options: [], note: '菜单类型未在 MENU_SHADOW 注册'};
  const options = menuOptions(menu, lang);
  const preferred = menuLabelsFor(menu, 'en');
  return {
    kind: menuKind,
    strict: !!menu.strict,
    quoted: !!menu.quoted,
    isField: !!menu.isField || !menu.block,
    block: menu.block || null,
    field: menu.field || null,
    options,
    ...(preferred.length ? {preferredOptions: preferred} : {})
  };
}

function firstMenuValue(menuKind, lang) {
  const menu = MENU_SHADOW[menuKind];
  if (!menu) return null;
  const options = menuOptions(menu, lang);
  return options[0]?.dslValue || null;
}

function paramDetail(p, lang) {
  const [rawName, rawType = 'any'] = p;
  const isField = rawName.startsWith('@');
  const name = isField ? rawName.slice(1) : rawName;
  const out = {
    name: rawName,
    fieldName: name,
    isField,
    type: rawType,
    slotLabel: isField ? rawName : `${rawName}:${rawType}`
  };
  if (rawType.startsWith('menu:')) {
    out.menu = menuDetail(rawType.slice(5), lang);
    out.slotLabel = rawName;
  }
  return out;
}

function findSpecByOp(op) {
  if (OPS[op]) return {key: op, op: specOf(op)?.op || op, spec: OPS[op]};
  const opHit = Object.entries(OPS).find(([, s]) => (s.op || '') === op);
  if (opHit) return {key: opHit[0], op, spec: opHit[1]};
  if (HATS[op]) return {key: op, op, spec: HATS[op]};
  const hatHit = Object.entries(HATS).find(([, s]) => (s.op || '') === op);
  if (hatHit) return {key: hatHit[0], op, spec: hatHit[1]};
  return null;
}

function findSpecByAlias(name) {
  const needle = String(name).trim().toLowerCase();
  for (const [key, spec] of Object.entries(HATS)) {
    const aliases = [...(spec.en || [])];
    if (aliases.some(a => String(a).toLowerCase() === needle)) return {key, op: key, spec};
  }
  for (const [key, spec] of Object.entries(OPS)) {
    if (spec.hidden) continue;
    const aliases = [...(spec.en || []), spec.infix].filter(Boolean);
    if (aliases.some(a => String(a).toLowerCase() === needle)) return {key, op: spec.op || key, spec};
  }
  return null;
}

function isStrictBase64(s) {
  const compact = s.replace(/\s+/g, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 !== 0) return false;
  return Buffer.from(compact, 'base64').toString('base64') === compact;
}

async function readSb3Input(args) {
  const a = requireObject(args);
  const hasPath = a.sb3Path !== undefined && a.sb3Path !== null;
  const hasBase64 = a.sb3Base64 !== undefined && a.sb3Base64 !== null;
  if (hasPath === hasBase64) throw new McpToolError('必须且只能提供 sb3Path 或 sb3Base64 其中之一', 'INVALID_PARAMS');
  if (hasPath) {
    const file = existingFile(a.sb3Path, 'sb3Path');
    if (!/\.sb3$/i.test(file)) throw new McpToolError(`sb3Path 扩展名应为 .sb3：${file}`, 'INVALID_FILE_TYPE');
    return {buffer: fs.readFileSync(file), filePath: file};
  }
  const s = requireString(a.sb3Base64, 'sb3Base64');
  if (!isStrictBase64(s)) throw new McpToolError('sb3Base64 不是有效的 Base64', 'INVALID_BASE64');
  const buf = Buffer.from(s.replace(/\s+/g, ''), 'base64');
  if (!buf.length || buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw new McpToolError('sb3Base64 解码后不是 .sb3 ZIP 文件', 'INVALID_SB3');
  }
  return {buffer: buf, filePath: null};
}

export async function callTool(name, rawArgs = {}) {
  const args = requireObject(rawArgs);
  switch (name) {
    case 'compile_pseudo': {
      const hasSource = args.source !== undefined && args.source !== null;
      const hasPath = args.sourcePath !== undefined && args.sourcePath !== null;
      if (hasSource === hasPath) throw new McpToolError('必须且只能提供 source 或 sourcePath 其中之一', 'INVALID_PARAMS');
      let source;
      let sourcePath = null;
      if (hasSource) {
        if (typeof args.source !== 'string') throw new McpToolError('source 必须是字符串', 'INVALID_PARAMS');
        source = args.source;
      } else {
        sourcePath = existingFile(args.sourcePath, 'sourcePath');
        source = fs.readFileSync(sourcePath, 'utf8');
      }
      const lang = resolveLang(args.lang, 'en');
      const skipValidate = requireBoolean(args.skipValidate, 'skipValidate');
      const parseCheckRequested = requireBoolean(args.parseCheck, 'parseCheck');
      const baseDirStr = requireOptionalString(args.baseDir, 'baseDir');
      const outputPathStr = requireOptionalString(args.outputPath, 'outputPath');
      const dest = outputPathStr !== undefined ? resolveOutputFile(outputPathStr, '.sb3') : null;
      const baseDir = baseDirStr !== undefined ? path.resolve(baseDirStr) : (sourcePath ? path.dirname(sourcePath) : process.cwd());
      if (baseDirStr !== undefined && (!fs.existsSync(baseDir) || !fs.statSync(baseDir).isDirectory())) {
        throw new McpToolError(`baseDir 目录不存在：${baseDir}`, 'FILE_NOT_FOUND');
      }
      let result;
      try {
        result = await buildFromSource(source, {skipValidate, lang, baseDir});
      } catch (e) {
        const payload = {
          ok: false,
          code: 'COMPILE_FAILED',
          error: e.message || String(e),
          line: e.line || 0,
          warnings: [],
          problems: [],
          savedTo: null
        };
        return {payload, isError: true};
      }
      const ok = result.problems.length === 0;
      let savedTo = null;
      if (ok && dest !== null) {
        prepareOutputFile(outputPathStr, '.sb3');
        safeWriteFile(dest, result.buffer);
        savedTo = dest;
      }
      let parseCheck = null;
      if (parseCheckRequested) {
        try { parseCheck = await runParseCheck(result.buffer); }
        catch (e) { parseCheck = {ok: false, error: e.message || String(e)}; }
      }
      const payload = {
        ok: ok && (!parseCheck || parseCheck.ok !== false),
        savedTo,
        totalBlocks: result.totalBlocks,
        targets: result.targets,
        extensions: result.extensions,
        media: result.media,
        warnings: result.warnings,
        problems: result.problems,
        parseCheck,
        // Give the caller something to inspect even without writing to disk when small; never auto-dump huge base64.
        sb3Bytes: result.buffer.length
      };
      return {payload, isError: !payload.ok};
    }

    case 'decompile_sb3': {
      const {buffer, filePath} = await readSb3Input(args);
      const lang = resolveLang(args.lang, 'en');
      const assetDir = args.assetDir === undefined ? 'assets' : validateAssetDir(args.assetDir);
      const includeMedia = args.includeMedia === undefined ? true : requireBoolean(args.includeMedia, 'includeMedia');
      const includeBase64 = requireBoolean(args.includeBase64, 'includeBase64');
      const outputPathStr = requireOptionalString(args.outputPath, 'outputPath');
      const dest = outputPathStr !== undefined ? resolveOutputFile(outputPathStr, '.pseudo') : null;
      let dc;
      try {
        dc = await decompileSb3(buffer, {lang: 'en', assetDir});
      } catch (e) {
        throw new McpToolError(`反解失败：${e.message || e}`, 'DECOMPILE_FAILED');
      }
      let savedTo = null;
      let mediaWritten = 0;
      if (dest !== null) {
        prepareOutputFile(outputPathStr, '.pseudo');
        safeWriteFile(dest, Buffer.from(dc.pseudo, 'utf8'));
        savedTo = dest;
        if (includeMedia) {
          // Every referenced asset must be written where the pseudocode says it is,
          // otherwise the exported .pseudo cannot be recompiled.
          for (const m of dc.media) {
            const mf = path.resolve(path.dirname(dest), m.file);
            if (!mf.startsWith(path.dirname(dest) + path.sep)) continue; // guard path traversal in zip names
            fs.mkdirSync(path.dirname(mf), {recursive: true});
            safeWriteFile(mf, m.buffer);
            mediaWritten++;
          }
        }
      }
      const ok = dc.problems.length === 0;
      return {
        payload: {
          ok,
          sourcePath: filePath,
          savedTo,
          ...(includeBase64 ? {sb3Base64: buffer.toString('base64')} : {}),
          pseudo: dc.pseudo,
          totalBlocks: dc.totalBlocks,
          targetCount: dc.targetCount,
          monitors: (dc.project.monitors || []).length,
          extensions: dc.project.extensions || [],
          mediaFiles: dc.media.map(m => m.file),
          mediaWritten,
          renames: dc.renames,
          notes: dc.notes,
          problems: dc.problems
        },
        isError: !ok
      };
    }

    case 'inspect_sb3': {
      const {buffer, filePath} = await readSb3Input(args);
      const lang = resolveLang(args.lang, 'en');
      let zip;
      try { zip = await (await import('jszip')).default.loadAsync(buffer); }
      catch (e) { throw new McpToolError(`不是有效的 .sb3 ZIP：${e.message}`, 'INVALID_SB3'); }
      const entry = zip.file('project.json');
      if (!entry) throw new McpToolError('无效的 .sb3：压缩包内缺少 project.json', 'INVALID_SB3');
      let project;
      try { project = JSON.parse(await entry.async('string')); }
      catch { throw new McpToolError('无效的 .sb3：project.json 不是合法 JSON', 'INVALID_SB3'); }
      const rawProblems = validateProject(project, new Set(Object.keys(zip.files).filter(k => !zip.files[k].dir)));
      const problems = rawProblems.map(p => translateMessage(lang, p));
      const opcodeCounts = {};
      let totalBlocks = 0;
      let topLevelScripts = 0;
      for (const t of project.targets || []) {
        for (const [id, b] of Object.entries(t.blocks || {})) {
          if (b.shadow) continue;
          totalBlocks++;
          opcodeCounts[b.opcode] = (opcodeCounts[b.opcode] || 0) + 1;
          if (b.topLevel) topLevelScripts++;
        }
      }
      const topOpcodes = Object.entries(opcodeCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 15);
      return {
        payload: {
          ok: problems.length === 0,
          sourcePath: filePath,
          semver: project.meta && project.meta.semver,
          targetCount: (project.targets || []).length,
          stageName: project.targets && project.targets[0] && project.targets[0].name,
          totalBlocks,
          topLevelScripts,
          extensions: project.extensions || [],
          monitors: (project.monitors || []).length,
          targets: (project.targets || []).map(t => ({
            name: t.name,
            isStage: !!t.isStage,
            blocks: Object.values(t.blocks || {}).filter(b => !b.shadow).length,
            variables: Object.keys(t.variables || {}).length,
            lists: Object.keys(t.lists || {}).length,
            costumes: (t.costumes || []).length,
            sounds: (t.sounds || []).length
          })),
          topOpcodes: topOpcodes.map(([opcode, count]) => ({opcode, count})),
          problems
        },
        isError: problems.length > 0
      };
    }

    case 'list_blocks': {
      const lang = resolveLang(args.lang, 'en');
      let query = args.query === undefined ? '' : String(args.query).trim().toLowerCase();
      const groupArg = args.group === undefined ? '' : String(args.group).trim().toLowerCase();
      let kindFilter = null;
      if (args.kind !== undefined && args.kind !== null && args.kind !== '') {
        kindFilter = KIND_MAP.get(String(args.kind).trim().toLowerCase()) || KIND_MAP.get(String(args.kind).trim());
        if (!kindFilter) throw new McpToolError(`无法识别的 kind "${args.kind}"，可选 hat / stack / cblock / reporter / boolean`, 'INVALID_PARAMS');
      }
      let limit = args.limit === undefined ? 50 : Number(args.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new McpToolError('limit 必须是 1-200 的整数', 'INVALID_PARAMS');
      let offset = args.offset === undefined ? 0 : Number(args.offset);
      if (!Number.isInteger(offset) || offset < 0) throw new McpToolError('offset 必须是大于等于 0 的整数', 'INVALID_PARAMS');

      const rows = aliasReference('en').filter(r => {
        if (kindFilter && r.kind !== kindFilter) return false;
        if (groupArg) {
          const names = [r.group, r.groupLabel, groupLabel(r.groupKey, lang)].filter(Boolean).map(s => String(s).toLowerCase());
          if (!names.some(n => n === groupArg || n.includes(groupArg)) && r.groupKey.toLowerCase() !== groupArg) return false;
        }
        if (query) {
          const hay = [r.op, ...r.aliases, ...(r.slots || []), (GEN[r.op] && GEN[r.op].enText) || ''].join(' ').toLowerCase();
          if (!hay.includes(query)) return false;
        }
        return true;
      });
      const slice = rows.slice(offset, offset + limit).map(r => {
        const found = findSpecByOp(r.op);
        const spec = found ? found.spec : {};
        return {
          op: r.op,
          kind: KIND_KEY[r.kind] || r.kind,
          kindLabel: r.kindLabel,
          group: r.groupKey,
          groupLabel: r.groupLabel,
          aliases: {zh: r.zh, zhHant: r.zhHant, en: r.en, ja: r.ja},
          currentLangAliases: r.aliases,
          params: (spec.params || []).map(p => paramDetail(p, lang)),
          substack: spec.sub || null,
          infix: spec.infix || null,
          defaultArgs: spec.defaultArgs || null,
          syntaxExample: formatExample(spec, (spec.en && spec.en[0]) || (r.en && r.en[0]) || r.aliases[0] || r.op)
        };
      });
      return {
        payload: {
          ok: true,
          total: rows.length,
          offset,
          limit,
          returned: slice.length,
          hasMore: offset + slice.length < rows.length,
          blocks: slice
        },
        isError: false
      };
    }

    case 'get_block': {
      const lang = resolveLang(args.lang, 'en');
      let found = null;
      if (args.op) {
        found = findSpecByOp(requireString(args.op, 'op'));
      } else if (args.name) {
        found = findSpecByAlias(requireString(args.name, 'name'));
      } else {
        throw new McpToolError('必须提供 op 或 name 其中之一', 'INVALID_PARAMS');
      }
      if (!found) throw new McpToolError(`找不到积木：${args.op || args.name}（可用 list_blocks 按关键词搜索）`, 'BLOCK_NOT_FOUND');
      const ref = aliasReference('en').find(r => r.op === found.op) || null;
      const cat = GEN[found.op] || EXT[found.op] || null;
      const aliases = {
        zh: found.spec.zh || [],
        zhHant: found.spec.zhHant || [],
        en: found.spec.en || [],
        ja: found.spec.ja || []
      };
      const primary = (found.spec.en && found.spec.en[0]) || (ref && ref.aliases && ref.aliases[0]) || aliases.en[0] || found.op;
      return {
        payload: {
          ok: true,
          op: found.op,
          kind: ref ? (KIND_KEY[ref.kind] || ref.kind) : (found.spec.hat ? 'hat' : found.spec.kind === 'reporter' ? 'reporter' : found.spec.kind === 'boolean' ? 'boolean' : found.spec.cblock ? 'cblock' : 'stack'),
          group: ref ? ref.groupKey : (cat && cat.category) || 'custom',
          groupLabel: ref ? ref.groupLabel : groupLabel((cat && cat.category) || '', lang),
          kindLabel: ref ? ref.kindLabel : found.spec.kind || '',
          aliases,
          params: (found.spec.params || []).map(p => paramDetail(p, lang)),
          substack: found.spec.sub || null,
          infix: found.spec.infix || null,
          defaultArgs: found.spec.defaultArgs || null,
          scratch: cat ? {kind: cat.kind, category: cat.category, enText: cat.enText, inputs: cat.inputs || [], fields: cat.fields || []} : null,
          syntaxExample: formatExample(found.spec, primary, lang)
        },
        isError: false
      };
    }

    case 'get_syntax': {
      const lang = resolveLang(args.lang, 'en');
      return {
        payload: {
          ok: true,
          lang,
          languages: LANGS,
          syntax: SYNTAX_TEXT.en,
    pseudocodeLanguage: 'English only (Python-style)',
          notes: [
            'Indentation controls nesting; hats and C-blocks end with a colon :.',
            'Dropdown menu arguments are quoted, e.g. touching("edge"), stop("all").',
            'Custom block and variable names are single words; assign with = or ←.',
            'Query list_blocks / get_block for menu options and raw values.'
          ]
        },
        isError: false
      };
    }

    default:
      throw new McpToolError(`未知工具：${name}`, 'UNKNOWN_TOOL');
  }
}

// Bool slots cannot use a bare `true` literal (the compiler treats bare words as variable names), so
// use an English boolean reporter alias that the compiler accepts.
function formatExample(spec, alias) {
  if (spec.infix) return `left ${spec.infix} right`;
  const args = (spec.params || []).map(p => {
    const t = String(p[1] || 'any');
    if (t.startsWith('menu:')) {
      const kind = t.slice(5);
      const m = MENU_SHADOW[kind];
      const labels = m ? menuLabelsFor(m, 'en') : [];
      const nice = labels.find(l => /^[a-z][a-z0-9 \-\/]*$/.test(l));
      const first = nice || (labels[0] !== undefined ? labels[0] : firstMenuValue(kind, 'en'));
      return `"${first !== null && first !== undefined ? first : kind}"`;
    }
    if (t === 'num') return '10';
    if (t === 'bool') return 'mouse down';
    if (t === 'color') return '"#ff0000"';
    // var and list slots are name-valued, not expressions: they need declared identifiers,
    // and list slots must reference a list rather than a scalar variable.
    if (t === 'list') return 'trail';
    if (t === 'var') return 'item';
    return '"text"';
  });
  const call = args.length ? `(${args.join(', ')})` : '';
  return `${alias}${call}${spec.cblock || spec.hat ? ':' : ''}`;
}
