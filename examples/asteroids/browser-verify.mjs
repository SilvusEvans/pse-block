// 《小行星》真 TurboWarp 网页验证。
//
// 分工：`node examples/asteroids/verify.mjs` 用 headless scratch-vm 证明"逻辑对"，但它证明不了
// 三件事 —— 真实像素碰撞（headless 没有 renderer，isTouchingSprite 恒为 false）、监视器 HUD 是否
// 真的画在表头上、以及背景畸变在屏幕上是否看得见。这里用本地 Edge 打开 turbowarp.org/editor，
// 注入 out/asteroids.sb3，用真键盘驱动，把这三件事补上并留下截图。
//
// 依赖 playwright-core（不在本仓库 package.json 里，属本地开发工具）：
//   装在 C:/Users/admin/.workbuddy-ai/binaries/node/workspace
// 运行：node examples/asteroids/browser-verify.mjs [sb3]
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

// 本机 shell 继承了指向死代理的 https_proxy，浏览器和 node 都要显式清掉
for (const k of ['http_proxy', 'https_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY']) delete process.env[k];

const require = createRequire('C:/Users/admin/.workbuddy-ai/binaries/node/workspace/package.json');
const {chromium} = require('playwright-core');

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..', '..');
const SB3 = process.argv[2] || path.join(repo, 'out', 'asteroids.sb3');
const SHOTS = path.join(repo, 'out');
const b64 = fs.readFileSync(SB3).toString('base64');

let pass = 0, fail = 0;
const ok = (c, m, extra = '') => {
  if (c) { pass++; console.log('  ✓ ' + m); }
  else { fail++; console.log('  ✗ ' + m + (extra ? '  -> ' + extra : '')); }
};

// evaluateHandle（不是 evaluate）才能拿到 DOM 节点句柄
const stageCanvas = async pg => {
  const h = await pg.evaluateHandle(() => {
    const cs = [...document.querySelectorAll('canvas')];
    return cs.find(c => c.width === 480 && c.height === 360) || cs.find(c => c.width >= 400 && c.width <= 640) || null;
  });
  return h.asElement();
};

// 读舞台全局 / 某角色的私有变量，都在页面里做，别把大对象传回 node
const gvar = n => pg.evaluate(nm => {
  const v = Object.values(window.vm.runtime.getTargetForStage().variables).find(x => x.name === nm);
  return v && v.value;
}, n);
const tvar = (sprite, name) => pg.evaluate(([s, n]) => {
  const t = window.vm.runtime.targets.find(x => x.isOriginal && x.getName() === s);
  const v = t && Object.values(t.variables).find(x => x.name === n);
  return v && v.value;
}, [sprite, name]);
const clones = n => pg.evaluate(nm => window.vm.runtime.targets
  .filter(t => t.getName() === nm && !t.isOriginal && t.visible)
  .map(t => ({x: t.x, y: t.y})), n);

const browser = await chromium.launch({executablePath: EDGE, args: ['--no-proxy-server', '--disable-gpu'], headless: false});
const pg = await browser.newPage({viewport: {width: 1280, height: 900}});
const consoleErrors = [];
pg.on('pageerror', e => consoleErrors.push(String(e)));
pg.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
pg.on('crash', () => console.log('   [crash] 页面崩溃'));

console.log('打开 TurboWarp 编辑器…');
await pg.goto('https://turbowarp.org/editor', {waitUntil: 'domcontentloaded', timeout: 120000});
await pg.waitForFunction(() => window.vm && window.vm.runtime, null, {timeout: 120000});
await pg.waitForTimeout(2500);

console.log('注入 .sb3…');
await pg.evaluate(async b => {
  const bin = atob(b);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  await window.vm.loadProject(arr.buffer);
}, b64);
await pg.waitForTimeout(2500);

