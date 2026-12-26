// 《小行星》实跑验证：不是"块画出来了"，而是"在真 scratch-vm 里玩起来手感对"。
// 覆盖：监视器 HUD、波次生成、非线性移动（sin/cos 分解、阻尼、限速、转动惯量）、屏幕环绕、
// 子弹飞行与到期与上限、击中分裂与计分、分数缓动计数器、撞击扣命/震屏（背景特效）/白闪/无敌、
// 暂停、游戏结束清场；音效是静态断言（headless 没有 soundBank，播放声音会静默跳过——
// 正因为如此游戏里才只用非阻塞的 播放声音：播放声音并等待 在这里会把整条脚本卡死）。
import fs from 'fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';
import {buildFromSource} from '../../src/build.js';

const require = createRequire(import.meta.url);
const VM = require('scratch-vm').default || require('scratch-vm');
const dir = path.dirname(fileURLToPath(import.meta.url));
const src = fs.readFileSync(path.join(dir, 'asteroids-zh-Hans.pseudo'), 'utf8');
const r = await buildFromSource(src, {baseDir: dir});
if (r.problems.length) { console.error('PROBLEMS:', r.problems); process.exit(1); }
// 这个工程不该产生任何警告（用了 镜头 之类的空操作积木就会在这里暴露）
if (r.warnings.length) { console.error('WARNINGS:', r.warnings); process.exit(1); }

const vm = new VM();
await vm.loadProject(r.buffer);
vm.runtime.currentStepTime = 32;
const errors = [];
vm.runtime.on('PROJECT_RUN_ERROR', e => errors.push(e && (e.message || String(e))));

const stage = () => vm.runtime.getTargetForStage();
// headless 的 scratch-vm 没有 renderer，isTouchingSprite 一律返回 false
// （bundle 里：`if (!firstClone || !this.renderer) return false`），所以 碰到 在 Node 里永远不成立。
// 这里装一个圆形近似的碰撞模型：它验证的是"命中之后的逻辑"（分裂、计分、扣命、无敌、清场），
// 像素级的真实碰撞由 TurboWarp 网页导入那一步负责，两边合起来才算验过。
const RADIUS = {飞船: 12, 子弹: 3, 火花: 5};
// 小行星 的三个半径取自素材本身：SVG 多边形离原点最远的顶点（大 34.4 / 中 18.9 / 小 8.2），
// 由下面 assertAssetGeometry() 从 assets/ 里真读出来对照，别凭印象填。
// 索引 = 尺寸：1=小、2=中、3=大（计分 (4-尺寸)*5 与 造型号 4-尺寸 都以此为基准）
const ROCK_R = [0, 8, 19, 34];
const radiusOf = t => {
  const name = t.getName();
  if (name !== '小行星') return RADIUS[name] || 10;
  const s = Object.values(t.variables).find(v => v.name === '尺寸');
  return ROCK_R[s ? s.value : 3];
};
Object.getPrototypeOf(stage()).isTouchingSprite = function (name) {
  const r1 = radiusOf(this);
  return this.runtime.targets.some(o =>
    o !== this && o.getName() === name && o.visible &&
    (o.x - this.x) ** 2 + (o.y - this.y) ** 2 < (r1 + radiusOf(o)) ** 2);
};

