# pseudo2sb3

A pseudocode → Scratch `.sb3` compiler with an Electron front end.

Write a small indentation-based script, compile it, and open the result in
[TurboWarp](https://turbowarp.org/) or the Scratch editor. Built for SilvusEvans'
advanced Scratch tutorials: the point is to let a learner describe a program in
text (loops, conditions, custom blocks, clones, lists) and get real, editable
Scratch blocks back — not a screenshot of blocks, but a project that runs.

**Download:** a prebuilt Windows x64 portable build is on the
[Releases](https://github.com/SilvusEvans/pse-block/releases) page — no installer, no admin
rights, just run the `.exe`. Everything below is about building it yourself from source.

```
npm install
npm run start                          # Electron app (loads the examples/ menu)
node src/cli.js examples/hello-en.pseudo -o out/hello.sb3 --parse-check
node src/cli.js out/hello.sb3 -o out/back.pseudo --lang zh-Hans   # decompile .sb3 back to .pseudo
```

## MCP server (AI clients)

pseudo2sb3 ships a dependency-free MCP server over stdio (`src/mcp.js`), exposing
`compile_pseudo`, `decompile_sb3`, `inspect_sb3`, `list_blocks`, `get_block` and
`get_syntax` to MCP-compatible AI clients without changing the Electron app or CLI.

```bash
npm run mcp            # start the stdio MCP server
npm run mcp:selftest   # run the 10-check stdio smoke harness
```

`mcpServers` configuration example and full tool parameter/return docs (Chinese):
[docs/mcp.md](docs/mcp.md).

```json
{
  "mcpServers": {
    "pseudo2sb3": {
      "command": "node",
      "args": ["E:/Projects/Harvesbit/pseudo2sb3/src/mcp.js"],
      "cwd": "E:/Projects/Harvesbit/pseudo2sb3"
    }
  }
}
```

## Languages

- **Pseudocode is English-only (Python-style).** Block aliases, event hats, structural keywords
  (`sprite`, `stage`, `global`, `var`, `private`, `list`, `def`, `when`, `if`, `elif`, `else`,
  `repeat`, `forever`, `while`, `for each`, `and`, `or`, `not`, `True`, `False`, `pass`),
  menu labels and compound assignment (`+=` / `-=`) are English. Chinese, Traditional Chinese or
  Japanese keywords/aliases are rejected by the compiler. Decompiled `.pseudo` is always English.
- **UI copy stays four-language** (`en`, `ja`, `zh-Hans`, `zh-Hant`). It is the runtime default
  language for interface text, and `--lang` / `opts.lang` / MCP `lang` select the **message language**
  of diagnostics only (error text is translated via `translateMessage(lang, text)`), never the pseudocode language.
- Menu labels are English: `touching("edge")`, `item of list("last", xs)`, `stop("all")`, etc.
- Variable assignment is `name = expr` (or `+=` / `-=`); Python-style convenience auto-declares a
  variable on first assignment, or declare explicitly with `global` / `var` / `private` / `list`.

### Example naming

Examples are English-only files named **`<english-name>-en.pseudo`**, in `examples/` (and one level
down for games that carry their own `assets/` folder). The **Load example** button always loads
`hello-en.pseudo`, and the **Load example** menu lists every `.pseudo` under `examples/` by its leading `#` comment.

## Examples

| File | What it demonstrates |
|:--|:--|
| `hello-en.pseudo` | Bouncing-ball program: global/private variables, a list, a custom block, broadcasts, clones, hats (~50 blocks). |
| `snake-en.pseudo` | A playable snake game: grid movement, keyboard input, grows on food, ends on wall/self, clone pool for the body. |
| `pen-en.pseudo` | Pen extension plus Stretch: a Fibonacci spiral, then stretching. |
| `lists-en.pseudo` | List index dropdowns (`last` / `random` / `all`), list contents, iteration, lookup. |
| `menus-en.pseudo` | Static dropdowns (layer, time, maths, keys) and runtime-populated menus (point towards, go to). |
| `media-en.pseudo` | Importing real costumes, backdrops and sounds from `examples/assets/`. |
| `advanced-en.pseudo` | TurboWarp / Stretch blocks: camera, scene alignment, rotation style, stretch, counter, for-each, while, warp. |
| `scale-en.pseudo` | Music extension, a custom block with a parameter, and a list. |
| `tetris-en.pseudo` | Tetris: custom blocks, lists, clones, broadcast choreography. |
| `asteroids/asteroids-en.pseudo` | Asteroids game with its own assets folder. |
| `bomberman/bomberman-en.pseudo` | Bomberman game with its own assets folder. |

## Pseudocode in one screen

```pseudo
# comment
global score = 0
sprite ball:
  # var = shared variable (lives on the stage); private = only this sprite sees it
  var height = 180
  var speed = 0
  private lastHeight = 0
  list trail
  costume "assets/head.svg"
  def step(gravity: num):
    speed += gravity
    height -= speed
    if height < 0:
      height = 0 - height
      speed = 0
    else:
      pass
    add to list(height, trail)
  def buildPool(n: num) warp:
    repeat (n):
      create clone myself
  when green flag clicked:
    forever:
      step(1)
      if (touching("edge") and True):
        turn right(180)
  when key pressed("space"):
    create clone myself
  when I receive("end"):
    say(join("landed ", timer))
stage:
  backdrop "assets/field.svg"
  when green flag clicked:
    show variable(score)
```

Rules that bite:

- Indentation decides block nesting. Hats and C-blocks end with `:`. `if cond:`, `elif cond:`, `else:` work Python-style.
- Assign with `=` or `+=` / `-=` (or `←` if you like, though `=` is preferred). `<-` is **not** an operator.
- `#` (and `//`) comments can be inline; `#` inside a quoted string survives.
- Dropdown arguments go in **quotes** — `touching("edge")`, `item of list("last", xs)`, `stop("all")`.
- Wrap compound boolean expressions in parentheses when nesting `and`/`or`/`not` inside `if (...):` — write `if (a == 1 and not loud):`.
- Multi-word English reporter aliases such as `days since 2000` or `x position` work bare or with `()` in expressions.
- Custom block names are single tokens — use `placeFood`, not `place food`. Parameter types: `num`, `str`, `bool`.
- Use `warp` for custom blocks doing heavy non-visual work (bulk clones, rebuilding lists), never with `wait`.
- Prefer **SVG** assets; Scratch re-encodes bitmaps and loses quality.

## Commands

| Command | What it does |
|:--|:--|
| `npm run start` | Electron desktop app. |
| `npm run compile -- <in.pseudo> -o <out.sb3>` | CLI compile. Options: `--json`, `--parse-check`, `--no-validate`, `--base-dir dir`, `--lang zh-Hans\|zh-Hant\|en\|ja`. Pass a `.sb3` input to decompile back to `.pseudo` (`--no-media` skips media export). |
| `npm run mcp` / `npm run mcp:selftest` | Run the MCP stdio server / run its standalone smoke check (see [docs/mcp.md](docs/mcp.md)). |
| `npm test` | English-only pseudocode + MCP unit tests: block-shape assertions, `scratch-parser` schema checks, real `scratch-vm` execution, MCP contract. |
| `npm run check-catalog` | Verifies the block metadata against the `scratch-blocks` / `scratch-vm` sources in `.ref/`. |
| `node scripts/check-mcp-catalog.mjs` | Extra catalog/MCP checks: tool schemas, `op` <-> `get_block` round-trip, `hat:true`, English-only menus and aliases. |
| `npm run smoke` | 52 end-to-end assertions in a real Electron window (needs a desktop session). |
| `npm run extract-catalog` / `extract-extensions` | Regenerate `src/core/generated-*.json` from `.ref/`. |
| `npm run demo-assets` | Regenerate `examples/assets/` (no downloads needed). |
| `npm run regen` | extract + check-catalog + test. |
| `npm run dist` | Windows portable build into `dist/`. |

### Definition of done

`npm run check-catalog` green → `npm test` green → `npm run smoke` green
(last line `SMOKE PASS`) → for a release, the source inside the `.exe` has the
same md5 as the working tree and the process starts.

## Layout

```
src/cli.js            command line entry point
src/mcp.js            MCP stdio entry point
src/mcp/tools.js      MCP tool definitions and pure tool implementations
src/mcp/server.js     newline-delimited JSON-RPC 2.0 stdio server
src/build.js          compile + resolve media + pack .sb3
src/core/compiler.js  lexer / parser / block emitter
src/core/catalog.js   block metadata (opcodes, slots, dropdowns)
src/core/aliases-i18n.js  zh-Hant / ja aliases, keywords, menu labels
src/core/i18n.js      UI copy, syntax cheat sheet, message translation
src/core/validate.js  structural self-check on the emitted project
src/core/project.js   .sb3 packing, costume/sound parsing, placeholder assets
electron/             main process, menu, IPC
renderer/             editor UI
examples/             the examples above (assets/ inside)
test/                 node:test suites + the Electron smoke test
scripts/              catalog extraction and asset generation
.ref/                 vendored scratch-blocks / scratch-vm sources (metadata ground truth)
```

## How it works

**`scratch-blocks` / `scratch-vm` are the single source of truth for block
metadata, and this repo emits `.sb3` itself** — it does not go through
scratch-vm's serialiser. Opcodes, input and field names, and the raw dropdown
values are extracted from the vendored sources into `generated-catalog.json` /
`generated-extensions.json`, and `npm run check-catalog` fails the build if the
hand-written tables drift from them.

This matters because **the failure mode of a compiler like this is silently
dropping content, not throwing**. A missing `CONDITION` declaration once made
`if…else…` compile without its condition and its entire then-branch, with no
error at all. So every change needs two kinds of evidence: the shape of the
emitted blocks, and a real run in the VM.

## Not supported

- Return values from custom blocks.
- `sensing_of` ("… of …") — its options are only known at runtime.
- Dropdown menus for the hardware extensions (microbit, wedo2, ev3, boost,
  makeymakey, gdxfor, text2speech); their options have no zh-Hant / ja labels.
- Reverse import (`.sb3` → pseudocode) IS implemented (`src/core/decompile.js`, CLI `.sb3` input and the MCP `decompile_sb3` tool); known lossy cases are reported as `problems` / `notes`.
