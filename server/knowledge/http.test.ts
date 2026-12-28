import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../accounts/service';
import { createApiHandler, type ApiDeps } from '../http/app';
import { createRequestGuard } from '../http/guard';
import { Hub } from '../http/sse';
import { setQuiet } from '../log';
import { NameStore } from '../model/names';
import { Office } from '../model/office';
import { tempDir } from '../test/fixtures';
import { createKnowledgeRoutes } from './http';
import { KnowledgeStore } from './store';

setQuiet(true);

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  setQuiet(true);
});

function makeKnowledge(): { store: KnowledgeStore; root: string } {
  const tmp = tempDir('fx-knowledge-http-');
  cleanups.push(tmp.cleanup);
  const root = join(tmp.dir, 'vault');
  mkdirSync(join(root, 'projeto'), { recursive: true });
  writeFileSync(join(root, 'projeto', 'nota.md'), '---\nprojeto: projeto\ncomputador: NOTEBOOK\n---\n# Contrato de teste\nBusca local funciona.', 'utf8');
  const store = new KnowledgeStore({
    enabled: true,
    root,
    scopeConfig: { scopes: [{ path: 'projeto', project: 'projeto', computer: 'NOTEBOOK' }], maxResults: 2 },
  });
  return { store, root };
}

async function start(extra: Partial<ApiDeps> = {}): Promise<{ base: string; close: () => Promise<void> }> {
  const tmp = tempDir('fx-knowledge-http-srv-');
  cleanups.push(tmp.cleanup);
  const late: { office?: Office } = {};
  const accounts = new AccountsService({ dirs: [], home: tmp.dir, env: {}, onChange: () => late.office?.markDirty() });
  const office = new Office({
    names: new NameStore(null),
    version: '9.9.9',
    startedAt: Date.now(),
    accounts: (s) => accounts.list(s),
    sources: () => [],
    accountName: () => undefined,
  });
  late.office = office;
  const hub = new Hub(office, { throttleMs: 10 });
  hub.start();
  const api = createApiHandler({ office, hub, accounts, sources: () => [], version: '9.9.9', inDocker: false, ...extra });
  const guard = createRequestGuard({ allowedHosts: new Set(['fx-intelligence.lan']) });
  const server = http.createServer((req, res) => {
    if (guard(req, res)) return;
    if (!api(req, res, new URL(req.url ?? '/', 'http://x'))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((ok) => {
      hub.stop();
      server.closeAllConnections();
      server.close(() => ok());
    }),
  };
}

function raw(base: string, path: string, opts: { method?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; body: string }> {
  const u = new URL(base);
  return new Promise((ok, fail) => {
    const req = http.request({ host: u.hostname, port: u.port, path, method: opts.method ?? 'GET', headers: opts.headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => ok({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', fail);
    req.end();
  });
}

describe('API HTTP do conhecimento', () => {
  it('desligado por padrão: status e busca respondem sem dados', async () => {
    const store = new KnowledgeStore({ enabled: false });
    const env = await start({ knowledge: createKnowledgeRoutes(store) });
    cleanups.push(env.close);
    const status = await (await fetch(`${env.base}/api/knowledge/status`)).json() as Record<string, unknown>;
    expect(status).toMatchObject({ enabled: false, available: false, notesIndexed: 0, reason: 'disabled' });
    const search = await (await fetch(`${env.base}/api/knowledge/search?q=contrato`)).json() as Record<string, unknown>;
    expect(search).toMatchObject({ available: false, reason: 'disabled', results: [], total: 0, truncated: false });
  });

  it('status e busca funcionam no loopback, com limites e sem cache', async () => {
    const { store, root } = makeKnowledge();
    const env = await start({ knowledge: createKnowledgeRoutes(store) });
    cleanups.push(env.close);
    const res = await fetch(`${env.base}/api/knowledge/status`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toMatchObject({ enabled: true, available: true, notesIndexed: 1, scopes: ['projeto'] });

    const searchRes = await fetch(`${env.base}/api/knowledge/search?q=contrato&project=projeto&computer=NOTEBOOK&limit=2`);
    expect(searchRes.status).toBe(200);
    const body = await searchRes.json() as { available: boolean; results: Array<Record<string, unknown>>; truncated: boolean };
    expect(body.available).toBe(true);
    expect(body.results).toHaveLength(1);
    expect(body.results[0]).toMatchObject({ path: 'projeto/nota.md', project: 'projeto', computer: 'NOTEBOOK' });
    expect(JSON.stringify(body)).not.toContain(root);

    const longQuery = 'x'.repeat(5_000);
    expect((await fetch(`${env.base}/api/knowledge/search?q=${longQuery}`)).status).toBe(400);
    expect((await fetch(`${env.base}/api/knowledge/search?q=contrato&limit=999`)).status).toBe(400);
    expect((await fetch(`${env.base}/api/knowledge/search`)).status).toBe(400);
  });

  it('rejeita métodos não-GET, rotas inválidas e acesso fora do loopback', async () => {
    const { store } = makeKnowledge();
    const env = await start({ knowledge: createKnowledgeRoutes(store) });
    cleanups.push(env.close);

    const post = await fetch(`${env.base}/api/knowledge/search?q=contrato`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(post.status).toBe(405);
    expect(post.headers.get('allow')).toContain('GET');

    expect((await fetch(`${env.base}/api/knowledge/desconhecido`)).status).toBe(404);
    const nonLoopback = await raw(env.base, '/api/knowledge/status', { headers: { Host: 'fx-intelligence.lan' } });
    expect(nonLoopback.status).toBe(403);
    const loopback = await raw(env.base, '/api/knowledge/status', { headers: { Host: `127.0.0.1:${new URL(env.base).port}` } });
    expect(loopback.status).toBe(200);

    const remoteEnv = await start({
      knowledge: createKnowledgeRoutes(store),
      remote: { is: () => true, allows: () => false },
    });
    cleanups.push(remoteEnv.close);
    const remote = await fetch(`${remoteEnv.base}/api/knowledge/status`);
    expect(remote.status).toBe(403);
  });

  it('sem o handler de conhecimento, /api/knowledge responde 404', async () => {
    const env = await start();
    cleanups.push(env.close);
    expect((await fetch(`${env.base}/api/knowledge/status`)).status).toBe(404);
  });

  it('contexto local exige projeto e computador e devolve citações limitadas', async () => {
    const tmp = tempDir('fx-knowledge-http-ctx-');
    cleanups.push(tmp.cleanup);
    const root = join(tmp.dir, 'vault');
    mkdirSync(join(root, 'projeto'), { recursive: true });
    writeFileSync(join(root, 'projeto', 'nota.md'), '# Contrato\ncontrato local do projeto', 'utf8');
    const store = new KnowledgeStore({
      enabled: true,
      root,
      scopeConfig: { scopes: [{ path: 'projeto', project: 'projeto', computer: 'NOTEBOOK', allowPromptInjection: true, allowedDestinations: ['codex:codex:test'] }] },
    });
    const env = await start({ knowledge: createKnowledgeRoutes(store) });
    cleanups.push(env.close);

    const res = await fetch(`${env.base}/api/knowledge/context?q=contrato&project=projeto&computer=NOTEBOOK&economy=1&destination=codex%3Acodex%3Atest`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json() as { available: boolean; text: string; citations: Array<{ path: string }> };
    expect(body.available).toBe(true);
    expect(body.text).toContain('projeto/nota.md');
    expect(body.citations.map((c) => c.path)).toEqual(['projeto/nota.md']);

    expect((await fetch(`${env.base}/api/knowledge/context?q=contrato&project=projeto`)).status).toBe(400);
    expect((await fetch(`${env.base}/api/knowledge/context?q=contrato&computer=NOTEBOOK`)).status).toBe(400);
    expect((await fetch(`${env.base}/api/knowledge/context`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(405);
  });
});
