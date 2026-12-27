# pseudo2sb3 MCP 检查报告（Himeno / Code Check）

检查对象：`E:/Projects/Harvesbit/pseudo2sb3` 的 MCP 改动，基线 `51b2429`（MCP 功能）、`60a7803`（测试确定性修订），并复核了 `3c3f5e2`（Patch 的 `includeBase64` 与 `limit` schema 修复）。
检查方式：静态对照 `src/mcp/*` 与 `src/core/{catalog,compiler,decompile}.js`，并在临时目录运行探测脚本逐条复现。本报告只记录问题，不修改 MCP 代码。

## 结论

MCP 服务本身可运行，stdio 协议、测试和原有 Electron/CLI 未发现冲突；但 `list_blocks` / `get_block` 的积木目录与编译器实际能力存在多处不一致，会影响 AI 客户端按工具返回结果写出合法伪代码。以下按影响从高到低排列，每条给出位置、复现与建议修法。

## 问题清单

### 1. 3 个合法 opcode 无法用 `get_block` 查询，`list_blocks` 也丢了参数

- 位置：`src/mcp/tools.js` `findSpecByOp`（237-243 行）；`src/core/catalog.js` `OPS` 的 `control_waituntil`、`control_forever_each`、`sound_setvolto`（别名键，真实 opcode 在 `spec.op`）。
- 复现：
  - `get_block({op:'control_wait_until'})`、`control_for_each`、`sound_setvolumeto` 均报 `BLOCK_NOT_FOUND`。
  - `list_blocks({query:'control_for_each'})` 返回 `params: []`、`substack: null`、`syntaxExample: "循环计数"`；实际应为 `@VARIABLE`、`VALUE:num`、`sub: SUBSTACK`、`循环计数("文本", 10):`。
- 影响：AI 无法查到这三个常用积木的参数和写法。
- 建议：`findSpecByOp` 同时按 `spec.op === op` 匹配 `OPS` 与 `HATS`；`list_blocks` 已按 `r.op` 查 spec，修复 `findSpecByOp` 后同步解决。

### 2. 非严格菜单只返回英文原始值，缺本地化选项

- 位置：`src/mcp/tools.js` `menuDetail`（188-217 行）；`src/core/aliases-i18n.js` `menuLabelsFor`（399-404 行）在无 `i18n[lang]` 时回退 `menu.labels || []`，而这些菜单没有 `labels`。
- 复现（`lang:'zh-Hans'`）：
  - `control_stop` 只列 `all / this script / other scripts in sprite`，未列 `全部 / 此脚本 / 其他脚本`。
  - `sensing_touchingobject` 只列 `mouse-pointer / edge`，未列 `鼠标指针 / 边缘`。
  - `event_whengreaterthan` 只列 `timer / loudness`，未列 `计时器 / 音量`。
  - `motion_goto` 只列 `mouse-pointer / random position`；`control_create_clone_of` 只列 `myself`。
- 影响：工具自称返回下拉可选项，但中文客户端拿不到中文标签；且 `syntaxExample` 出现 `停止("stop")`、`碰到("touching")`、`移到对象("destination")`、`克隆("clone")`、`当大于("current", 10)` 这类非法菜单值（见问题 4）。
- 建议：`menuDetail` 在 `menuLabelsFor` 为空时从 `menu.values` 反向生成选项（按当前语言优先，保留 `scratchValue` 映射，去重）；`formatExample` 改用菜单第一个 `dslValue`，而不是 `t.slice(5)` 的菜单类型名。

### 3. 严格菜单被 80 项上限截断，漏掉合法选项

