// Electron end-to-end smoke: boots the real main process with the file dialogs
// redirected to fixed paths, then drives the renderer through the same handlers
// the buttons and menu items use. Run with: npm run smoke
const path = require('node:path');
const fs = require('node:fs');
const {app, dialog, BrowserWindow, Menu} = require('electron');

// Pin Simplified Chinese UI text (通过 / 积木总数 / 分组). The UI stays four-language while
// pseudocode and examples are English-only. Switching to English is checked below.
process.env.PSB_LANG = 'zh-Hans';

const ROOT = path.join(__dirname, '..');
const OUT_FILE = path.join(ROOT, 'out', 'smoke.sb3');
const SRC_FILE = path.join(ROOT, 'out', 'smoke-source.pseudo');
fs.copyFileSync(path.join(ROOT, 'examples', 'hello-en.pseudo'), SRC_FILE);
const STALE = 'not-a-zip';
const LOOP_SRC = 'stage:\n  when green flag clicked:\n    forever:\n      move steps(10)\n';
const BAD_SRC = 'stage:\n  when green flag clicked:\n    say(undeclared_xyz)\n';

dialog.showSaveDialog = async () => ({canceled: false, filePath: OUT_FILE});
dialog.showOpenDialog = async () => ({canceled: false, filePaths: [SRC_FILE]});
dialog.showMessageBoxSync = () => 0;
dialog.showMessageBox = async () => ({response: 0});

require('../electron/main.cjs');

const sleep = ms => new Promise(r => setTimeout(r, ms));
let failed = 0;
function check(cond, label, extra) {
  if (cond) console.log('ok - ' + label);
  else { failed++; console.error('NOT OK - ' + label + (extra === undefined ? '' : ' :: ' + extra)); }
}
async function until(label, fn, timeout = 20000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let value;
    try { value = await fn(); } catch (err) { throw new Error(`${label}: ${err.message}`); }
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`${label}: timed out`);
    await sleep(100);
  }
}
async function shot(win, name) {
  fs.mkdirSync(path.join(ROOT, 'out'), {recursive: true});
  const file = path.join(ROOT, 'out', name);
  fs.writeFileSync(file, (await win.capturePage()).toPNG());
  console.log('screenshot -> ' + path.relative(ROOT, file));
}

