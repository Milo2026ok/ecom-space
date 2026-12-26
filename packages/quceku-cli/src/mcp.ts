import { createInterface } from 'node:readline';
import {
  getLibraryArticle,
  isUncPath,
  listLibraryItems,
  readAuthorizedArticle,
  saveLocalContent,
  searchLibraryAndFolders,
} from './library.js';
import { rebuildGraphAnalysis } from './pm.js';
import { listAllTools, runDeclaredTool } from './tools.js';
import type { McpTarget } from './types.js';

export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_SERVER_INFO = {
  name: 'quceku-mcp',
  version: '2.0.0',
};

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export const MCP_TOOL_DEFINITIONS = [
  {
    name: 'quceku_search_library',
    description: '跨 ~/.quceku/library/ 与已授权本机个人文章目录检索文章和笔记（只读，不上传云端）。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词' },
        source: { type: 'string', enum: ['all', 'library', 'folders'], description: '检索范围（默认 all）' },
        limit: { type: 'number', description: '返回条数上限（默认 15，最大 50）' },
      },
      required: ['query'],
    },
  },
  {
    name: 'quceku_read_article',
    description: '按文章 ID 或已授权目录内的文件路径分段读取全文（严格 realpath 边界校验，拒绝路径穿越与敏感文件）。',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '~/.quceku/library/ 中的文章 ID' },
        path: { type: 'string', description: '已授权本机目录内的 .md/.txt/.html 文件路径' },
        offset: { type: 'number', description: '起始字符偏移（默认 0）' },
        limit: { type: 'number', description: '最大返回字符数（默认 8000）' },
      },
    },
  },
  {
    name: 'quceku_save_local_note',
    description: '将整理好的 Markdown 笔记直接存入本机 ~/.quceku/library/ 并写入本机记忆事件流。',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: '笔记标题' },
        content: { type: 'string', description: 'Markdown 正文内容' },
        tags: {
          type: 'array',
          items: { type: 'string' },
          description: '可选标签数组',
        },
        category: { type: 'string', description: '可选分类名（默认 个人笔记）' },
        sourceUrl: { type: 'string', description: '可选参考来源链接（仅 http/https）' },
      },
      required: ['title', 'content'],
    },
  },
  {
    name: 'quceku_query_graph',
    description: '查询本机个人知识图谱：已沉淀主题权重、周度习惯趋势、客观观察与显式偏好、关联延伸建议。',
    inputSchema: {
      type: 'object',
      properties: {
        weeks: { type: 'number', description: '统计周数（默认 12，范围 2-52）' },
        topic: { type: 'string', description: '可选：按主题关键词筛选' },
      },
    },
  },
  {
    name: 'quceku_list_tools',
    description: '列出内置 5 个纯计算确定性工具，以及 ~/.quceku/tools-whitelist.json 中已登记的本机工具。',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'quceku_run_tool',
    description: '执行内置确定性工具（roi-calculator / sku-margin / clearance / table-cleaner / text-inspector）或经用户显式确认的只读白名单本机工具。',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '工具名称' },
        input: { type: 'object', description: '内置工具结构化输入参数' },
        args: {
          type: 'array',
          items: { type: 'string' },
          description: '白名单只读本机工具的命令行参数数组',
        },
      },
      required: ['name'],
    },
  },
] as const;