- 位置：`src/mcp/tools.js` `menuDetail` 204 行 `options.length < 80`。
- 复现（`zh-Hans`，对比 `MENU_SHADOW[kind].values` 键数）：
  - `music_playDrumForBeats`：返回 72 / 120，漏 48（如 `(1) 小军鼓`）。
  - `music_setInstrument`：返回 80 / 141，漏 61（如 `(1) 钢琴`）。
  - `sensing_keypressed` / `event_whenkeypressed`：返回 48 / 54，漏 6（含 `スペース` 等日文标签）。
  - `looks_seteffectto`：返回 21 / 32，漏 11（含 `顏色`、`魚眼`）；`operator_mathop`：返回 21 / 31，漏 10。
- 实测漏掉的选项可被编译器接受：`击鼓("(1) 小军鼓", 10)`、`乐器设为("(1) 钢琴")`、`特效设为("顏色", 10)`、`按键按下("スペース")`、`数学("絕對值", 10)` 均编译通过。
- 影响：文档说 strict 时选项必须来自返回列表，但返回列表不完整；按列表写代码会误以为合法值不可用。
- 建议：对 `strict` 菜单取消 80 上限（或在文档明确列表可能截断），并保证返回所有合法 `dslValue`。

### 4. `syntaxExample` 不是可直接使用的示例

- 位置：`src/mcp/tools.js` `formatExample`（563-578 行）。
- 复现：
  - 非严格菜单：`control_stop` 示例 `停止("stop")`、`sensing_touchingobject` 示例 `碰到("touching")`、`motion_goto` 示例 `移到对象("destination")`、`control_create_clone_of` 示例 `克隆("clone")`、`event_whengreaterthan` 示例 `当大于("current", 10)`，值都是菜单类型名而非合法选项。
  - 布尔字面量固定用中文 `真`：`get_block({op:'control_if',lang:'en'})` 返回 `if(真):`；英文伪代码里 `if(true):`、`if(真):` 都报 `Undeclared variable`。
  - 英文菜单示例仍用中文：`get_block({op:'looks_seteffectto',lang:'en'})` 返回 `set effect("颜色", 10)`；`sensing_keypressed` 返回 `key pressed("空格")`。
  - 帽子积木缺冒号：`event_whengreaterthan`、`event_whentouchingobject`、`event_whenkeypressed` 的 `syntaxExample` 无结尾 `:`；实际 `当绿旗被点击` 不带冒号编译报 `期望 :`。
- 影响：AI 直接照抄示例会得到编译错误或不可预期的值。
- 建议：`formatExample` 接收 `lang`，菜单取对应语言首个 `dslValue`，布尔用当前语言字面量（`en` 用 `true/false`，或核实编译器接受的布尔写法），`HATS` 的 `spec` 补 `hat:true` 或在 `formatExample` 中按 `HATS` 成员判断加冒号。

### 5. 8 个事件帽子被标成 `stack`，`kind=hat` 只返回 1 个积木

- 位置：`src/core/catalog.js` `aliasReference` 584 行（按 `spec.hat || spec.hats` 判帽子）与 `HATS` 表 390-400 行（表项无 `hat:true`）；`src/mcp/tools.js` `get_block` 523 行（用 `ref.kind` 映射）。
- 复现：`list_blocks({kind:'hat',limit:200})` 只返回 `control_start_as_clone`（1 个）；`event_whenflagclicked`、`event_whenbroadcastreceived`、`event_whenkeypressed`、`event_whenthisspriteclicked`、`event_whenstageclicked`、`event_whenbackdropswitchesto`、`event_whengreaterthan`、`event_whentouchingobject` 8 个全部被归为 `stack`；`get_block({op:'event_whenflagclicked'})` 返回 `kind: "stack"`。`check-catalog` 未发现此问题。
- 影响：按形状筛选帽子积木时几乎拿不到事件类帽子，AI 难以发现事件入口。
- 建议：在 `HATS` 每项补 `hat:true`（或在 `aliasReference` 对 `HATS` 来源的行直接判为帽子），`get_block` 的 kind 推断也识别 `HATS`。

### 6. `compile_pseudo` 参数类型不严，非法输入可绕过自检或留下空目录