console.log('\n[1] 导入：目标、本体可见性、监视器 HUD');
{
  const info = await pg.evaluate(() => {
    // TurboWarp 网页版的 getMonitorState() 返回的不是完整 Immutable，而是精简过的 map
    // （实测只有 map/dirty/get/has/set/delete/filter/empty/size/values/valueSeq/shallowClone，
    //  没有 forEach/toArray/toJS），而 data_variable 监视器的 id 就等于变量的 10 位十六进制 id，
    // 所以按变量 id 逐个 get 是唯一稳的读法。vm.toJSON() 在这份构建里返回**字符串**，
    // 之前当成对象用才读不到 monitors。
    const ms = window.vm.runtime.getMonitorState();
    const st = window.vm.runtime.getTargetForStage();
    const monitors = Object.values(st.variables)
      .map(v => {
        const m = ms.get(v.id);
        return m && {name: v.name, mode: m.mode, x: m.x, y: m.y, visible: m.visible, value: m.value, pvar: m.params && m.params.VARIABLE};
      })
      .filter(Boolean);
    const parsed = JSON.parse(window.vm.toJSON());
    // GUI 表头是 canvas 之外的 DOM 覆盖层：注入路径同样会画出来（实测 14 个 monitor 节点），
    // 所以这条也值得断言 —— 它证明 monitors[] 不只是被 VM 收下，还真的驱动了表头。
    const hud = {monitorEls: document.querySelectorAll('[class*="monitor"]').length, text: /分数/.test(document.body.innerText)};
    // 旋转支点：矢量造型绕 viewBox 中心转，rotationCenter 就是那个点（单位是 costume 像素）
    const rot = window.vm.runtime.targets
      .filter(t => t.isOriginal && ['飞船', '小行星'].includes(t.getName()))
      .map(t => ({n: t.getName(), c: t.getCostumes().map(k => [k.name, k.rotationCenterX, k.rotationCenterY])}));
    return {
      names: window.vm.runtime.targets.map(t => t.getName()),
      visibleAtOpen: window.vm.runtime.targets.filter(t => t.isOriginal && !t.isStage && t.visible).map(t => t.getName()),
      rot,
      monitors,
      toJSONMonitors: (parsed.monitors || []).length,
      toJSONType: typeof window.vm.toJSON(),
      hud
    };
  });
  ok(info.names.length === 7, `7 个目标 (实际 ${info.names.length})`, JSON.stringify(info.names));
  ok(JSON.stringify(info.visibleAtOpen) === JSON.stringify(['飞船']),
    `打开工程（没按绿旗）时只有 飞船 可见 (实际 ${JSON.stringify(info.visibleAtOpen)})`);
  const mon = Object.fromEntries(info.monitors.map(m => [m.name, m]));
  // 飞船 的图形现在左右对称于画布中心（-19…19），所以支点 = 船体中心；两张造型的支点还必须一致，
  // 否则 换成造型(推进中+1) 一按推进器整艘船就跳。小行星 三张的支点各自是画布中心。
  {
    const byName = Object.fromEntries(info.rot.map(r => [r.n, r.c]));
    const [shipHull, shipFlame] = byName['飞船'] || [];
    ok(shipHull && shipHull[1] === 22 && shipHull[2] === 16, `飞船 造型 1 的支点 = 画布中心 (22,16)`, JSON.stringify(shipHull));
    ok(shipFlame && shipFlame[1] === 44 && shipFlame[2] === 16,
      `火焰 支点 (44,16) 也在同一物理点（画布加宽到 88，中心仍是船原点）`, JSON.stringify(shipFlame));
    const want = {'小行星大': [38, 35], '小行星中': [22, 20], '小行星小': [11, 10]};
    const rockBad = (byName['小行星'] || []).filter(c => {
      const w = want[c[0]];
      return !w || Math.abs(c[1] - w[0]) > 1 || Math.abs(c[2] - w[1]) > 1;
    });
    ok(rockBad.length === 0, `三档行星造型的支点都对得上画布尺寸`, JSON.stringify(byName['小行星']));
  }
  ok(info.monitors.length === 11, `TurboWarp 的 VM 认下 11 个监视器 (实际 ${info.monitors.length})`, JSON.stringify(info.monitors));
  ok(info.toJSONMonitors === 11, `vm.toJSON() 反序列化回来的 monitors[] 也是 11 条 (实际 ${info.toJSONMonitors}，${info.toJSONType})`);
  ok(info.hud.monitorEls > 0 && info.hud.text,
    `表头 DOM 里真的画出了监视器（monitor 节点 ${info.hud.monitorEls} 个，页面文本含"分数"）`, JSON.stringify(info.hud));

  ok(mon['显示分数'] && mon['显示分数'].mode === 'large' && mon['显示分数'].x === 12 && mon['显示分数'].visible === true && mon['显示分数'].value === 0,
    `显示分数 是 (12,12) 的"大"监视器，初值 0 且默认可见（HUD 读缓动值）`, JSON.stringify(mon['显示分数']));
  ok(mon['分数'] && mon['分数'].visible === false,
    `分数 本体降为簿记变量，监视器隐藏`, JSON.stringify(mon['分数']));
  ok(mon['消息'] && mon['消息'].mode === 'large' && mon['消息'].visible === false,
    `消息 默认隐藏（第一个脚本的决定权守住了）`, JSON.stringify(mon['消息']));
  ok(mon['命数'] && mon['命数'].value === 3 && mon['等级'] && mon['等级'].value === 1,
    `监视器初值跟变量声明默认值一致（命数 ${mon['命数'] && mon['命数'].value}，等级 ${mon['等级'] && mon['等级'].value}）`);
  if (!info.hud.monitorEls || !info.hud.text) console.log(`     GUI 表头 DOM：monitor 节点 ${info.hud.monitorEls} 个，页面文本含"分数"：${info.hud.text}`);
  // 声音素材"就绪"没法直接查内部缓存（TurboWarp 把 scratch-audio 换成了自家 engine，soundBank 里
  // 没有 bufferStore），所以改用行为探针：给四个角色的 soundBank.playSound 包一层记录器，
  // 后面真按空格/真撞船时断言 激光/沉船 确实被播放调用，且全程无 JS 错误 = 素材真的被解码接走。
  const wrap = await pg.evaluate(() => {
    const want = {时钟: ['升级', '游戏结束'], 飞船: ['沉船'], 小行星: ['爆炸'], 子弹: ['激光']};
    window.__snd = [];
    for (const [name, names] of Object.entries(want)) {
      const t = window.vm.runtime.targets.find(x => x.isOriginal && x.getName() === name);
      const meta = t && t.sprite.sounds ? t.sprite.sounds.map(s => s.name).sort() : [];
      if (JSON.stringify(meta) !== JSON.stringify([...names].sort())) return `素材清单不符: ${name} -> ${JSON.stringify(meta)}`;
      if (!t.sprite.soundBank || typeof t.sprite.soundBank.playSound !== 'function') return `${name} 没有 soundBank.playSound`;
      const byId = Object.fromEntries(t.sprite.sounds.map(s => [s.soundId, s.name]));
      const bank = t.sprite.soundBank;
      const orig = bank.playSound.bind(bank);
      bank.playSound = (target, soundId) => {
        window.__snd.push(`${name}:${byId[soundId] || soundId}`);
        return orig(target, soundId);
      };
    }
    return true;
  });
  ok(wrap === true, '4 个角色的声音素材清单正确，playSound 记录器已挂上', String(wrap));
  const el = await stageCanvas(pg);
  if (el) {
    const box = await el.boundingBox();
    // 监视器是 canvas 之外的 DOM 覆盖层，所以截图要连表头一起裁
    await pg.screenshot({
      path: path.join(SHOTS, 'asteroids-turbowarp-打开工程.png'),
      clip: {x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 150), width: box.width + 16, height: box.height + 158}
    });
    console.log('  截图: out/asteroids-turbowarp-打开工程.png');
  }
}