const gvar = n => Object.values(stage().variables).find(x => x.name === n);
const gset = (n, v) => { gvar(n).value = v; };
const sprite = n => vm.runtime.targets.find(t => t.isOriginal && t.getName() === n);
const ship = () => sprite('飞船');
const pvar = (t, n) => { const v = Object.values(t.variables).find(x => x.name === n); return v && v.value; };
const pvset = (t, n, v) => { Object.values(t.variables).find(x => x.name === n).value = v; };
const clones = n => vm.runtime.targets.filter(t => t.getName() === n && !t.isOriginal && t.visible);
const sleep = ms => new Promise(res => setTimeout(res, ms));
const press = (k, d) => vm.postIOData('keyboard', {key: k, isDown: d});
const speed = () => Math.hypot(gvar('船vx').value, gvar('船vy').value);
// 一帧 = 时钟 的 广播并等待 + 等待(0.02) ≈ 30ms 墙钟；用步数计时，
// 不要用 关卡冷却 之类的游戏内计数器（暂停/结束时它会停住）。
const step = async n => { for (let i = 0; i < n; i++) { vm.runtime._step(); await sleep(6); } };
const frames = n => step(n * 5);
const until = async (cond, maxFrames = 40) => {
  for (let i = 0; i < maxFrames * 5; i++) { vm.runtime._step(); await sleep(6); if (cond()) return true; }
  return false;
};
// 采样峰值：畸变、速度这类会衰减的量，只在看得到衰减曲线的过程中才测得到
const peak = async (n, get) => {
  let best = -Infinity;
  for (let i = 0; i < n * 5; i++) { vm.runtime._step(); await sleep(6); best = Math.max(best, get()); }
  return best;
};
// 把行星挪到角落，做纯运动测试时用，避免误撞
const parkRocks = () => clones('小行星').forEach((t, i) => t.setXY(-200 + i * 8, -150));
const freezeShip = () => { pvset(ship(), '速度x', 0); pvset(ship(), '速度y', 0); pvset(ship(), '角速度', 0); };

let ok = true;
const assert = (cond, msg) => { console.log((cond ? '✓' : '✗') + ' ' + msg); if (!cond) ok = false; };