- 位置：`src/mcp/tools.js` 58-65 行 `prepareOutputFile`、295 行 `baseDir`、301 行 `skipValidate`、315-319 行扩展名校验。
- 复现：
  - `skipValidate: "false"`（字符串）被 `!!` 当成真值，跳过结构自检且返回 `ok:true`。
  - `baseDir: 123` 抛原生 `TypeError ERR_INVALID_ARG_TYPE`，经 MCP 层变成 `INTERNAL_ERROR` 而非 `INVALID_PARAMS`。
  - `outputPath: ".../x.txt"` 先 `mkdirSync` 再校验扩展名，报 `INVALID_FILE_TYPE` 但父目录已被创建。
- 建议：先校验扩展名再创建目录；对 `skipValidate`、`parseCheck`、`baseDir`、`outputPath` 等做显式类型检查，统一抛 `McpToolError(...,'INVALID_PARAMS')`。

### 7. `inspect_sb3` 对损坏的 `project.json` 抛原生 `SyntaxError`

- 位置：`src/mcp/tools.js` 399 行 `JSON.parse(await entry.async('string'))` 未捕获。
- 复现：ZIP 内 `project.json` 为 `{not json` 时，`inspect_sb3` 返回 `isError:true, code:"INTERNAL_ERROR"`（原生 SyntaxError 消息），而 `decompile_sb3` 对同一输入返回 `DECOMPILE_FAILED`。
- 建议：`inspect_sb3` 的 `JSON.parse` 包 try/catch，抛 `McpToolError('无效的 .sb3：project.json 不是合法 JSON', 'INVALID_SB3')`。

### 8. `decompile_sb3` / `inspect_sb3` 在 `ok:false` 时仍返回 `isError:false`

- 位置：`src/mcp/tools.js` 387 行 `decompile_sb3`、437 行 `inspect_sb3`。
- 复现：构造 ZIP 引用缺失素材（`project.json` 合法但 `costumes` 指向不存在的 `deadbeef....png`）：
  - `decompile_sb3`：`payload.ok=false`、`problems=["素材文件缺失 ..."]`，但 `isError=false`。
  - `inspect_sb3`：同样 `ok=false`、`problems` 1 条，但 `isError=false`。
- 影响：MCP 客户端通常按 `isError` 判断调用是否失败，会把有问题的工程当成功处理。
- 建议：两者返回 `isError: problems.length > 0`（与 `compile_pseudo` 一致），或在文档明确 `isError` 只表示协议/输入失败，并让客户端检查 `ok`。

### 9. 输入二选一与 `sb3Base64` 校验偏松

- 位置：`src/mcp/tools.js` 259-276 行 `readSb3Input`。
- 复现：
  - 同时传 `sb3Path` 与 `sb3Base64` 时静默优先 `sb3Path`（`compile_pseudo` 对 `source`/`sourcePath` 是严格二选一），与文档“二选一”不一致。
  - `sb3Base64: '!!!' + 合法base64` 被 `Buffer.from` 忽略非法字符，只检查前两字节 `PK` 就放行；`inspect_sb3` 返回 `ok:true`。
- 建议：与 `compile_pseudo` 一致，两者都传时报 `INVALID_PARAMS`；Base64 用严格校验（正则/重新编码比对）后再检查 ZIP 头。

### 10. `assetDir` 可越界或为绝对路径，导致 `mediaWritten:0` 但 `ok:true`

- 位置：`src/mcp/tools.js` 345 行接收任意 `assetDir`；359-368 行写素材时用 `path.resolve(destDir, m.file)` 的 `startsWith(destDir+sep)` 拦截越界，但 `dc.pseudo` 与 `mediaFiles` 仍使用原始 `assetDir`。
- 复现：`decompile_sb3({sb3Path, outputPath:".../sub/b.pseudo", assetDir:"../outside"})` 返回 `ok:true, mediaFiles:["../outside/backdrop1.png"], mediaWritten:0`，`pseudo` 引用 `../outside/backdrop1.png`，磁盘没有写出素材；绝对 `assetDir` 同样 `mediaWritten:0`。反解结果无法直接再编译。
- 建议：把 `assetDir` 限制为输出目录下的相对子目录（拒绝 `..`、绝对路径、盘符），或先规范化并在 `pseudo`/`mediaFiles` 中使用实际写出的相对路径。

