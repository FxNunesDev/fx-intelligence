// Gateway HTTPS dedicado ao FX Worker, ligado somente ao IPv4 Tailscale deste PC.
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:https';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { join } from 'node:path';
import { X509Certificate } from 'node:crypto';
import { promisify } from 'node:util';
import type { TailnetStatus } from '../tailnet/status';
import { WorkerManager, type WorkerCommandKind } from './manager';

const execFileAsync = promisify(execFile);
const PORT = 4752;
const MAX_BODY = 1_000_000;
const TOKEN_RE = /^[A-Za-z0-9_-]{40,64}$/;
const UUID_RE = /^[0-9a-f-]{36}$/i;
const COMMANDS = new Set<WorkerCommandKind>(['browse', 'models', 'codex-models', 'claude-models', 'model', 'start', 'prompt', 'mode', 'cancel', 'permission', 'update', 'mcp-status', 'setup-mcp', 'setup-claude', 'setup-claude-credentials', 'automation-list', 'automation-info', 'automation-refresh', 'evidence-check']);

function readJson(req: import('node:http').IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let raw = ''; let size = 0;
    req.setEncoding('utf8');
    req.on('data', (part: string) => { size += Buffer.byteLength(part); if (size > MAX_BODY) { reject(new Error('body-too-large')); req.destroy(); } else raw += part; });
    req.on('end', () => { try { const value = JSON.parse(raw); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid-json'); resolve(value as Record<string, unknown>); } catch (error) { reject(error); } });
    req.on('error', reject);
  });
}
function json(res: import('node:http').ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}
function tailnetV4(status: TailnetStatus): { address: string; dnsName: string } | undefined {
  const address = status.self?.addresses.find((ip) => isIPv4(ip) && /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip));
  const dnsName = status.self?.dnsName?.replace(/\.$/, '').toLowerCase();
  return status.available && address && dnsName?.endsWith('.ts.net') ? { address, dnsName } : undefined;
}
/** Endereço e nome MagicDNS que o gateway usa; o supervisor compara para detectar mudança de tailnet. */
export function tailnetEndpoint(status: TailnetStatus): { address: string; dnsName: string } | undefined { return tailnetV4(status); }
function peerIpv4(addr: string | undefined): string { return (addr ?? '').replace(/^::ffff:/i, '').replace(/^\[|\]$/g, ''); }

async function ensureTls(dataDir: string, dnsName: string): Promise<{ cert: string; key: string }> {
  const dir = join(dataDir, 'fx-worker-tls'); mkdirSync(dir, { recursive: true });
  const cert = join(dir, 'gateway.crt'); const key = join(dir, 'gateway.key');
  let renew = true;
  if (existsSync(cert) && existsSync(key)) {
    try { renew = new Date(new X509Certificate(readFileSync(cert)).validTo).getTime() - Date.now() < 30 * 24 * 60 * 60 * 1000; } catch { renew = true; }
  }
  if (renew) await execFileAsync('tailscale', ['cert', `--cert-file=${cert}`, `--key-file=${key}`, dnsName], { windowsHide: true, timeout: 30_000, maxBuffer: 32_000 });
  const x509 = new X509Certificate(readFileSync(cert));
  if (new Date(x509.validTo).getTime() <= Date.now() || !x509.subjectAltName?.includes(dnsName)) throw new Error('O certificado Tailscale não cobre o nome deste computador.');
  return { cert, key };
}

export interface WorkerGateway {
  server: Server;
  address: string;
  dnsName: string;
  close(): Promise<void>;
  status(): { available: boolean; url?: string; message?: string };
}