console.log('\n[2] 绿旗 + 真键盘');
await pg.evaluate(() => window.vm.greenFlag());
await pg.waitForTimeout(1500);
{
  const wave = await gvar('在场小行星');
  const cs = await clones('小行星');
  ok(wave === 3 && cs.length === 3, `第一波 3 颗行星并且都画得出来 (簿记 ${wave}，可见克隆 ${cs.length})`);
  ok(await gvar('进行中') === 1, '进行中 = 1');
}
{
  const dir0 = await pg.evaluate(() => window.vm.runtime.targets.find(t => t.isOriginal && t.getName() === '飞船').direction);
  await pg.keyboard.down('ArrowRight');
  await pg.waitForTimeout(500);
  await pg.keyboard.up('ArrowRight');
  const dir1 = await pg.evaluate(() => window.vm.runtime.targets.find(t => t.isOriginal && t.getName() === '飞船').direction);
  ok(dir1 !== dir0, `真键盘右转 ${dir0.toFixed(1)} → ${dir1.toFixed(1)}`);
  await pg.waitForTimeout(400);
  const still = await pg.evaluate(() => window.vm.runtime.targets.find(t => t.isOriginal && t.getName() === '飞船').direction);
  ok(still !== dir1, `松手后仍在转过 ${dir1.toFixed(1)} → ${still.toFixed(1)}（角速度惯性）`);
}
{
  const p0 = await clones('小行星');
  const before = await gvar('船vx');
  await pg.keyboard.down('ArrowUp');
  await pg.waitForTimeout(700);
  await pg.keyboard.up('ArrowUp');
  const v = await pg.evaluate(() => {
    const st = window.vm.runtime.getTargetForStage();
    const g = n => Object.values(st.variables).find(x => x.name === n).value;
    const t = window.vm.runtime.targets.find(x => x.isOriginal && x.getName() === '飞船');
    return {vx: g('船vx'), vy: g('船vy'), dir: t.direction, x: t.x, y: t.y};
  });
  const dot = v.vx * Math.sin(v.dir * Math.PI / 180) + v.vy * Math.cos(v.dir * Math.PI / 180);
  ok(dot > 0, `推进方向与船头一致（点积 ${dot.toFixed(3)}，方向 ${v.dir.toFixed(1)}°）`);
  ok(v.vx !== before || Math.hypot(v.x, v.y) > 1, `船真的在动（船vx ${before} → ${v.vx.toFixed(3)}，位置 ${v.x.toFixed(1)},${v.y.toFixed(1)}）`);
  await pg.waitForTimeout(500);
  const damp = await gvar('船vx');
  ok(Math.abs(damp) <= Math.abs(v.vx) + 1e-9, `松手后被阻尼衰减 ${v.vx.toFixed(3)} → ${damp.toFixed(3)}`);
  ok(p0.length === 3, '行星没被误删');
}
{
  // "越打越小"的另一半证据在屏幕上：真机里核对每颗克隆的 尺寸 与它当前造型号（应取第 4-尺寸 张）
  const rockInfo = await pg.evaluate(() => {
    const names = window.vm.runtime.targets
      .find(t => t.isOriginal && t.getName() === '小行星').getCostumes().map(c => c.name);
    return window.vm.runtime.targets
      .filter(t => t.getName() === '小行星' && !t.isOriginal && t.visible)
      .map(t => ({
        size: Object.values(t.variables).find(v => v.name === '尺寸').value,
        cos: t.currentCostume + 1,
        art: names[t.currentCostume]
      }));
  });
  const cosBad = rockInfo.filter(r => r.cos !== 4 - r.size);
  ok(rockInfo.length > 0 && cosBad.length === 0,
    `真机上每颗行星都画成自己 尺寸 对应的那张图（不匹配的 ${JSON.stringify(cosBad)}）`, JSON.stringify(rockInfo));

  // 45° + 推进中定妆一张，肉眼核对"绕自己的中心转、火焰贴在船尾"
  await pg.evaluate(() => {
    const s = window.vm.runtime.targets.find(t => t.isOriginal && t.getName() === '飞船');
    s.setDirection(45);
    s.setXY(-150, -90);
  });
  await pg.keyboard.down('ArrowUp');
  await pg.waitForTimeout(160);
  const el2 = await stageCanvas(pg);
  if (el2) {
    await el2.screenshot({path: path.join(SHOTS, 'asteroids-turbowarp-飞船姿态.png')});
    console.log('  截图: out/asteroids-turbowarp-飞船姿态.png');
  }
  await pg.keyboard.up('ArrowUp');
}
{
  await pg.keyboard.down(' ');
  await pg.waitForTimeout(300);
  await pg.keyboard.up(' ');
  const bs = await clones('子弹');
  ok(bs.length >= 1, `空格发射：画得出来的子弹克隆 ${bs.length} 个`);
  ok(await gvar('在场子弹') >= 1, `在场子弹 计数 ${await gvar('在场子弹')}`);
  await pg.waitForTimeout(150);
  {
    const played = await pg.evaluate(() => window.__snd.slice());
    ok(played.includes('子弹:激光'), `空格真的把 激光 送进了 TurboWarp 的音频引擎`, JSON.stringify(played));
  }
}