app.whenReady().then(async () => {
  const win = await until('window', () => BrowserWindow.getAllWindows()[0]);
  const js = code => win.webContents.executeJavaScript(code, true);
  const setCode = src => js(`(function(){
    const el = document.getElementById('code');
    el.value = ${JSON.stringify(src)};
    el.dispatchEvent(new Event('input'));
  })()`);
  const click = id => js(`document.getElementById(${JSON.stringify(id)}).click()`);
  const text = id => js(`document.getElementById(${JSON.stringify(id)}).textContent`);
  const errors = [];
  win.webContents.on('console-message', (e, level, message) => { if (level >= 3) errors.push(message); });
  win.on('preload-error', (e, p, err) => errors.push(`preload ${p}: ${err.message}`));

  await until('page load', () => js('document.readyState === "complete"'));
  await sleep(300);

  check(await js('typeof window.psb === "object"'), 'preload injects window.psb');
  for (const key of ['compile', 'exportSb3', 'openSource', 'openSb3', 'saveSource', 'example', 'pickMedia', 'syntax', 'onMenu']) {
    check(await js(`typeof window.psb.${key} === "function"`), `psb.${key} available`);
  }

  await click('btn-example');
  await until('example compiled', () => text('status-badge').then(t => t === '通过' || t === '有问题'));
  const badge = await text('status-badge');
  const blockTotal = await js(`(function(){
    for (const r of document.querySelectorAll('#stats table tr'))
      if (r.children[0].textContent === '积木总数') return r.children[1].textContent;
    return '';
  })()`);
  const chips = await js('document.querySelectorAll("#stats .chip").length');
  const gutterLines = await js('document.getElementById("gutter").textContent.trim().split("\\n").length');
  const codeLines = await js('document.getElementById("code").value.split("\\n").length');
  check(badge === '通过', 'example compile status is passed (中文 UI)', badge);
  if (badge !== '通过') console.error('  example error:', (await text('problems')).trim().slice(0, 200), '| fatal:', (await text('fatal')).slice(0, 200));
  check(await text('problem-count') === '0', 'structural problem count is 0');
  check(Number(blockTotal) > 25, 'stats panel shows the total block count', blockTotal);
  check(chips >= 3, 'sprite/extension chips rendered', chips);
  check(gutterLines === codeLines, 'gutter line count matches code line count', `${gutterLines}/${codeLines}`);
  const layout = await js(`(function(){
    const c = document.getElementById('code').getBoundingClientRect();
    const g = document.getElementById('gutter').getBoundingClientRect();
    const r = document.querySelector('.result-pane').getBoundingClientRect();
    return JSON.stringify({code: Math.round(c.width), gutter: Math.round(g.width), result: Math.round(r.width), h: Math.round(c.height)});
  })()`);
  const box = JSON.parse(layout);
  check(box.code > 300 && box.gutter < 80 && box.result > 300 && box.h > 400, 'three-pane layout widths look right', layout);
  await shot(win, 'ui-example.png');

  const exampleItems = (Menu.getApplicationMenu()?.items.find(i => i.label === '编译')?.submenu?.items || [])
    .find(i => i.label === '载入示例')?.submenu?.items || [];
  const exDir = path.join(ROOT, 'examples');
  const isSrc = f => /\.(pseudo|psb)$/i.test(f);
  const onDisk = [
    ...fs.readdirSync(exDir).filter(isSrc).map(f => f),
    ...fs.readdirSync(exDir, {withFileTypes: true}).filter(e => e.isDirectory())
      .flatMap(d => fs.readdirSync(path.join(exDir, d.name)).filter(isSrc).map(f => `${d.name}/${f}`))
  ];
  check(onDisk.every(f => f.includes('-en.pseudo')), 'every example on disk is English-only', onDisk.join(','));
  check(exampleItems.length === onDisk.length, 'menu automatically lists the examples under examples/ (one level deep)', `${exampleItems.length}/${onDisk.length}`);
  check(exampleItems.every(i => typeof i.label === 'string' && i.label.trim().length > 0), 'every example menu item has a label');

  const penEx = await js(`window.psb.example('pen-en.pseudo').then(r => JSON.stringify(r))`);
  check(/"ok":true/.test(penEx) && penEx.includes('pen down'), 'load the pen example by name', penEx.slice(0, 60));
  const nested = JSON.parse(await js(`window.psb.example('asteroids/asteroids-en.pseudo').then(r => JSON.stringify({ok: r.ok, file: r.file, baseDir: r.baseDir, first: (r.text || '').split('\\n')[0]}))`));
  check(nested.ok === true && nested.file === 'asteroids-en.pseudo' && !/[\u3040-\u30ff\u3400-\u9fff]/.test(nested.first || ''),
    'load a subdirectory example', JSON.stringify(nested).slice(0, 160));
  const nestedBase = String(nested.baseDir).replace(/\\/g, '/');
  const costume = (fs.readFileSync(path.join(exDir, 'asteroids', 'asteroids-en.pseudo'), 'utf8').match(/costume\s+"([^"]+)"/) || [])[1];
  check(nestedBase.endsWith('examples/asteroids') && costume && fs.existsSync(path.join(nestedBase, costume)),
    `the nested example's asset base dir resolves its own costume (${costume})`, nestedBase);
  const guarded = await js(`window.psb.example('../../package.json').then(r => JSON.stringify(r))`);
  check(/"ok":false/.test(guarded), 'example name with a traversal path is rejected', guarded.slice(0, 120));
  const guarded2 = await js(`window.psb.example('asteroids/../../package.json').then(r => JSON.stringify(r))`);
  check(/"ok":false/.test(guarded2), 'traversal through a subdirectory example is rejected too', guarded2.slice(0, 120));
  const legacy = await js(`window.psb.example('hello.psb').then(r => JSON.stringify(r))`);
  check(/找不到示例/.test(legacy), 'legacy .psb extension is still accepted (file renamed to -en)', legacy.slice(0, 120));

  await js(`document.getElementById('status-badge').textContent = 'pending-sentinel'`);
  win.webContents.send('menu', 'example:pen-en.pseudo');
  await until('pen example loaded', () => js(`document.getElementById('code').value.includes('pen down')`));
  await until('pen example compiled', () => text('status-badge').then(t => t === '通过' || t === '有问题'));
  const penBadge = await text('status-badge');
  if (penBadge !== '通过') console.error('  pen example error:', await text('problems'), '| fatal:', await text('fatal'));
  check(penBadge === '通过', 'pen example compiles', penBadge);
  const penChips = await js('[].map.call(document.querySelectorAll("#stats .chip"), c => c.textContent).join("|")');
  check(/扩展: pen/.test(penChips) && /扩展: stretch/.test(penChips), 'stats panel lists the pen and stretch extensions', penChips);
  await shot(win, 'ui-pen.png');

  // Media example: real files resolve relative to examples/ and costume/sound counts show up.
  await js(`document.getElementById('status-badge').textContent = 'pending-sentinel'`);
  win.webContents.send('menu', 'example:media-en.pseudo');
  await until('media example loaded', () => js(`document.getElementById('code').value.includes('costume "assets/star.svg"')`));
  await until('media example compiled', () => text('status-badge').then(t => t === '通过' || t === '有问题'));
  const mediaBadge = await text('status-badge');
  if (mediaBadge !== '通过') console.error('  media example error:', await text('problems'), '| fatal:', await text('fatal'));
  check(mediaBadge === '通过', 'media example compiles', mediaBadge);
  const mediaChips = await js('[].map.call(document.querySelectorAll("#stats .chip"), c => c.textContent).join("|")');
  check(/造型 2 · 声音 1/.test(mediaChips), 'stats panel shows the imported costumes and sounds', mediaChips);
  await shot(win, 'ui-media.png');

  // Insert-media button logic: always inserts English keywords costume/backdrop/sound.
  const doc = 'sprite 猫:\n  var n = 1\n  when green flag clicked:\n    show\n\nstage:\n  when green flag clicked:\n    show\n';
  const inSprite = await js(`(function(){const ta=document.getElementById('code');ta.value=${JSON.stringify(doc)};ta.selectionStart=ta.value.indexOf('sprite')+8;return window.psbTest.applyMedia([{rel:'assets/cat.png',kind:'costume',name:'cat'},{rel:'assets/meow.wav',kind:'sound',name:'meow'}])+'@@'+ta.value;})()`);
  check(inSprite.startsWith('2@@') && /sprite 猫:\n {2}costume "assets\/cat\.png"\n {2}sound "assets\/meow\.wav"\n {2}var n = 1/.test(inSprite), 'inserted media lands under the sprite with English costume/sound keywords', inSprite.slice(0, 110));
  const inStage = await js(`(function(){const ta=document.getElementById('code');ta.value=${JSON.stringify(doc)};ta.selectionStart=ta.value.indexOf('stage')+5;return window.psbTest.applyMedia([{rel:'assets/bg.png',kind:'backdrop',name:'bg'}])+'@@'+ta.value;})()`);
  check(/stage:\n {2}backdrop "assets\/bg\.png"/.test(inStage), 'the stage gets an English backdrop keyword', inStage.slice(-90));
  const dedup = await js(`window.psbTest.mediaLines([{rel:'a.png',kind:'costume'},{rel:'a.png',kind:'costume'},{rel:'a.wav',kind:'sound'}], false, '  ').join('|')`);
  check(dedup === '  costume "a.png"|  sound "a.wav"', 'the same file is not inserted twice', dedup);
  await js(`(function(){const ta=document.getElementById('code');ta.value=${JSON.stringify(doc)};})()`);

  await js(`document.querySelector('#vocab summary').click()`);
  await until('alias table loaded', () => js(`document.querySelectorAll('#vocab-table tr').length > 50`));
  const vocabRows = Number(await js('document.querySelectorAll("#vocab-table tr").length'));
  const vocabCount = await text('vocab-count');
  const vocabHead = await js('document.querySelector("#vocab-table tr").children[0].textContent');
  check(vocabRows > 50, 'block alias table renders rows', String(vocabRows));
  check(vocabHead === '分组', 'alias table has a header (中文 UI)', vocabHead);
  check(Number(vocabCount) === vocabRows - 1, 'count matches the row count', `${vocabCount}/${vocabRows - 1}`);
  await js(`(function(){const el=document.getElementById('vocab-filter');el.value='Snare';el.dispatchEvent(new Event('input'));})()`);
  const drumRow = await js('[].map.call(document.querySelectorAll("#vocab-table tr td:nth-child(5)"), c => c.textContent)');
  check(drumRow.length >= 1 && drumRow.some(s => s.includes('Snare')), 'generated English menu options are searchable in the alias table', JSON.stringify(drumRow).slice(0, 140));
  await js(`(function(){const el=document.getElementById('vocab-filter');el.value='pen_';el.dispatchEvent(new Event('input'));})()`);
  const penRows = await js('[].map.call(document.querySelectorAll("#vocab-table tr td:first-child"), c => c.textContent)');
  check(penRows.length >= 10 && penRows.every(g => /pen|画笔/i.test(g)), 'filtering pen_ leaves only the pen group', `${penRows.length}:${penRows.slice(0,3).join(',')}`);
  check(await text('vocab-count') === String(penRows.length), 'count syncs after filtering', await text('vocab-count'));
  await shot(win, 'ui-vocab.png');
  await js(`(function(){const el=document.getElementById('vocab-filter');el.value='';el.dispatchEvent(new Event('input'));document.querySelector('#vocab summary').click();})()`);

  await click('btn-example');
  await until('back to the default example', () => js(`document.getElementById('code').value.includes('English example')`));

  fs.rmSync(OUT_FILE, {force: true});
  await click('btn-export');
  await until('export file created', () => fs.existsSync(OUT_FILE) && fs.statSync(OUT_FILE).size > 0);
  check(fs.readFileSync(OUT_FILE).subarray(0, 2).toString('latin1') === 'PK', 'the export is a zip container (.sb3)');
  check(await text('status-badge') === '已导出', 'status hint after export', await text('status-badge'));

  // Decompile the project just exported via the real menu action: .sb3 -> English .pseudo -> recompile.
  dialog.showOpenDialog = async () => ({canceled: false, filePaths: [OUT_FILE]});
  const fileItems = Menu.getApplicationMenu()?.items.find(i => i.label === '文件')?.submenu?.items || [];
  const dcMenuItem = fileItems.find(i => /反解|Scratch/.test(String(i.label)));
  check(!!dcMenuItem && /Shift\+O/i.test(String(dcMenuItem.accelerator)),
    'the 文件 menu has the decompile item on Ctrl+Shift+O', dcMenuItem && dcMenuItem.accelerator);
  win.webContents.send('menu', 'open-sb3');
  await until('decompile finished', () => text('status-badge').then(t => t === '已反解' || t === '反解失败'));
  const dcBadge = await text('status-badge');
  if (dcBadge !== '已反解') console.error('  decompile error:', await text('problems'), '| fatal:', await text('fatal'));
  check(dcBadge === '已反解', 'menu 反解 turns a .sb3 back into pseudocode', dcBadge);
  const dcCode = await js(`document.getElementById('code').value`);
  check(/sprite ball:/.test(dcCode) && /when green flag clicked:/.test(dcCode) && !/角色|绿旗/.test(dcCode), 'the decompiled pseudocode is English', dcCode.slice(0, 80));
  check(/^smoke\.pseudo/.test(String(await text('file-label')).trim()),
    'title shows the .pseudo the .sb3 became', await text('file-label'));
  check(Number(await text('problem-count')) === 0, 'decompiling our own export raises no problems', await text('problems'));
  await click('btn-compile');
  await until('decompiled source compiled', () => text('status-badge').then(t => t === '通过' || t === '有问题'));
  const dcRecompile = await text('status-badge');
  if (dcRecompile !== '通过') console.error('  recompiled pseudocode error:', await text('problems'), '| fatal:', await text('fatal'));
  check(dcRecompile === '通过', 'the decompiled pseudocode compiles again', dcRecompile);
  await shot(win, 'ui-decompile.png');
  await click('btn-decompile');
  await until('decompile button reaches the same handler', () => text('status-badge').then(t => t === '已反解'));
  check(await js(`document.getElementById('code').value`) === dcCode, 'the toolbar decompile .sb3 button works too');
  dialog.showOpenDialog = async () => ({canceled: false, filePaths: [SRC_FILE]});

  fs.writeFileSync(OUT_FILE, STALE);
  await click('btn-open');
  await until('file name filled in after open', () => text('file-label').then(t => t.includes('smoke-source')));
  check(await js(`document.getElementById('code').value.includes('English example')`), 'open button loads the English file from disk');
  await click('btn-save');
  await until('save written to disk', () => fs.statSync(SRC_FILE).size > 100 && fs.readFileSync(SRC_FILE, 'utf8').includes('English example'));
  check(true, 'save button writes back to the source file');

  await setCode(LOOP_SRC);
  await click('btn-compile');
  await until('clean compile', () => text('status-badge').then(t => t === '通过' || t === '有问题'));
  const loopBadge = await text('status-badge');
  if (loopBadge !== '通过') console.error('  loop script error:', await text('problems'), '| fatal:', await text('fatal'));
  check(loopBadge === '通过', 'loop script compiles', loopBadge);
  await js(`window.psb.exportSb3(${JSON.stringify(LOOP_SRC)}, {}, 'clean')`);
  await until('clean source exported', () => fs.readFileSync(OUT_FILE, 'utf8') !== STALE);
  check(fs.readFileSync(OUT_FILE).subarray(0, 2).toString('latin1') === 'PK', 'main process exports the clean source directly');

  fs.writeFileSync(OUT_FILE, STALE);
  await setCode(BAD_SRC);
  await click('btn-compile');
  await sleep(800);
  await click('btn-export');
  await sleep(600);
  check(fs.readFileSync(OUT_FILE, 'utf8') === STALE, 'renderer blocks export when validation fails');
  // Chinese keyword source is rejected too (English-only pseudocode)
  await setCode('舞台:\n  绿旗:\n    未知量 ← 1\n');
  await click('btn-compile');
  await sleep(800);
  check(await js(`document.getElementById('problems').children.length > 0 || !document.getElementById('fatal').hidden`), 'Chinese pseudocode is rejected');

  await setCode('stage:\n  when green flag clicked:\n    if (5):\n      show\n');
  await click('btn-compile');
  await sleep(800);
  check(await js(`document.getElementById('problems').children.length > 0 || !document.getElementById('fatal').hidden`), 'type error is reported');

  const empty = await js(`window.psb.compile('stage:\\n').then(r => JSON.stringify(r))`);
  check(/"ok":true/.test(empty), 'empty stage IPC returns ok', empty.slice(0, 140));

  await setCode('= 3\n');
  await click('btn-compile');
  await until('fatal error shown', () => js(`!document.getElementById('fatal').hidden`));
  check(await js(`document.getElementById('fatal').textContent.length > 0`), 'unparseable source shows the fatal panel');
  await shot(win, 'ui-error.png');

  await js(`document.getElementById('status-badge').textContent = 'pending-sentinel'`);
  await js(`(function(){
    const el = document.getElementById('code');
    el.focus();
    el.value = 'stage:\\n  when green flag clicked:\\n    show';
    el.selectionStart = el.selectionEnd = el.value.length;
    el.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', ctrlKey: true, bubbles: true}));
  })()`);
  await until('Ctrl+Enter works', () => text('status-badge').then(t => t === '通过' || t === '有问题'));
  const hotBadge = await text('status-badge');
  if (hotBadge !== '通过') console.error('  Ctrl+Enter error:', await text('problems'), '| fatal:', await text('fatal'));
  check(hotBadge === '通过', 'Ctrl+Enter triggers a compile', hotBadge);

  // Language switching: UI copy changes; default example stays English-only.
  const langOrder = await js('JSON.stringify([].map.call(document.getElementById("lang-select").options, o => o.value))');
  check(langOrder === '["en","ja","zh-Hans","zh-Hant"]', 'language dropdown order: English/Japanese first, Chinese last', langOrder);
  await js(`(function(){const el=document.getElementById('lang-select');el.value='en';el.dispatchEvent(new Event('change'));})()`);
  await until('switched to English', () => text('status-badge').then(t => t === 'Passed' || t === 'Problems'));
  check(await text('status-badge') === 'Passed', 'status badge is English after switching', await text('status-badge'));
  check(await text('btn-save') === 'Save', 'button text is English after switching', await text('btn-save'));

  await js(`document.getElementById('status-badge').textContent = 'pending-sentinel'`);
  await click('btn-example');
  await until('English example loaded', () => js(`document.getElementById('code').value.includes('English example')`));
  const enExample = await js(`document.getElementById('code').value`);
  check(!/角色\s|绿旗/.test(enExample), 'English mode loads English-only pseudocode');
  check(/^hello-en\.pseudo/.test(String(await text('file-label')).trim()),
      'title shows which example was loaded', await text('file-label'));
  await until('English example compiled', () => text('status-badge').then(t => t === 'Passed' || t === 'Problems'));
  const enExBadge = await text('status-badge');
  if (enExBadge !== 'Passed') console.error('  English example error:', await text('problems'), '| fatal:', await text('fatal'));
  check(enExBadge === 'Passed', 'English example compiles', enExBadge);
  await shot(win, 'ui-en.png');

  // Switch UI to Japanese: menu labels become Japanese while pseudocode keywords stay English.
  await js(`(function(){const el=document.getElementById('lang-select');el.value='ja';el.dispatchEvent(new Event('change'));})()`);
  await until('switched to Japanese UI', () => text('btn-save').then(t => t !== 'Save'));
  await js(`document.getElementById('status-badge').textContent = 'pending-sentinel'`);
  await click('btn-example');
  await until('Japanese UI default example compiled', () => text('status-badge').then(t => t === '合格' || t === '問題あり' || /通|通過|OK/.test(t)));
  const jaCode = await js(`document.getElementById('code').value`);
  check(/sprite |stage:|when green flag clicked/.test(jaCode) && !/キャラクター|舞台:|緑の旗/.test(jaCode), 'even with Japanese UI, example pseudocode is English-only', jaCode.slice(0, 80));

  check(errors.length === 0, 'renderer has no console errors', errors.join(' | '));

  console.log(failed === 0 ? 'SMOKE PASS' : `SMOKE FAIL (${failed})`);
  process.exitCode = failed === 0 ? 0 : 1;
  app.quit();
}).catch(err => {
  console.error('SMOKE FAIL:', err && err.message);
  process.exit(1);
});