function textResult(payload: unknown, isError = false) {
  return {
    content: [
      {
        type: 'text',
        text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

export async function handleMcpRequest(
  req: JsonRpcRequest,
  qucekuHome?: string,
): Promise<JsonRpcResponse | null> {
  const id = req.id ?? null;
  const method = req.method || '';

  // Notifications have no id and expect no response
  if (req.id === undefined && method.startsWith('notifications/')) {
    return null;
  }

  if (method === 'initialize') {
    const clientVersion =
      typeof req.params?.protocolVersion === 'string' ? req.params.protocolVersion : MCP_PROTOCOL_VERSION;
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: clientVersion || MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: {},
          resources: {},
        },
        serverInfo: MCP_SERVER_INFO,
      },
    };
  }

  if (method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: MCP_TOOL_DEFINITIONS,
      },
    };
  }

  if (method === 'tools/call') {
    const name = typeof req.params?.name === 'string' ? req.params.name.trim() : '';
    const args =
      req.params?.arguments && typeof req.params.arguments === 'object' && !Array.isArray(req.params.arguments)
        ? (req.params.arguments as Record<string, unknown>)
        : {};

    try {
      if (name === 'quceku_search_library') {
        const query = typeof args.query === 'string' ? args.query : '';
        const source =
          args.source === 'library' || args.source === 'folders' || args.source === 'all'
            ? args.source
            : 'all';
        const limit = typeof args.limit === 'number' ? args.limit : 15;
        const hits = searchLibraryAndFolders(query, { source, limit, qucekuHome });
        return {
          jsonrpc: '2.0',
          id,
          result: textResult({ query, count: hits.length, hits }),
        };
      }

      if (name === 'quceku_read_article') {
        const res = readAuthorizedArticle({
          id: typeof args.id === 'string' ? args.id : undefined,
          filePath: typeof args.path === 'string' ? args.path : undefined,
          offset: typeof args.offset === 'number' ? args.offset : undefined,
          limit: typeof args.limit === 'number' ? args.limit : undefined,
          qucekuHome,
        });
        if (!res.ok) {
          return { jsonrpc: '2.0', id, result: textResult({ error: res.error }, true) };
        }
        return { jsonrpc: '2.0', id, result: textResult(res) };
      }

      if (name === 'quceku_save_local_note') {
        const title = typeof args.title === 'string' ? args.title.trim() : '';
        const content = typeof args.content === 'string' ? args.content : '';
        if (!title || !content.trim()) {
          return {
            jsonrpc: '2.0',
            id,
            result: textResult({ error: 'title 与 content 均不能为空。' }, true),
          };
        }
        const tags = Array.isArray(args.tags)
          ? args.tags.filter((t): t is string => typeof t === 'string')
          : [];
        const category = typeof args.category === 'string' && args.category.trim() ? args.category.trim() : '个人笔记';
        const sourceUrl = typeof args.sourceUrl === 'string' ? args.sourceUrl : undefined;
        const saved = await saveLocalContent({
          stdinContent: content,
          title,
          sourceUrl,
          sourceType: 'note',
          tags,
          category,
          qucekuHome,
        });
        return {
          jsonrpc: '2.0',
          id,
          result: textResult({
            id: saved.meta.id,
            title: saved.meta.title,
            category: saved.meta.category,
            tags: saved.meta.tags,
            markdown_path: saved.markdownPath,
            html_path: saved.htmlPath,
          }),
        };
      }

      if (name === 'quceku_query_graph') {
        const weeks = typeof args.weeks === 'number' ? args.weeks : 12;
        const topic = typeof args.topic === 'string' ? args.topic : undefined;
        const analysis = rebuildGraphAnalysis({ weeks, topic, qucekuHome });
        return {
          jsonrpc: '2.0',
          id,
          result: textResult({
            weeks: analysis.weeks,
            totals: analysis.totals,
            accumulated_topics: analysis.accumulated_topics.slice(0, 15),
            rising_directions: analysis.rising_directions,
            suggested_extensions: analysis.suggested_extensions,
            weekly_trends: analysis.weekly_trends,
            observations_count: analysis.observations.length,
            preferences_count: analysis.preferences.length,
          }),
        };
      }

      if (name === 'quceku_list_tools') {
        const tools = listAllTools(qucekuHome);
        return {
          jsonrpc: '2.0',
          id,
          result: textResult({
            builtin: tools.builtin.map((t) => ({
              name: t.name,
              description: t.description,
              readOnly: t.readOnly,
              inputSchema: t.inputSchema,
            })),
            whitelisted: tools.whitelisted.map((w) => ({
              name: w.name,
              description: w.description,
              confirmedByUser: w.confirmedByUser,
              readOnly: w.readOnly,
              allowedArgsPattern: w.allowedArgsPattern,
            })),
          }),
        };
      }

      if (name === 'quceku_run_tool') {
        const toolName = typeof args.name === 'string' ? args.name : '';
        if (!toolName) {
          return { jsonrpc: '2.0', id, result: textResult({ error: '缺少必填参数 name。' }, true) };
        }
        const input =
          args.input && typeof args.input === 'object' && !Array.isArray(args.input)
            ? (args.input as Record<string, unknown>)
            : undefined;
        const toolArgs = Array.isArray(args.args) ? args.args.map(String) : undefined;
        const res = await runDeclaredTool(toolName, {
          input,
          args: toolArgs,
          mcpReadOnlyOnly: true,
          qucekuHome,
        });
        return {
          jsonrpc: '2.0',
          id,
          result: textResult(res, !res.ok),
        };
      }

      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `未知工具：${name}` },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        result: textResult({ error: err instanceof Error ? err.message : String(err) }, true),
      };
    }
  }

  if (method === 'resources/list') {
    const items = listLibraryItems(qucekuHome).slice(0, 50);
    const resources = [
      {
        uri: 'quceku://library/index',
        name: '本机归档文章索引',
        mimeType: 'application/json',
        description: '~/.quceku/library/index.json 只读元数据索引',
      },
      {
        uri: 'quceku://graph/summary',
        name: '个人知识积累图谱摘要',
        mimeType: 'application/json',
        description: '近 12 周主题沉淀、周度趋势与关联方向摘要',
      },
      ...items.map((item) => ({
        uri: `quceku://library/${item.id}`,
        name: item.title,
        mimeType: 'text/markdown',
        description: `${item.category} · ${item.saved_at}`,
      })),
    ];
    return { jsonrpc: '2.0', id, result: { resources } };
  }

  if (method === 'resources/read') {
    const uri = typeof req.params?.uri === 'string' ? req.params.uri.trim() : '';
    if (uri === 'quceku://library/index') {
      const items = listLibraryItems(qucekuHome);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify({ count: items.length, items }, null, 2),
            },
          ],
        },
      };
    }
    if (uri === 'quceku://graph/summary') {
      const analysis = rebuildGraphAnalysis({ qucekuHome });
      return {
        jsonrpc: '2.0',
        id,
        result: {
          contents: [
            {
              uri,
              mimeType: 'application/json',
              text: JSON.stringify(analysis, null, 2),
            },
          ],
        },
      };
    }
    if (uri.startsWith('quceku://library/')) {
      const artId = uri.slice('quceku://library/'.length).trim();
      if (!artId || artId.includes('\0') || isUncPath(artId) || /[\\/]|\.\./.test(artId)) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32002, message: `安全边界拒绝：非法的资源标识：${uri}` },
        };
      }
      const art = getLibraryArticle(artId, qucekuHome);
      if (!art) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32002, message: `未找到或安全边界已拒绝访问资源：${uri}` },
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        result: {
          contents: [
            {
              uri,
              mimeType: 'text/markdown',
              text: art.markdown,
            },
          ],
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32002, message: `不支持或拒绝访问的资源 URI：${uri}` },
    };
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  };
}

