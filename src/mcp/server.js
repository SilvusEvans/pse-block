// Minimal, dependency-free MCP server over stdio using JSON-RPC 2.0 (newline-delimited JSON).
// Implements MCP lifecycle (initialize / notifications/initialized / ping) and tools capability
// (tools/list, tools/call) per MCP 2024-11-05 / 2025-03-26 / 2025-06-18 wire rules.
// All logs go to stderr only; stdout is reserved strictly for JSON-RPC messages.
import {createInterface} from 'node:readline';
import {TOOL_DEFINITIONS, callTool, McpToolError} from './tools.js';

export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0];

function rpcError(id, code, message, data) {
  return {jsonrpc: '2.0', id: id === undefined ? null : id, error: {code, message, ...(data !== undefined ? {data} : {})}};
}

function rpcResult(id, result) {
  return {jsonrpc: '2.0', id, result};
}

export function createMcpServer({serverInfo = {name: 'pseudo2sb3-mcp', version: '0.1.0'}} = {}) {
  async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      // Notifications (no id) never get a response, even if malformed.
      if (msg && msg.id === undefined) return null;
      return rpcError(msg && msg.id !== undefined ? msg.id : null, -32600, 'Invalid Request');
    }
    const isNotification = msg.id === undefined;
    const {id, method, params} = msg;

    try {
      switch (method) {
        case 'initialize': {
          if (isNotification) return null;
          const requested = params && params.protocolVersion;
          const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_PROTOCOL_VERSION;
          return rpcResult(id, {
            protocolVersion,
            capabilities: {tools: {listChanged: false}},
            serverInfo: {...serverInfo},
            instructions: 'pseudo2sb3 伪代码编译 / 反编译 / 积木目录查询。生成 .sb3 前可先用 list_blocks、get_block、get_syntax 查询准确的别名与菜单选项。'
          });
        }
        case 'notifications/initialized':
        case 'notifications/cancelled':
          return null;
        case 'ping':
          return isNotification ? null : rpcResult(id, {});
        case 'tools/list':
          return isNotification ? null : rpcResult(id, {tools: TOOL_DEFINITIONS});
        case 'tools/call': {
          if (isNotification) return null;
          const p = params && typeof params === 'object' ? params : {};
          const toolName = p.name;
          if (typeof toolName !== 'string') return rpcResult(id, errorContent('tools/call 缺少 name 参数', 'INVALID_PARAMS'));
          try {
            const {payload, isError} = await callTool(toolName, p.arguments || {});
            return rpcResult(id, successContent(payload, isError));
          } catch (e) {
            const isKnown = e instanceof McpToolError;
            return rpcResult(id, errorContent(e.message || String(e), isKnown ? e.code : 'INTERNAL_ERROR', isKnown ? e.details : undefined));
          }
        }
        case 'resources/list':
          return isNotification ? null : rpcError(id, -32601, 'Resources not supported; use tools (list_blocks, get_block, get_syntax)');
        case 'prompts/list':
          return isNotification ? null : rpcError(id, -32601, 'Prompts not supported; use tools');
        default:
          if (method.startsWith('notifications/')) return null;
          return isNotification ? null : rpcError(id, -32601, `Method not found: ${method}`);
      }
    } catch (e) {
      if (isNotification) return null;
      return rpcError(id, -32603, e.message || String(e));
    }
  }

  return {handleMessage};
}

function successContent(payload, isError) {
  return {
    content: [{type: 'text', text: JSON.stringify(payload)}],
    structuredContent: payload,
    isError: !!isError
  };
}

function errorContent(message, code, details) {
  const body = {ok: false, code, error: message, ...(details !== undefined ? {details} : {})};
  return {
    content: [{type: 'text', text: `${code}: ${message}`}],
    structuredContent: body,
    isError: true
  };
}

function summarizeForText(p) {
  if (p && p.pseudo !== undefined) return `反解完成：${p.targetCount} 个对象，${p.totalBlocks} 个积木${p.savedTo ? `，已写入 ${p.savedTo}` : ''}（完整伪代码见 structuredContent.pseudo）`;
  if (p && Array.isArray(p.blocks)) return `找到 ${p.total} 个积木，本次返回 ${p.blocks.length} 个（完整结果见 structuredContent.blocks）`;
  if (p && p.syntax) return p.syntax;
  return JSON.stringify(p);
}

export async function runStdioServer({input = process.stdin, output = process.stdout, serverInfo} = {}) {
  const server = createMcpServer({serverInfo});
  const rl = createInterface({input, crlfDelay: Infinity});
  const write = msg => {
    if (!msg) return;
    output.write(JSON.stringify(msg) + '\n');
  };
  let chain = Promise.resolve();
  rl.on('line', line => {
    const trimmed = line.trim();
    if (!trimmed) return;
    chain = chain.then(async () => {
      let msg;
      try { msg = JSON.parse(trimmed); }
      catch { write(rpcError(null, -32700, 'Parse error')); return; }
      // Support JSON-RPC batches as well (client may send a small batch).
      if (Array.isArray(msg)) {
        for (const item of msg) write(await server.handleMessage(item));
      } else {
        write(await server.handleMessage(msg));
      }
    }).catch(e => {
      write(rpcError(null, -32603, e.message || String(e)));
    });
  });
  await new Promise(resolve => rl.on('close', resolve));
  await chain;
}