/** Inicializa quando Tailscale está ativo e MagicDNS oferece um certificado HTTPS válido. */
export async function startWorkerGateway(opts: { manager: WorkerManager; dataDir: string; tailnet: () => Promise<TailnetStatus>; port?: number }): Promise<WorkerGateway> {
  const tailnet = await opts.tailnet();
  const self = tailnetV4(tailnet);
  if (!self) throw new Error(tailnet.message ?? 'Tailscale ativo e um nome MagicDNS *.ts.net são necessários para habilitar o FX Worker.');
  const tls = await ensureTls(opts.dataDir, self.dnsName);
  const server = createServer({ cert: readFileSync(tls.cert), key: readFileSync(tls.key) }, (req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'https://fx-worker.invalid');
      if (req.headers.origin) return json(res, 403, { error: 'origem de navegador recusada' });
      // Artefatos portáteis (REA/Ghidra/JDK) para provisionamento dos Workers; autenticação igual à do Worker.
      const artifactMatch = /^\/v1\/workers\/([0-9a-f-]{36})\/artifacts\/([a-z0-9.-]+)$/i.exec(url.pathname);
      if (req.method === 'GET' && artifactMatch) {
        if (!UUID_RE.test(artifactMatch[1])) return json(res, 404, { error: 'rota desconhecida' });
        const worker = opts.manager.authenticate(artifactMatch[1], req.headers.authorization?.replace(/^Bearer\s+/i, ''), peerIpv4(req.socket.remoteAddress));
        if (!worker) return json(res, 401, { error: 'credencial do Worker inválida ou revogada' });
        const name = artifactMatch[2];
        if (!/^(jdk|ghidra|rea)\.zip$/.test(name)) return json(res, 404, { error: 'artefato desconhecido' });
        const file = join(opts.dataDir, 'mcp-artifacts', name);
        try {
          const st = statSync(file);
          if (!st.isFile()) return json(res, 404, { error: 'artefato não encontrado' });
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store' });
          createReadStream(file).on('error', () => res.destroy()).pipe(res);
        } catch {
          return json(res, 404, { error: 'artefato não encontrado no servidor' });
        }
        return;
      }
      if (req.method !== 'POST') return json(res, 405, { error: 'método não permitido' });
      let body: Record<string, unknown>;
      try { body = await readJson(req); } catch { return json(res, 400, { error: 'JSON inválido ou grande demais' }); }
      if (url.pathname === '/v1/pair') {
        const code = typeof body.code === 'string' ? body.code : '';
        const nodeId = typeof body.nodeId === 'string' ? body.nodeId : '';
        if (code.length > 80 || nodeId.length > 128) return json(res, 400, { error: 'dados de pareamento inválidos' });
        const input = { code, nodeId, name: typeof body.name === 'string' ? body.name : '', os: typeof body.os === 'string' ? body.os : '', version: typeof body.version === 'string' ? body.version : '', opencode: typeof body.opencode === 'string' ? body.opencode : undefined };
        const remoteAddress = peerIpv4(req.socket.remoteAddress);
        const result = opts.manager.pair(input, remoteAddress);
        return result ? json(res, 200, result) : json(res, 403, { error: opts.manager.pairFailure(input, remoteAddress) });
      }
      const match = /^\/v1\/workers\/([0-9a-f-]{36})\/(poll|heartbeat|report)$/.exec(url.pathname);
      if (!match || !UUID_RE.test(match[1])) return json(res, 404, { error: 'rota desconhecida' });
      const worker = opts.manager.authenticate(match[1], req.headers.authorization?.replace(/^Bearer\s+/i, ''), peerIpv4(req.socket.remoteAddress));
      if (!worker) return json(res, 401, { error: 'credencial do Worker inválida ou revogada' });
      if (match[2] === 'heartbeat') {
        const models = Array.isArray(body.models) ? body.models.flatMap((v) => v && typeof v === 'object' ? [v as NonNullable<typeof worker.models>[number]] : []) : undefined;
        const sessions = Array.isArray(body.sessions)
          ? body.sessions.flatMap((v) => v && typeof v === 'object' ? [v as NonNullable<typeof worker.sessions>[number]] : [])
          : undefined;
        opts.manager.heartbeat(worker, {
          os: typeof body.os === 'string' ? body.os : undefined,
          version: typeof body.version === 'string' ? body.version : undefined,
          opencode: typeof body.opencode === 'string' ? body.opencode : undefined,
          codex: typeof body.codex === 'string' ? body.codex : undefined,
          codexVersion: typeof body.codexVersion === 'string' ? body.codexVersion : undefined,
          claude: typeof body.claude === 'string' ? body.claude : undefined,
          claudeVersion: typeof body.claudeVersion === 'string' ? body.claudeVersion : undefined,
          session: typeof body.session === 'number' && Number.isFinite(body.session) ? body.session : undefined,
          desktop: typeof body.desktop === 'boolean' ? body.desktop : undefined,
          models,
          sessions,
          mcp: body.mcp && typeof body.mcp === 'object' && !Array.isArray(body.mcp) ? body.mcp as never : undefined,
          codexUsage: body.codexUsage && typeof body.codexUsage === 'object' && !Array.isArray(body.codexUsage)
            ? body.codexUsage as never : undefined,
        });
        return json(res, 200, { ok: true });
      }
      if (match[2] === 'poll') return json(res, 200, { commands: await opts.manager.poll(worker.id, 1_500) });
      const commandId = typeof body.commandId === 'string' ? body.commandId : '';
      if (commandId && typeof body.result === 'object' && body.result !== null) return json(res, 200, { ok: opts.manager.respond(commandId, body.result as Record<string, unknown>) });
      if (typeof body.taskId === 'string') return json(res, 200, { ok: opts.manager.event(worker.id, body) });
      return json(res, 400, { error: 'resposta inválida' });
    })().catch(() => { if (!res.headersSent) json(res, 500, { error: 'falha no gateway do Worker' }); else res.destroy(); });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(opts.port ?? PORT, self.address, resolve); });
  const url = `https://${self.dnsName}:${opts.port ?? PORT}`;
  opts.manager.setGateway({ available: true, url });
  let renewing = false;
  const renewal = setInterval(() => {
    if (renewing) return; renewing = true;
    void ensureTls(opts.dataDir, self.dnsName).then((updated) => server.setSecureContext({ cert: readFileSync(updated.cert), key: readFileSync(updated.key) })).catch(() => undefined).finally(() => { renewing = false; });
  }, 12 * 60 * 60 * 1000); renewal.unref?.();
  return { server, address: self.address, dnsName: self.dnsName, status: () => opts.manager.gatewayStatus(), close: () => new Promise<void>((resolve, reject) => { clearInterval(renewal); server.closeAllConnections?.(); server.close((error) => error ? reject(error) : resolve()); }) };
}

export function workerCommandKind(value: unknown): value is WorkerCommandKind { return typeof value === 'string' && COMMANDS.has(value as WorkerCommandKind); }