/**
 * Starts the pure Node.js MCP over stdio server (newline-delimited JSON-RPC 2.0).
 * Strict discipline: NEVER emit logs to stdout; stderr only.
 */
export async function runMcpStdioServer(qucekuHome?: string): Promise<number> {
  process.stderr.write(`[quceku-mcp] stdio server ready (v${MCP_SERVER_INFO.version})\n`);

  return await new Promise<number>((resolvePromise) => {
    const rl = createInterface({
      input: process.stdin,
      crlfDelay: Infinity,
      terminal: false,
    });

    let chain = Promise.resolve();

    const writeResponse = (res: JsonRpcResponse) => {
      process.stdout.write(`${JSON.stringify(res)}\n`);
    };

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      chain = chain.then(async () => {
        let parsed: JsonRpcRequest;
        try {
          parsed = JSON.parse(trimmed) as JsonRpcRequest;
        } catch {
          writeResponse({
            jsonrpc: '2.0',
            id: null,
            error: { code: -32700, message: 'Parse error: invalid JSON' },
          });
          return;
        }

        try {
          const response = await handleMcpRequest(parsed, qucekuHome);
          if (response) {
            writeResponse(response);
          }
        } catch (err) {
          process.stderr.write(`[quceku-mcp] internal error: ${err instanceof Error ? err.message : String(err)}\n`);
          if (parsed.id !== undefined) {
            writeResponse({
              jsonrpc: '2.0',
              id: parsed.id ?? null,
              error: { code: -32603, message: 'Internal error' },
            });
          }
        }
      });
    });

    rl.on('close', () => {
      chain.finally(() => resolvePromise(0));
    });
  });
}

export function buildMcpConfigSnippet(target: McpTarget = 'claude'): Record<string, unknown> {
  const baseServer = {
    command: 'quceku',
    args: ['mcp'],
  };

  if (target === 'codex') {
    return {
      target: 'codex',
      mcp_servers: {
        quceku: {
          ...baseServer,
          type: 'stdio',
        },
      },
    };
  }

  return {
    target,
    mcpServers: {
      quceku: {
        ...baseServer,
      },
    },
  };
}