console.log('\n[3] 真实像素碰撞（headless 验不了的那部分）');
{
  // 上一节用真键盘把船开走了，这里先把船钉在圆心、速度清零：
  // 碰撞判定是逐帧的，船和行星都在动时 60ms 的采样窗口容易错过重叠。
  await pg.evaluate(() => {
    const ship = window.vm.runtime.targets.find(t => t.isOriginal && t.getName() === '飞船');
    const sv = n => Object.values(ship.variables).find(x => x.name === n);
    sv('速度x').value = 0; sv('速度y').value = 0; sv('角速度').value = 0;
    ship.setXY(0, 0);
  });
  const lives0 = await gvar('命数');
  let lives1 = lives0;
  let px = 0, ghost = 0, hit = false, trace = [], extra = 0;
  let flashMax = 0, flashVisN = 0;
  let flashShot = null;
  const el0 = await stageCanvas(pg);
  for (let i = 0; i < 40 && (!hit || extra < 30); i++) {
    // 把所有可见行星都按到船身上（只搬一颗的话，它可能正好在这帧被分裂/删除）
    await pg.evaluate(() => {
      const ship = window.vm.runtime.targets.find(t => t.isOriginal && t.getName() === '飞船');
      window.vm.runtime.targets
        .filter(t => t.getName() === '小行星' && !t.isOriginal && t.visible)
        .forEach(r => r.setXY(ship.x + 3, ship.y + 3));
    });
    // 40ms 轮询：白闪只活 ~330ms，150ms 的步长会把整个闪漏掉（headless 那边同理要密采样）
    await pg.waitForTimeout(40);
    const s = await pg.evaluate(() => {
      const st = window.vm.runtime.getTargetForStage();
      const ship = window.vm.runtime.targets.find(t => t.isOriginal && t.getName() === '飞船');
      const fl = window.vm.runtime.targets.find(t => t.isOriginal && t.getName() === '白闪');
      const gv = n => Object.values(st.variables).find(x => x.name === n).value;
      const fv = Object.values(fl.variables).find(x => x.name === '闪光强度');
      return {
        lives: gv('命数'),
        px: Math.max(st.effects.pixelate || 0, st.effects.mosaic || 0),
        ghost: ship.effects.ghost || 0,
        inv: gv('无敌到'),
        flash: fv ? fv.value : -1,
        flashVis: fl.visible
      };
    });
    px = Math.max(px, s.px);
    ghost = Math.max(ghost, s.ghost);
    flashMax = Math.max(flashMax, s.flash);
    // 记录阈值 30 而不是 40：闪光按 0.75/帧 衰减，40ms 轮询采到的第二帧往往已经掉到 38.8，
    // 用 40 当门会把它当成"没看见"——采到任意一帧可见的强闪光就足以证明"盖过屏"这一半。
    if (s.flashVis && s.flash > 30) {
      flashVisN++;
      if (!flashShot && el0) { flashShot = path.join(SHOTS, 'asteroids-turbowarp-白闪帧.png'); await el0.screenshot({path: flashShot}); }
    }
    if (i < 5 || (s.lives < lives0 && extra < 6)) trace.push(`#${i} 命数 ${s.lives} 特效 ${s.px.toFixed(2)} 虚像 ${s.ghost} 闪光 ${s.flash.toFixed(1)}${s.flashVis ? '/见' : ''}`);
    if (s.lives < lives0) {
      if (!hit) { hit = true; }
      extra++;
      lives1 = s.lives;
    }
  }
  trace.forEach(l => console.log('     ' + l));
  ok(hit, `撞上行星真的扣命 ${lives0} → ${lives1}（TurboWarp 的像素碰撞，headless 里恒为 false）`);
  {
    const played = await pg.evaluate(() => window.__snd.slice());
    ok(played.includes('飞船:沉船'), `撞船把 沉船 音效送进了音频引擎`, JSON.stringify(played.slice(-6)));
  }
  ok(px > 0, `撞击把背景特效推上去了：像素化/马赛克 峰值 ${px.toFixed(2)}`);
  if (px > 0) {
    const el = await stageCanvas(pg);
    if (el) { await el.screenshot({path: path.join(SHOTS, 'asteroids-turbowarp-震屏帧.png') }); console.log('  截图: out/asteroids-turbowarp-震屏帧.png'); }
  }
  ok(ghost > 0, `无敌期船体在闪（虚像峰值 ${ghost.toFixed(0)}）`);
  ok(flashMax > 40 && flashVisN >= 1, `沉船白闪真的盖过屏：闪光强度峰值 ${flashMax.toFixed(1)}，可见采样 ${flashVisN} 次（headless 的近似碰撞测不到"看得见"这一半）`);
  if (flashShot) console.log('  截图: out/asteroids-turbowarp-白闪帧.png');
  {
    let flashGone = false;
    for (let i = 0; i < 20 && !flashGone; i++) {
      flashGone = await pg.evaluate(() => {
        const fl = window.vm.runtime.targets.find(t => t.isOriginal && t.getName() === '白闪');
        return Object.values(fl.variables).find(x => x.name === '闪光强度').value === 0 && !fl.visible;
      });
      if (!flashGone) await pg.waitForTimeout(60);
    }
    ok(flashGone, '白闪衰减完自己 隐藏，不留残影');
  }
}