// ---------- 1. 静态产物：monitors[] 是元数据，必须在 .sb3 里 ----------
const mon = Object.fromEntries(r.project.monitors.map(m => [m.params.VARIABLE, m]));
assert(r.project.monitors.length === 11, `工程带 11 个监视器 (实际 ${r.project.monitors.length})`);
assert(mon['显示分数'] && mon['显示分数'].mode === 'large' && mon['显示分数'].x === 12 && mon['显示分数'].y === 12 && mon['显示分数'].visible === true, `显示分数 = 大监视器 @ (12,12) 可见（HUD 读的是缓动值，不是 分数 本体）`);
assert(mon['分数'] && mon['分数'].visible === false, `分数 降为簿记变量，监视器明确隐藏`);
assert(mon['命数'] && mon['命数'].mode === 'default' && mon['命数'].visible === true, `命数 = 默认监视器 可见`);
assert(mon['消息'] && mon['消息'].mode === 'large' && mon['消息'].x === 150 && mon['消息'].visible === false, `消息 = 大监视器 @ (150,150) 默认隐藏（打开工程时不占屏幕）`);
assert(mon['在场小行星'] && mon['在场小行星'].visible === false, `簿记变量 在场小行星 明确隐藏`);
assert(r.project.monitors.every(m => m.opcode === 'data_variable' && m.id && !('script' in m)), `监视器都是 data_variable、带 id，且没有编译器的内部字段泄漏`);
// 打开工程（还没按绿旗）时，编辑器与打包播放器都会照画 targets[].visible，
// 克隆池的本体必须用 初始隐藏 落 false，否则五个本体全叠在 (0,0)
{
  const vis = r.project.targets.filter(t => !t.isStage && t.visible !== false).map(t => t.name);
  assert(JSON.stringify(vis) === JSON.stringify(['飞船']), `按绿旗前只有 飞船 可见（其余角色都写了 初始隐藏）(实际 ${JSON.stringify(vis)})`);
}
// 音效（griffpatch 合集 Part1/6 手法）：资产必须是合成好的 16-bit PCM wav，挂在"发声合理"的角色上
{
  const soundsOf = n => (r.project.targets.find(t => t.name === n).sounds || []).map(s => s.name).sort();
  const want = {时钟: ['升级', '游戏结束'], 飞船: ['沉船'], 小行星: ['爆炸'], 子弹: ['激光'], 火花: [], 白闪: []};
  for (const [n, ws] of Object.entries(want)) {
    assert(JSON.stringify(soundsOf(n)) === JSON.stringify([...ws].sort()), `${n} 的声音素材 = ${JSON.stringify(ws)}`);
  }
  const wavs = r.project.targets.flatMap(t => t.sounds || []);
  assert(wavs.length === 5 && wavs.every(s => s.md5ext.endsWith('.wav') && s.rate > 0 && s.sampleCount > 0),
    `5 条 wav 素材都带 rate/sampleCount（编译器 RIFF 解析过）`);
  const newTargets = r.project.targets.length;
  assert(newTargets === 7, `7 个目标（新增 白闪 盖屏角色排在最后 → 绘制在最上层）`);
  const order = r.project.targets.map(t => t.name);
  assert(order[order.length - 1] === '白闪', `白闪 是最后一个 sprite (顺序 ${JSON.stringify(order)})`);
}
// 素材几何：Scratch 绕 **viewBox 中心** 旋转矢量造型，所以"图形自己的界框中心"必须落在 (0,0)。
// 飞船 之前是 船头 +21 / 船尾 -17（界框中心 +2），旋转时船体绕着靠后 2 的点甩，看起来就是
// "中心不对、转起来发晃"；火焰 的尖端还超出画布 1px 被裁掉。这里把两件事都钉成断言。
{
  const svgOf = n => fs.readFileSync(path.join(dir, 'assets', 'asteroids', n), 'utf8');
  const xs = s => [...s.matchAll(/points="([^"]+)"/g)].flatMap(m =>
    m[1].trim().split(/\s+/).map(p => Number(p.split(',')[0])));
  const vbOf = s => s.match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number);
  const box = s => {const q = xs(s); return [Math.min(...q), Math.max(...q)];};
  const [smin, smax] = box(svgOf('飞船.svg'));
  assert(smin === -smax, `飞船 的轮廓左右对称于 x=0（${smin} … ${smax}），旋转中心 = 图形中心`);
  for (const [nm, canvasW] of [['飞船.svg', 44], ['火焰.svg', 88]]) {
    const [vx, vy, vw, vh] = vbOf(svgOf(nm));
    assert(vx + vw / 2 === 0 && vy + vh / 2 === 0, `${nm} 的 viewBox 中心在 (0,0) → 造型互换时支点不跳 (实际 ${vx + vw / 2}, ${vy + vh / 2})`);
    const [lo] = box(svgOf(nm));
    assert(lo >= vx, `${nm} 的图形没有画到画布外（最左 ${lo} ≥ ${vx}）`);
  }
  // 造型互换是"整张图换掉"，所以 火焰 里必须重新画一遍船身，否则一按推进器船就消失
  const [fmin, fmax] = box(svgOf('火焰.svg'));
  assert(fmax === smax, `火焰 造型里也带着整条船身（最右 ${fmax} = 飞船 最右 ${smax}）`);
  const radii = ['小行星大.svg', '小行星中.svg', '小行星小.svg'].map(n =>
    Math.max(...[...svgOf(n).matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].flatMap(m => [Math.abs(+m[1]), Math.abs(+m[2])])));
  assert(ROCK_R.slice(1).every((r, i) => Math.abs(r - radii[2 - i]) <= 2),
    `碰撞半径表和素材对得上：小 ${radii[2].toFixed(1)} / 中 ${radii[1].toFixed(1)} / 大 ${radii[0].toFixed(1)}（表里 ${ROCK_R.slice(1).join('/')}）`);
}

