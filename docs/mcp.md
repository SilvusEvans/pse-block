# pseudo2sb3 MCP 使用说明

`pseudo2sb3` 内置一个通过 **stdio（标准输入/输出）** 通信的 MCP（Model Context Protocol，模型上下文协议）服务，让支持 MCP 的 AI 客户端直接编译伪代码、反解 `.sb3`、查询积木别名与下拉菜单选项。

- 入口文件：`src/mcp.js`
- 启动命令：`npm run mcp`（等价于 `node src/mcp.js`）
- 协议：JSON-RPC 2.0，每行一条 JSON（newline-delimited JSON），与 MCP 标准 stdio 传输一致；支持协议版本 `2025-06-18`、`2025-03-26`、`2024-11-05`。
- **零新增依赖**：直接复用项目现有的 `jszip`、`scratch-parser` 和 `src/build.js`、`src/core/decompile.js`、`src/core/catalog.js`，不需要下载 `@modelcontextprotocol/sdk`。stdout 只输出 JSON-RPC 帧，不会混入普通日志。
- **英文-only 伪代码契约**：伪代码关键字、积木别名和下拉菜单标签均为英文（Python 风格）；`lang` 参数仅用于选择诊断/标签文案语言，不改变伪代码语言。反解输出始终是英文伪代码。最小客户端示例见 `docs/mcp-client-example.mjs`。

## 1. 启动方式

### 手动测试

```bash
cd E:/Projects/Harvesbit/pseudo2sb3
node src/mcp.js
# 然后粘贴一行 JSON-RPC，回车即可收到响应：
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"manual","version":"1"}}}
```

### mcpServers 配置示例

支持通用 `mcpServers` 字段的客户端（如 Claude Desktop、Cline 等）可直接使用：

```json
{
  "mcpServers": {
    "pseudo2sb3": {
      "command": "E:/Software/crewai-toolchain/node/node.exe",
      "args": ["E:/Projects/Harvesbit/pseudo2sb3/src/mcp.js"],
      "cwd": "E:/Projects/Harvesbit/pseudo2sb3"
    }
  }
}
```

如果系统 `node` 已在 PATH 中，`command` 也可以写成 `"node"`。上面的 `command` 路径来自本机 `Get-Command node` 实测结果；如果换机器或换便携 Node 路径，请替换为本机实际 `node.exe` 位置。Windows 上建议 `command` 指向 `node.exe` 本体而不是 `npm.cmd`，避免 cmd 包装层干扰 stdio。

> 便携部署提示：本服务只依赖项目自带的 `node_modules`（`jszip` 等）与 `src/`，可把整个 `pseudo2sb3` 目录或按 `E:/Software/Files/pseudo2sb3-mcp/` 结构存放后，把配置中的路径改成对应实际位置。E: 盘为 exFAT，不支持硬链接；若需安装额外 npm 包，请加 `--ignore-scripts` 后手动 `Copy-Item` 就位。本服务未新增任何 npm 依赖，无需重新执行 npm install。

## 2. 工具列表

服务提供 6 个工具（通过 `tools/list` 可获取完整 JSON Schema）。所有工具返回值都包含：

- `content[0].text`：完整结果的 JSON 字符串（兼容只读 text 的客户端）。
- `structuredContent`：同一份结构化 JSON 对象。
- `isError`：布尔值，表示本次工具调用是否失败（参数错误、找不到文件、编译失败，以及 `decompile_sb3` / `inspect_sb3` / `compile_pseudo` 返回 `ok: false` 或含结构自检 `problems` 时均为 `true`；仅属信息性的 `notes` 不算失败，客户端也可直接检查 `ok` 与 `problems`）。

### 2.1 `compile_pseudo`：伪代码 → `.sb3`

把英文伪代码编译成 `.sb3` 工程。仅接受英文关键字与英文别名（中文/繁中/日文伪代码会报错）。`lang` 只控制报错消息语言（默认 `en`）。编译失败时返回 `isError: true` 与具体行号/原因，**不会写出残缺的输出文件**。

参数：

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `source` | string | 二选一 | 伪代码源码字符串 |
| `sourcePath` | string | 二选一 | 本地 `.pseudo` 文件绝对路径；默认把该文件所在目录作为素材基准目录 |
| `outputPath` | string | 否 | 输出 `.sb3` 文件路径（必须 `.sb3` 结尾；自动创建父目录并原子写入） |
| `baseDir` | string | 否 | 伪代码中相对素材路径（造型/背景/声音）的基准目录，默认取 `sourcePath` 所在目录或进程 cwd |
| `lang` | string | 否 | 错误消息语言：`en`（默认）/ `zh-Hans` / `zh-Hant` / `ja`（不改变伪代码语言） |
| `skipValidate` | boolean | 否 | 跳过编译后的结构自检（默认 false） |
| `parseCheck` | boolean | 否 | 用 `scratch-parser` 额外解析一次生成的 `.sb3`（默认 false） |