### 11. 目录覆盖范围与文档表述

- 位置：`src/mcp/tools.js` 10、141、156 行；`docs/mcp.md` 123-159 行。
- 现状：`list_blocks` 只覆盖 `aliasReference` 的 156 条（`OPS` 150 + `HATS` 8，含部分 `EXT` 29 条）；`EXT` 共 100 条中 71 条不可查（如 `text2speech_speakAndWait`、`boost_*`、`ev3_*`），`GEN`-only 的 `operator_add`/`operator_subtract`/`operator_multiply`/`operator_divide`/`operator_lt`/`operator_gt`/`operator_equals`/`sensing_of` 也不可查（`get_block` 报 `BLOCK_NOT_FOUND`，`list_blocks` 总数 0），但编译器支持中缀 `1 + 2` 及部分扩展积木（`examples/pen-zh-Hans.pseudo` 即用扩展块）。
- 建议：至少文档写明中缀运算符与未收录扩展积木不在目录内，或补齐 `EXT`/`GEN` 条目。

### 12. 文档与仓库细节

- `README.md` 160 行仍写 `npm test` 为 `68 tests`，实际 109（Patch 的 MCP 测试加入后更多）。
- `docs/mcp.md` 173-174 行仍写 `node --test test/mcp.test.mjs` 为 6 项、`npm test` 含 6 项 MCP 测试；实测 `node --test test/mcp.test.mjs` 为 7 项（Patch 新增 `includeBase64` 与 `limit` 测试后），建议同步。
- `docs/mcp.md` 159 行称 `get_syntax` 与 Electron 前端“语法参考”完全相同：`renderer/app.js` 411 行确实用 `state.strings['ref.syntax.text']`（即 `SYNTAX_TEXT`），表述可接受；但 `electron/main.cjs` 的 `syntax` IPC 实际返回 `aliasReference` 行，与 `get_syntax` 的字符串不同，建议文档区分。
- `docs/mcp.md` 180 行称工具出错时 `structuredContent` 含 `{ok:false, code, error}`，但 `compile_pseudo` 编译失败分支（`tools.js` 303-311 行）返回的 payload 没有 `code` 字段（`isError:true` 但 `code` 为 `undefined`）；建议补 `code` 或文档说明编译失败是另一种结构。

## 已核对无问题

- Git：`4e4a709` → `51b2429` → `60a7803` → `3c3f5e2`；本地 `main` 跟踪 `origin/mcp`；`3c3f5e2` 时工作区干净。远端 `pse-block` 的 `mcp` 当时 HEAD 为 `60a7803`（`3c3f5e2` 待推送，未强推 `main`）。
- 原有 Electron/CLI 未被 MCP 改动破坏：`51b2429` 只新增 `src/mcp*`、`test/mcp.test.mjs`、`scripts/mcp-selftest.mjs`、`docs/mcp.md` 并修改 `.npmrc`、`README.md`、`package.json`（`main` 仍 `electron/main.cjs`）；`src/cli.js`、`src/build.js`、`src/core/*`、`electron/` 未改。
- `node --test test/mcp.test.mjs` 7/7 通过；`npm run check-catalog` 输出 `catalog OK`；stdio 子进程测试通过。
- `includeBase64` 实测：默认不带 `sb3Base64`，`includeBase64:true` 返回的 Base64 与原始 `.sb3` 字节一致。
- `list_blocks` 的 `limit` 0/201 报 `INVALID_PARAMS`，与 schema 1-200 一致。
