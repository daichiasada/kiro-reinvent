// Read-only MCP server (Streamable HTTP, JSON responses only) for personal AI tools such as Kiro and Claude.
// Lambda Function URL, AuthType NONE: the bearer token (personal access token minted in the app) is the only credential.
// POST = JSON-RPC, GET = 405. Nothing here writes to S3; the only write is lastUsedAt on the caller's own token row.
// Logs never contain tokens, arguments or content.
import { authenticate, type AuthDeps } from './auth';
import { getModel, type BackupSource } from './data';
import { getPrompt, PROMPTS } from './prompts';
import { ArgError, callTool, toolList } from './tools';

interface UrlEvent {
  headers?: Record<string, string | undefined>;
  body?: string;
  isBase64Encoded?: boolean;
  requestContext?: { http?: { method?: string; sourceIp?: string } };
}
interface UrlResult { statusCode: number; headers: Record<string, string>; body: string }

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const MAX_BODY = 64_000;
const H = { 'content-type': 'application/json', 'cache-control': 'no-store' };

const res = (statusCode: number, payload?: unknown, extra: Record<string, string> = {}): UrlResult => ({
  statusCode, headers: { ...H, ...extra }, body: payload === undefined ? '' : JSON.stringify(payload),
});
const rpcError = (id: unknown, code: number, message: string, status = 200) =>
  res(status, { jsonrpc: '2.0', id: id ?? null, error: { code, message } });

const log = (o: Record<string, unknown>) => console.log(JSON.stringify({ ev: 'mcp', ...o }));

export function makeHandler(auth: AuthDeps, source: BackupSource) {
  return async (event: UrlEvent): Promise<UrlResult> => {
    const t0 = Date.now();
    const method = event.requestContext?.http?.method ?? '';
    if (method !== 'POST') {
      log({ status: 405 });
      return res(405, { error: 'method_not_allowed' }, { allow: 'POST' });
    }
    const hdr = (k: string) => event.headers?.[k] ?? event.headers?.[k.toLowerCase()];
    const a = await authenticate(hdr('authorization'), event.requestContext?.http?.sourceIp ?? 'unknown', auth).catch(() => undefined);
    if (!a) { log({ status: 500, stage: 'auth' }); return rpcError(null, -32603, 'Internal error', 500); }
    if (!a.ok) {
      log({ status: a.status, auth: a.reason });
      return res(a.status, { error: a.reason === 'rate' ? 'rate_limited' : 'unauthorized' }, a.status === 401 ? { 'www-authenticate': 'Bearer realm="retranslate-mcp"' } : { 'retry-after': '60' });
    }

    const raw = event.body ? (event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body) : '';
    if (raw.length > MAX_BODY) return rpcError(null, -32600, 'Request too large', 413);
    let msg: any;
    try { msg = JSON.parse(raw); } catch { return rpcError(null, -32700, 'Parse error', 400); }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return rpcError(msg && typeof msg === 'object' && !Array.isArray(msg) ? msg.id : null, -32600, 'Invalid Request', 400);
    }
    const id = msg.id;
    const isNotification = id === undefined;
    if (!isNotification && typeof id !== 'string' && typeof id !== 'number') return rpcError(null, -32600, 'Invalid Request', 400);
    if (isNotification) { log({ status: 202, rpc: String(msg.method).slice(0, 40) }); return { statusCode: 202, headers: { 'cache-control': 'no-store' }, body: '' }; }

    const ok = (result: unknown) => res(200, { jsonrpc: '2.0', id, result });
    const params = msg.params && typeof msg.params === 'object' && !Array.isArray(msg.params) ? (msg.params as Record<string, unknown>) : undefined;
    let out: UrlResult;
    let rpc = 'other';
    try {
      switch (msg.method) {
        case 'initialize': {
          rpc = 'initialize';
          const want = typeof params?.protocolVersion === 'string' ? params.protocolVersion : '';
          out = ok({
            protocolVersion: VERSIONS.includes(want) ? want : VERSIONS[0],
            capabilities: { tools: { listChanged: false }, prompts: { listChanged: false } },
            serverInfo: { name: 'retranslate-readonly', version: '1.0.0' },
            instructions: 're:Translate のクラウドバックアップを読み取り専用で返します。まず get_backup_status で鮮度を確認してください。',
          });
          break;
        }
        case 'ping': rpc = 'ping'; out = ok({}); break;
        case 'tools/list': rpc = 'tools/list'; out = ok({ tools: toolList() }); break;
        case 'prompts/list': rpc = 'prompts/list'; out = ok({ prompts: PROMPTS }); break;
        case 'prompts/get': {
          rpc = 'prompts/get';
          const p = typeof params?.name === 'string' ? getPrompt(params.name, params.arguments as Record<string, unknown> | undefined) : undefined;
          out = p ? ok(p) : rpcError(id, -32602, 'Unknown prompt');
          break;
        }
        case 'tools/call': {
          rpc = 'tools/call';
          if (typeof params?.name !== 'string') { out = rpcError(id, -32602, 'name required'); break; }
          const known = toolList().some((t) => t.name === params.name);
          if (!known) { out = rpcError(id, -32602, 'Unknown tool'); break; }
          const now = auth.now();
          const m = await getModel(a.identityId, source, now);
          if (!m) {
            out = ok({ content: [{ type: 'text', text: JSON.stringify({ error: 'no_backup', message: 'クラウドバックアップがまだありません。アプリのデータ管理でバックアップを実行してください。' }) }] });
            break;
          }
          out = ok(callTool(params.name, params.arguments, m, now));
          break;
        }
        default: out = rpcError(id, -32601, 'Method not found');
      }
    } catch (e) {
      if (e instanceof ArgError) out = rpcError(id, -32602, e.message);
      else {
        log({ status: 500, rpc, err: (e as { code?: string; name?: string }).code ?? (e as Error).name });
        const tooLarge = (e as { code?: string }).code === 'too_large';
        return rpcError(id, -32603, tooLarge ? 'Backup too large' : 'Internal error', 500);
      }
    }
    log({ status: out.statusCode, rpc, ms: Date.now() - t0 });
    return out;
  };
}