返回 `structuredContent` 关键字段：`ok`、`savedTo`、`totalBlocks`、`sb3Bytes`、`targets`、`extensions`、`media`、`warnings`、`problems`、`parseCheck`。若未提供 `outputPath`，只返回编译统计而不把二进制写盘。

示例调用（`tools/call` 参数部分）：

```json
{
  "name": "compile_pseudo",
  "arguments": {
    "source": "sprite cat:\n  when green flag clicked:\n    move steps(50)\n    say(\"Hello\")",
    "outputPath": "E:/Projects/Harvesbit/pseudo2sb3/out/mcp-cat.sb3",
    "lang": "zh-Hans",
    "parseCheck": true
  }
}
```

### 2.2 `decompile_sb3`：`.sb3` → 伪代码

把 `.sb3` 反解为英文伪代码（与 CLI 读取 `.sb3` 时的反解逻辑一致，即使传 `lang: "zh-Hans"`，正文伪代码仍为英文）。

参数：

| 参数 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `sb3Path` | string | 二选一 | 本地 `.sb3` 文件路径 |
| `sb3Base64` | string | 二选一 | Base64 编码的 `.sb3` 字节内容 |
| `outputPath` | string | 否 | 输出 `.pseudo` 文件路径；默认同时把素材写到同级 `assetDir` 目录下 |
| `lang` | string | 否 | 消息/注释标签语言（可选 `en` / `zh-Hans` / `zh-Hant` / `ja`，默认 `en`）；伪代码正文始终为英文 |
| `assetDir` | string | 否 | 伪代码中素材路径的**输出目录下相对子目录**，默认 `assets`；拒绝 `..`、绝对路径与盘符，避免素材未写出但伪代码仍引用该路径 |
| `includeMedia` | boolean | 否 | 写文件时是否同时导出素材文件，默认 `true` |
| `includeBase64` | boolean | 否 | 是否在返回中附带原始 `.sb3` 的 Base64 字符串（`sb3Base64` 字段），默认 `false` |

返回：`pseudo`（源码字符串）、`totalBlocks`、`targetCount`、`monitors`、`extensions`、`mediaFiles`、`mediaWritten`、`renames`、`notes`、`problems`、`savedTo`，以及仅在 `includeBase64: true` 时出现的 `sb3Base64`。

> **再编译注意**：反解产物会引用导出的素材路径（如 `assets/backdrop1.png`）。若要把返回的 `pseudo` 再交给 `compile_pseudo`，请把 `baseDir` 设为输出 `.pseudo` 所在目录（素材所在的父目录），或者提供 `outputPath` 让工具自动落盘素材。已知有损项（例如空 C 形分支、未打开监视器的初始位置等）会如实列在 `problems` / `notes` 中。

示例：

```json
{
  "name": "decompile_sb3",
  "arguments": {
    "sb3Path": "E:/Projects/Harvesbit/pseudo2sb3/out/mcp-cat.sb3",
    "outputPath": "E:/Projects/Harvesbit/pseudo2sb3/out/mcp-cat-back.pseudo",
    "lang": "zh-Hans"
  }
}
```

### 2.3 `inspect_sb3`：只读检查 `.sb3`

不解压素材，只读取 `project.json` 并运行项目自带的结构自检 `validateProject`。

参数：`sb3Path` 或 `sb3Base64`（二选一）、可选 `lang`。

返回：`ok`、`semver`、`targetCount`、`stageName`、`totalBlocks`（不含 shadow 积木）、`topLevelScripts`、`extensions`、`monitors`、`targets`（每个角色的积木/变量/列表/造型/声音数）、`topOpcodes`（出现最多的前 15 种 opcode）、`problems`。

### 2.4 `list_blocks`：搜索可用积木

从编译器同一份积木目录（`aliasReference` 的 156 条 + `OPS`/`HATS`）读取，保证别名和插槽不会与编译器脱节。`aliasReference` 未收录的条目无法通过 `list_blocks` / `get_block` 查询，包括中缀运算符（`+`、`-`、`*`、`/`、`>`、`<`、`=`、`sensing_of`）和 `EXT` 中未被 `aliasReference` 引用的扩展积木（如 `text2speech_speakAndWait`、`boost_*`、`ev3_*`）；编译器本身支持它们，可直接使用伪代码写法。

参数：

| 参数 | 类型 | 说明 |
| --- | --- | --- |
| `query` | string | 关键词，匹配 opcode、英文别名、槽位说明或英文模板 |
| `group` | string | 分组键（如 `motion`、`control`、`event`、`sensing`、`data`）或中/英分组名 |
| `kind` | string | `hat`（帽子）/ `stack`（执行）/ `cblock`（C 形）/ `reporter`（报值）/ `boolean`（布尔） |
| `lang` | string | 分组等显示标签语言，默认 `en`；积木别名与 `syntaxExample` 始终为英文 |
| `limit` | integer | 1–200，默认 50（`0` 不受支持，会返回 `INVALID_PARAMS`） |
| `offset` | integer | 分页偏移，默认 0 |