console.log('\n[4] 暂停 / 环绕 / 结束');
{
  // 用 down/up 按住 150ms，不用 press()：暂停是 每帧 轮询 按键按下("p")，
  // press() 的 10ms 短按会在两次轮询之间来回去掉，真机上玩家轻轻一按也会漏（见 references/game-feel.md）
  await pg.keyboard.down('p');
  await pg.waitForTimeout(150);
  await pg.keyboard.up('p');
  await pg.waitForTimeout(500);
  const paused = await gvar('进行中');
  ok(paused === 0, `真按 P 暂停：进行中 = ${paused}`);
  const a0 = await clones('小行星');
  await pg.waitForTimeout(400);
  const a1 = await clones('小行星');
  const moved = a1.filter((c, i) => a0[i] && (c.x !== a0[i].x || c.y !== a0[i].y)).length;
  ok(moved === 0, `暂停时行星静止（动的有 ${moved} 个）`);
  await pg.keyboard.down('p');
  await pg.waitForTimeout(150);
  await pg.keyboard.up('p');
  await pg.waitForTimeout(900);
  ok(await gvar('进行中') === 1, '再按 P 恢复（暂停开关在门外面）');

  await pg.evaluate(() => {
    const ship = window.vm.runtime.targets.find(t => t.isOriginal && t.getName() === '飞船');
    const st = window.vm.runtime.getTargetForStage();
    Object.values(ship.variables).find(v => v.name === '速度y').value = 0;
    Object.values(ship.variables).find(v => v.name === '速度x').value = 6;
    ship.setXY(236, 0);
    Object.values(st.variables).find(x => x.name === '船x').value = 236;
  });
  await pg.waitForTimeout(500);
  const xw = await pg.evaluate(() => window.vm.runtime.targets.find(t => t.isOriginal && t.getName() === '飞船').x);
  ok(xw < 0, `取余环绕在真机上成立：x 236 → ${xw.toFixed(1)}`);

  await pg.evaluate(() => {
    const st = window.vm.runtime.getTargetForStage();
    Object.values(st.variables).find(x => x.name === '命数').value = 1;
  });
  let over = false;
  for (let i = 0; i < 40 && !over; i++) {
    await pg.evaluate(() => {
      const ship = window.vm.runtime.targets.find(t => t.isOriginal && t.getName() === '飞船');
      window.vm.runtime.targets
        .filter(t => t.getName() === '小行星' && !t.isOriginal && t.visible)
        .forEach(r => r.setXY(ship.x + 3, ship.y + 3));
      const st = window.vm.runtime.getTargetForStage();
      // 无敌期一过就允许再撞，别等太久
      Object.values(st.variables).find(x => x.name === '无敌到').value = 0;
    });
    await pg.waitForTimeout(150);
    over = await gvar('进行中') === 0;
  }
  ok(over, `最后一条命扣完：进行中 = ${await gvar('进行中')}，消息 = "${await gvar('消息')}"`);
  {
    const played = await pg.evaluate(() => window.__snd.slice());
    ok(played.includes('时钟:游戏结束'), `GAME OVER 的 游戏结束 音效被 时钟 播放（Part6 "完整游戏"的收尾反馈）`);
  }
  const msgOn = await pg.evaluate(() => {
    const ms = window.vm.runtime.getMonitorState();
    const st = window.vm.runtime.getTargetForStage();
    const id = Object.values(st.variables).find(x => x.name === '消息').id;
    const m = ms.get(id);
    return m && m.visible;
  });
  ok(msgOn === true, 'GAME OVER 的 消息 监视器被点亮（DOM 上真的出现表头）');
  {
    const conv = await pg.evaluate(() => {
      const st = window.vm.runtime.getTargetForStage();
      const gv = n => Object.values(st.variables).find(x => x.name === n).value;
      return {s: gv('分数'), d: gv('显示分数')};
    });
    ok(conv.d === conv.s, `游戏结束时 显示分数 已追上真分数（显示 ${conv.d} / 实际 ${conv.s}；缓动在 进行中 门外，暂停/结束都不耽误收敛）`);
  }
  const left = await clones('小行星');
  ok(left.length === 0, `克隆体自己清场（场上还剩 ${left.length}）`);
  await pg.screenshot({path: path.join(SHOTS, 'asteroids-turbowarp-结束.png')});
  console.log('  截图: out/asteroids-turbowarp-结束.png');
}

const real = consoleErrors.filter(e => !/favicon|ERR_|net::|Failed to load resource|No storage|storage/i.test(e));
ok(real.length === 0, '无 JS 运行时错误', real.slice(0, 3).join(' | '));

console.log(`\n===== TurboWarp 实跑：通过 ${pass} 项，失败 ${fail} 项 =====`);
await browser.close();
process.exit(fail ? 1 : 0);