// ---------- 2. 绿旗：HUD 上线 + 第一波 ----------
vm.greenFlag();
await step(10);
assert(errors.length === 0, '绿旗启动无运行时错误');
assert(vm.runtime.getMonitorState().size === 11, `VM 里 11 个监视器线程都起来了`);
assert(gvar('进行中').value === 1, `进行中 = 1 (实际 ${gvar('进行中').value})`);
await frames(20);
const wave = gvar('等级').value + 2;
assert(clones('小行星').length === wave, `一波 = 等级+2 个小行星 (等级 ${gvar('等级').value}，场上 ${clones('小行星').length})`);
assert(gvar('在场小行星').value === wave, `在场小行星 簿记与场上克隆数一致 (${gvar('在场小行星').value})`);
assert(!clones('子弹').length && !clones('火花').length, '开局没有残留的子弹/火花克隆');
// 尺寸 与造型号的对应关系（越打越大那个 bug 的正解）：尺寸 3=最大，造型声明顺序是 大中小=1/2/3，
// 所以克隆体应该显示 4-尺寸 那张图，即 0 基的 currentCostume = 3 - 尺寸。
{
  // scratch-vm 的 Target 上没有 .costumes（那是 Sprite 的字段），取 getCostumes()
  const names = sprite('小行星').getCostumes().map(c => c.name);
  assert(JSON.stringify(names) === JSON.stringify(['小行星大', '小行星中', '小行星小']),
    `造型顺序 = 大中小 (实际 ${JSON.stringify(names)})`);
  const bad = clones('小行星').filter(t => t.currentCostume !== 3 - pvar(t, '尺寸'))
    .map(t => `尺寸 ${pvar(t, '尺寸')} → 造型 ${t.currentCostume + 1}(${sprite('小行星').getCostumes()[t.currentCostume].name})`);
  assert(bad.length === 0, `每颗行星画出来的造型都和自己 尺寸 对应（应取第 4-尺寸 张）(不匹配的 ${JSON.stringify(bad)})`);
}
// 行星确实在飘（非线性：各自匀速直线 + 自转）
const a0 = clones('小行星')[0];
const ap0 = [a0.x, a0.y];
parkRocks();
gset('无敌到', 1e9);   // 运动测试期间不许被撞
freezeShip();
await frames(8);
assert(clones('小行星').some(t => t.x !== ap0[0] || t.y !== ap0[1]), '行星在漂移');

// ---------- 3. 非线性移动：sin/cos 分解方向正确 ----------
const d0 = ship().direction;
press('ArrowUp', true);
await frames(24);
press('ArrowUp', false);
// x←sin(方向)、y←cos(方向)：速度必须与船头同向；写成 cos/sin 会整体偏 90°
const dot = gvar('船vx').value * Math.sin(d0 * Math.PI / 180) + gvar('船vy').value * Math.cos(d0 * Math.PI / 180);
assert(dot > 0, `推进方向与船头一致（点积 ${dot.toFixed(3)}，方向 ${d0}°，vx ${gvar('船vx').value.toFixed(3)} vy ${gvar('船vy').value.toFixed(3)}）`);
const vOn = speed();
assert(vOn > 0.1, `加速后速度 ${vOn.toFixed(3)} > 0.1`);
await frames(20);
const vCoast = speed();
assert(vCoast > 0 && vCoast < vOn, `松手后仍在漂移但被阻尼衰减：${vOn.toFixed(3)} → ${vCoast.toFixed(3)}`);
assert(ship().x !== 0 || ship().y !== 0, `惯性把船推离原点 (${ship().x.toFixed(1)}, ${ship().y.toFixed(1)})`);

// ---------- 4. 转动惯量 ----------
press('ArrowRight', true);
await frames(12);
press('ArrowRight', false);
const wAfter = Math.abs(pvar(ship(), '角速度'));
assert(wAfter > 0.5, `松手后角速度仍存 ${wAfter.toFixed(3)}（不是硬转）`);
const dirA = ship().direction;
await frames(8);
assert(ship().direction !== dirA, `船还在继续转过 ${dirA.toFixed(1)} → ${ship().direction.toFixed(1)}`);
assert(wAfter > Math.abs(pvar(ship(), '角速度')), `角速度按 0.9 衰减 ${wAfter.toFixed(3)} → ${Math.abs(pvar(ship(), '角速度')).toFixed(3)}`);

// ---------- 5. 限速 ----------
press('ArrowUp', true);
const capPeak = await peak(80, () => Math.hypot(pvar(ship(), '速度x'), pvar(ship(), '速度y')));
press('ArrowUp', false);
assert(capPeak > 5 && capPeak <= 6.0001, `持续推进被勾股限速压住：80 帧内的速度峰值 ${capPeak.toFixed(5)} ≤ 6`);

