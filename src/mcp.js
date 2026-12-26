#!/usr/bin/env node
// pseudo2sb3 MCP server entry point (stdio transport).
// Usage: node src/mcp.js   (or: npm run mcp)
// Never print to stdout except MCP JSON-RPC frames — pass diagnostics to stderr if needed.
import {runStdioServer} from './mcp/server.js';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

runStdioServer({serverInfo: {name: 'pseudo2sb3-mcp', version: pkg.version}}).catch(err => {
  process.stderr.write(`[pseudo2sb3-mcp] fatal: ${err && err.stack || err}\n`);
  process.exit(1);
});