返回：`total`（符合条件的总数）、`returned`、`hasMore`、`blocks` 数组。每条积木包含 `op`、`kind`、`kindLabel`、`group`、`groupLabel`、四语言 `aliases`、当前语言 `aliases`（`currentLangAliases`）、`params`（参数名、是否字段、`type`、菜单选项等）、`substack`、`syntaxExample`。`kind: "hat"` 覆盖全部 9 个帽子积木（1 个克隆帽子 + 8 个事件帽子）。

### 2.5 `get_block`：查询单个积木的插槽与菜单

按 opcode 或英文别名精确查询一个积木的完整插槽定义和下拉选项（中文/日文别名返回 `BLOCK_NOT_FOUND`）。

参数：
- `op`（string，推荐）：Scratch opcode，如 `motion_movesteps`、`control_if`、`sensing_keypressed`。
- `name`（string）：或传英文别名，如 `move steps`。`op` 与 `name` 二选一，`op` 优先。
- `lang`（string）：分组标签语言，默认 `en`；`syntaxExample` 始终是可编译的英文示例。

返回除 `aliases`、`params`、`substack`、`syntaxExample` 外，对 `menu:xxx` 类型参数会返回 `menu` 详情：
- `strict`：是否严格校验菜单选项（`true` 时选项必须来自返回列表）。
- `quoted` / `isField`：伪代码里是否需引号、是否为字段。
- `block` / `field`：对应 Scratch 内部的下拉积木类型和字段名。
- `options[]`：列出该菜单**全部**合法 `dslValue`（不截断，strict 菜单亦完整；只列英文标签与合法的数字/ASCII 原始键，不再返回无法编译的非英文标签），每项含 `label` / `dslValue`（可直接写进伪代码引号里的文字）和 `scratchValue`（最终写进 `.sb3` 的原始值，例如 `"space"`）。有 i18n 标签的菜单另附 `preferredOptions`（英文首选标签）。

### 2.6 `get_syntax`：获取伪代码语法参考

参数：`lang`（可选，`en` 默认，或 `zh-Hans` / `zh-Hant` / `ja`）。

返回 `syntax`（英文 Python 风格伪代码语法参考）和简短注意事项。写伪代码前建议先调它或调 `list_blocks` 核对英文写法。

## 3. 推荐工作流

1. `get_syntax`（拿对应语言骨架）或 `list_blocks`（查别名）。
2. `get_block`（确认菜单参数有哪些合法取值，尤其是严格菜单如按键、停止类型）。
3. `compile_pseudo`（加 `parseCheck: true` 做双重验证）生成 `.sb3`。
4. 如需核对产物，`inspect_sb3` 看结构，`decompile_sb3` 看反解文本。

## 4. 自检与测试

```bash
cd E:/Projects/Harvesbit/pseudo2sb3
npm run mcp:selftest       # 启动真实子进程走 stdio，跑通 10 项断言，输出 MCP SELFTEST PASS
node --test test/mcp.test.mjs   # 17 项 node:test（含真实子进程 stdio 测试）
npm test                   # 全部 121 项测试（含上述 17 项 MCP 测试）
npm run check-catalog      # 积木元数据与 scratch-blocks / scratch-vm 源码一致性检查
npm run check-mcp-catalog  # MCP 目录与工具契约加固校验（op/get_block 对齐、hat:true、英文菜单等）
node docs/mcp-client-example.mjs   # 最小 stdio JSON-RPC 客户端示例
```

## 5. 常见错误码

工具出错时 `isError: true`，`structuredContent` 含 `{ok: false, code, error}`；`compile_pseudo` 编译失败时返回 `{ok: false, code: "COMPILE_FAILED", error, line, warnings, problems, savedTo: null}`：

| code | 含义 |
| --- | --- |
| `INVALID_PARAMS` | 缺少必填参数、`source`/`sourcePath` 或 `sb3Path`/`sb3Base64` 未严格二选一、`assetDir` 越界、或参数类型不合法 |
| `INVALID_LANG` | `lang` 不是支持的四语言代码 |
| `FILE_NOT_FOUND` | 输入文件或 `baseDir` 不存在 |
| `INVALID_FILE_TYPE` | 扩展名不符（编译输出须 `.sb3`，反解输出须 `.pseudo`，`sb3Path` 须 `.sb3`） |
| `INVALID_BASE64` | `sb3Base64` 不是合法 Base64 字符串 |
| `INVALID_SB3` / `DECOMPILE_FAILED` | 输入不是有效 `.sb3`（ZIP 损坏、缺 `project.json` 或 JSON 非法）或反解失败 |
| `COMPILE_FAILED` | 伪代码编译抛错（含 `line` 行号），不写出输出文件 |
| `BLOCK_NOT_FOUND` | `get_block` 按指定 opcode / 别名找不到积木（目录未收录的中缀运算符与部分扩展积木会报此错） |
| `UNKNOWN_TOOL` | 请求了不存在的工具名 |