// ---------- 6. 屏幕环绕 ----------
freezeShip();
ship().setXY(236, 0);
pvset(ship(), '速度x', 6);
const wrapped = await until(() => ship().x < 0, 6);
const xw = ship().x;
assert(wrapped && xw >= -240 && xw <= 240, `取余环绕：x 越过右边缘后从左边回来 (${xw.toFixed(2)})`);
freezeShip();
ship().setXY(0, 0);

// ---------- 7. 子弹：出现、飞行、到期、上限 ----------
press(' ', true);
await frames(12);
press(' ', false);
await frames(2);
const bs = clones('子弹');
assert(bs.length >= 1, `开火后有子弹克隆 (${bs.length} 个)`);
assert(gvar('在场子弹').value >= 1, `在场子弹 计数 ${gvar('在场子弹').value}`);
const b0 = bs[0];
const bx = b0.x, by = b0.y;
await frames(6);
assert(b0.x !== bx || b0.y !== by, `子弹在飞（${bx.toFixed(1)},${by.toFixed(1)} → ${b0.x.toFixed(1)},${b0.y.toFixed(1)}）`);
assert(await until(() => gvar('在场子弹').value === 0), `寿命到期后子弹清空（计数 ${gvar('在场子弹').value}，场上 ${clones('子弹').length}）`);
press(' ', true);
const bulletPeak = await peak(120, () => clones('子弹').length);
press(' ', false);
assert(bulletPeak <= 8, `子弹上限 8 生效（峰值 ${bulletPeak}）`);
await until(() => gvar('在场子弹').value === 0, 60);

// ---------- 8. 击中分裂 + 计分 + 火花 ----------
parkRocks();
// 确定性场景：把一颗 尺寸=3 的行星单独放到 (150,120)，把子弹每帧钉在它身上。
// 之前是"随机弹道等命中"，可 prep 连发的那几颗弹会顺手打穿排队停着的其它行星，
// 让"计分与簿记自洽"这类关系断言变成掷硬币（实测出现过 6 次分裂只涨 15 分）。
const target = clones('小行星').find(t => pvar(t, '尺寸') > 1) || clones('小行星')[0];
assert(!!target, '场上有可供分裂测试的行星');
if (target) {
  pvset(target, '尺寸', 3);
  target.setXY(150, 120);
  const score0 = gvar('分数').value, n0 = gvar('在场小行星').value;
  press(' ', true);
  let splitHit = false;
  for (let i = 0; i < 60 && !splitHit; i++) {
    clones('子弹').forEach(b => { b.setXY(150, 120); pvset(b, '速度x', 0); pvset(b, '速度y', 0); });
    vm.runtime._step(); await sleep(6);
    splitHit = gvar('分数').value > score0;
  }
  press(' ', false);
  clones('子弹').forEach(b => b.setXY(-235, -170));   // 立刻全部支开，两颗碎块不许再被同一波弹连环打穿
  await frames(3);
  const gain = gvar('分数').value - score0, grew = gvar('在场小行星').value - n0;
  assert(splitHit && gain === 5, `尺寸 3 被击中得 (4-3)*5 = 5 分（实际 ${score0} → ${gvar('分数').value}）`);
  assert(grew === 1, `一次分裂 = 一颗换两颗，簿记恰好 +1（${n0} → ${gvar('在场小行星').value}）`);
  assert(gain % 5 === 0 && gain >= 5 * grew, `计分公式 (4-尺寸)*5 与分裂数自洽：${grew} 次分裂共 ${gain} 分`);
  // 分裂出来的两块必须"看起来变小"：尺寸 -1，造型换到第 4-尺寸 张（这里是中）。
  // 只有计分/簿记断言挡不住越打越大 —— 数值一路缩小而造型索引写反，屏幕上照样是变大。
  {
    const frags = clones('小行星').filter(t => t.x > 100 && t.y > 60);
    const sizes = [...new Set(frags.map(t => pvar(t, '尺寸')))];
    const coss = [...new Set(frags.map(t => t.currentCostume))];
    assert(frags.length === 2 && JSON.stringify(sizes) === '[2]' && JSON.stringify(coss) === '[1]',
      `大石块裂成两颗"中"块，造型也跟着变小（碎块 ${frags.length} 颗，尺寸 ${JSON.stringify(sizes)}，造型号 ${JSON.stringify(coss.map(c => c + 1))}）`);
  }
  assert(clones('火花').length > 0, `爆炸喷出粒子克隆 (${clones('火花').length} 个)`);
  assert(await until(() => clones('火花').length === 0, 40), `火花自行消失（剩 ${clones('火花').length}）`);
}

// ---------- 8b. 分数缓动计数器（griffpatch Part4 的监视器等价写法） ----------
parkRocks();
gset('分数', 500);
gset('显示分数', 0);
await frames(1);
const firstStep = gvar('显示分数').value;
assert(firstStep > 0 && firstStep < 500, `分数 跳变后 显示分数 开始追但没瞬移（0 → ${firstStep}，分数 500）`);
let prevDs = 0, mono = true;
for (let i = 0; i < 40 * 5; i++) {
  vm.runtime._step(); await sleep(6);
  const ds = gvar('显示分数').value;
  if (ds < prevDs) mono = false;
  prevDs = ds;
  if (ds === 500) break;
}
assert(mono, `追赶过程中 显示分数 单调不减（末值 ${prevDs}）`);
assert(prevDs === 500, `向上取整收尾：40 帧内 显示分数 收敛到 分数（${prevDs} === 500）`);
gset('分数', 10);
await frames(2);
assert(gvar('显示分数').value === 10, `分数 变小（重开/扣分）时 显示分数 直接对齐，不回滚（显示 ${gvar('显示分数').value}）`);

// ---------- 9. 暂停（必须在还没结束的一局里测） ----------
parkRocks();
press('p', true); await step(4); press('p', false);
assert(await until(() => gvar('进行中').value === 0, 10), `按 P 暂停：进行中 = ${gvar('进行中').value}`);
await frames(4);            // 等暂停真正生效，再取快照
const pos = clones('小行星').map(t => [t.x, t.y]);
await frames(8);
const moved = clones('小行星').filter((t, i) => pos[i] && (t.x !== pos[i][0] || t.y !== pos[i][1])).length;
assert(moved === 0, `暂停时行星静止（位移的有 ${moved} 个）`);
press('p', true); await step(4); press('p', false);
// 解除暂停要等 暂停冷却(24 帧) 走完
const resumed = await until(() => gvar('进行中').value === 1, 80);
assert(resumed, `再按 P 恢复：进行中 = ${gvar('进行中').value}，暂停冷却 = ${pvar(sprite('时钟'), '暂停冷却')}`);

// ---------- 10. 撞船：扣命 + 震屏（背景特效）+ 无敌 ----------
assert(await until(() => clones('小行星').length > 0, 40), `场上有行星（打空了会自动开下一波）`);
gset('无敌到', 0);
gset('震屏', 0);
const lives0 = gvar('命数').value;
const rock = clones('小行星')[0];
const hit = async () => { rock.setXY(ship().x, ship().y); return until(() => gvar('命数').value < lives0, 8); };
assert(await hit(), `撞上行星扣命 ${lives0} → ${gvar('命数').value}`);
// 震屏与白闪共用一个采样窗口：白闪 只活 ~6 帧，先单独测完会把 震屏 的衰减曲线耗干
const shakeTrace = [];
const ftrace = [];
let flashPeak = 0;
const px = await peak(8, () => {
  const fl = sprite('白闪');
  const fi = pvar(fl, '闪光强度');
  ftrace.push({i: fi, g: fl.effects.ghost || 0, v: fl.visible});
  flashPeak = Math.max(flashPeak, fi);
  shakeTrace.push(gvar('震屏').value);
  return Math.max(stage().effects.pixelate, stage().effects.mosaic);
});
assert(flashPeak > 50, `撞船触发白闪：闪光强度 峰值 ${flashPeak.toFixed(1)}（普通广播 下一帧 白闪 才接住，强度存在它自己的私有变量里）`);
assert(ftrace.some(s => s.v === true && s.g < 60), `白闪 真的显示过且几乎不透明（虚像最低 ${Math.min(...ftrace.map(s => s.g)).toFixed(1)}）`);
assert(await until(() => pvar(sprite('白闪'), '闪光强度') === 0 && sprite('白闪').visible === false, 20), `白闪按 0.75 衰减完自己 隐藏，不留残影`);
assert(px > 0, `被撞后背景真的畸变：像素化/马赛克 峰值 ${px.toFixed(2)}`);
const decaying = shakeTrace.filter(v => v > 0);
assert(decaying.length > 2, `震屏 在逐帧衰减（采样到 ${decaying.length} 个非零值，峰值 ${Math.max(...decaying).toFixed(2)}）`);
// 采样点比游戏帧密（每帧约 5 次 push），要比较的是"相邻两个不同帧的值"，不是相邻两个采样点
const steps = decaying.filter((v, i) => i === 0 || v !== decaying[i - 1]);
assert(steps.length >= 3, `衰减曲线至少走出 3 档（实测 ${steps.map(v => v.toFixed(2)).join(' → ')}）`);
const ratio = steps[1] / steps[0];
assert(Math.abs(ratio - 0.72) < 0.01, `相邻两帧 衰减系数就是 0.72：${steps[0].toFixed(3)} → ${steps[1].toFixed(3)}（比值 ${ratio.toFixed(4)}）`);
assert(decaying[decaying.length - 1] < decaying[0], `强度单调下降 ${decaying[0].toFixed(2)} → ${decaying[decaying.length - 1].toFixed(3)}`);
assert(gvar('无敌到').value > 0, `进入无敌（无敌到 = ${gvar('无敌到').value.toFixed(2)}）`);
const invBlink = await peak(6, () => ship().effects.ghost);
assert(invBlink > 0, `无敌期船体在闪烁（虚像峰值 ${invBlink}）`);
const lives1 = gvar('命数').value;
await frames(12);
assert(gvar('命数').value === lives1, `无敌期内没有被连续扣命（命数仍为 ${gvar('命数').value}）`);
assert(await until(() => gvar('震屏').value === 0, 40), `震屏 归零`);
assert(stage().effects.pixelate === 0 && stage().effects.mosaic === 0, '畸变特效被清干净，不留残余');

// ---------- 11. 游戏结束：消息监视器上线 + 克隆体自清场 ----------
gset('无敌到', 0);
gset('命数', 1);
assert(await until(() => clones('小行星').length > 0, 40), '结束测试前场上还有行星');
const rock2 = clones('小行星')[0];
rock2.setXY(ship().x, ship().y);
assert(await until(() => gvar('进行中').value === 0, 12), `最后一条命扣完，进行中 = 0（命数 ${gvar('命数').value}）`);
assert(gvar('命数').value === 0, `命数 = 0`);
assert(await until(() => gvar('消息').value === 'GAME OVER · 按绿旗重开', 12), `消息 = "${gvar('消息').value}"`);
assert(await until(() => { const ms = vm.runtime.getMonitorState().get(mon['消息'].id); return ms && ms.visible === true; }, 20), `消息 监视器在运行时被点亮`);
assert(await until(() => clones('小行星').length === 0, 20), `行星克隆体自己清场（剩 ${clones('小行星').length}）`);
assert(clones('子弹').length === 0 && clones('火花').length === 0, '子弹/火花克隆也一并清场');

console.log('\n运行时错误(最终):', errors.length ? errors : '无');
if (ok && errors.length === 0) console.log('✅ 《小行星》实跑验证全部通过');
else { console.log('❌ 存在失败项'); process.exit(2); }
