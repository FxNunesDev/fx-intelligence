import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../accounts/service';
import { DirectorStore } from '../directors/store';
import { createApiHandler, type ApiDeps } from '../http/app';
import { createRequestGuard } from '../http/guard';
import { Hub } from '../http/sse';
import { setQuiet } from '../log';
import { NameStore } from '../model/names';
import { Office } from '../model/office';
import { tempDir } from '../test/fixtures';
import { createSpecialistRoutes } from './http';
import { SpecialistService, type SpecialistRuntime } from './service';
import { SpecialistStore } from './store';

setQuiet(true);
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  setQuiet(true);
});

function setupService(enabled = true) {
  const tmp = tempDir('fx-specialists-http-');
  cleanups.push(tmp.cleanup);
  const store = new SpecialistStore(join(tmp.dir, 'specialists.json'));
  const directors = new DirectorStore(join(tmp.dir, 'directors.json'));
  const created = directors.create({
    pc: 'local', pcName: 'NOTEBOOK', name: 'Diretor HTTP', engine: 'codex', modelID: 'gpt-test', effort: 'medium', mode: 'plan',
    directory: 'C:\\Projetos\\A', ref: { kind: 'local-codex', threadId: 'thread-d', directory: 'C:\\Projetos\\A' },
  });
  if (!created.ok) throw new Error(created.error);
  const runtime: SpecialistRuntime = {
    async execute(input) {
      return {
        answer: 'FX_STATUS=OK\nResumo: http ok\nEntregas/arquivos: a.md\nEvidências: teste\nRiscos e pendências: nenhum\nPróximo passo: seguir',
        targetKind: 'local-codex',
        targetKey: 'local-codex:thread-r',
        threadId: 'thread-r',
        ...(input.invocation.costKind === 'paid' ? { cost: 0.02 } : {}),
      };
    },
  };
  const service = new SpecialistService({
    enabled,
    store,
    directors,
    catalog: {
      async models() {
        return [
          { id: 'free-model', providerID: 'opencode', cost: { input: 0, output: 0 }, free: true },
          { id: 'paid-model', providerID: 'deepseek', cost: { input: 0.5, output: 1 }, free: false },
          { id: 'unknown-model', providerID: 'opencode' },
        ];
      },
    },
    runtime,
  });
  return { tmp, store, directors, service };
}

async function start(extra: Partial<ApiDeps> = {}): Promise<{ base: string; close: () => Promise<void>; specService?: SpecialistService }> {
  const tmp = tempDir('fx-specialists-http-srv-');
  cleanups.push(tmp.cleanup);
  const late: { office?: Office } = {};
  const accounts = new AccountsService({ dirs: [], home: tmp.dir, env: {}, onChange: () => late.office?.markDirty() });
  const office = new Office({
    names: new NameStore(null), version: '9.9.9', startedAt: Date.now(), accounts: (s) => accounts.list(s), sources: () => [], accountName: () => undefined,
  });
  late.office = office;
  const hub = new Hub(office, { throttleMs: 10 });
  hub.start();
  const api = createApiHandler({ office, hub, accounts, sources: () => [], version: '9.9.9', inDocker: false, ...extra });
  const guard = createRequestGuard({ allowedHosts: new Set(['fx-intelligence.lan']) });
  const server = http.createServer((req, res) => {
    if (guard(req, res)) return;
    if (!api(req, res, new URL(req.url ?? '/', 'http://x'))) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((ok) => { hub.stop(); server.closeAllConnections(); server.close(() => ok()); }),
  };
}

function raw(base: string, path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; body: string }> {
  const u = new URL(base);
  return new Promise((ok, fail) => {
    const req = http.request({ host: u.hostname, port: u.port, path, method: opts.method ?? 'GET', headers: opts.headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { body += chunk; });
      res.on('end', () => ok({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', fail);
    req.end(opts.body);
  });
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

describe('API HTTP de especialistas', () => {
  it('desligado por padrão: leitura informa disabled, mutações retornam 503 e nada é exposto', async () => {
    const { store, service } = setupService(false);
    const env = await start({ specialists: createSpecialistRoutes(service, store) });
    cleanups.push(env.close);
    const status = await (await fetch(`${env.base}/api/specialists/status`)).json() as Record<string, unknown>;
    expect(status).toMatchObject({ enabled: false, profiles: 0, active: 0 });
    const snap = await (await fetch(`${env.base}/api/specialists`)).json() as Record<string, unknown>;
    expect(snap).toEqual({ enabled: false, profiles: [], invocations: [] });
    const create = await fetch(`${env.base}/api/specialists/profiles`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ name: 'x', role: 'revisao', allowedPcs: ['local'], allowedProjects: ['C:\\A'], engine: 'codex', modelID: 'gpt' }) });
    expect(create.status).toBe(503);
  });

  it('cria perfil desabilitado, habilita e executa convocação gratuita com retorno estruturado', async () => {
    const { store, service } = setupService(true);
    const env = await start({ specialists: createSpecialistRoutes(service, store) });
    cleanups.push(env.close);
    const created = await fetch(`${env.base}/api/specialists/profiles`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({ name: 'Revisor HTTP', role: 'revisao', allowedPcs: ['local'], allowedProjects: ['C:\\Projetos\\A'], engine: 'opencode', modelID: 'free-model', providerID: 'opencode', costPolicy: 'free-only' }),
    });
    expect(created.status).toBe(200);
    const createdBody = await created.json() as { profile: { id: string; enabled: boolean; mode: string } };
    expect(createdBody.profile).toMatchObject({ enabled: false, mode: 'plan' });
    const enabled = await fetch(`${env.base}/api/specialists/profiles/${createdBody.profile.id}`, { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ enabled: true }) });
    expect(enabled.status).toBe(200);
    const invoke = await fetch(`${env.base}/api/specialists/invocations`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({ directorId: 'local', profileId: createdBody.profile.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'revisar HTTP' }),
    });
    expect(invoke.status).toBe(202);
    const invoked = await invoke.json() as { invocation: { id: string } };
    const done = await service.waitFor(invoked.invocation.id);
    expect(done).toMatchObject({ status: 'done', summary: 'http ok', deliveries: ['a.md'], evidence: ['teste'], risks: [], nextStep: 'seguir' });
    const one = await (await fetch(`${env.base}/api/specialists/invocations/${invoked.invocation.id}`)).json() as { invocation: Record<string, unknown> };
    expect(one.invocation).toMatchObject({ status: 'done', profileId: createdBody.profile.id });
    const close = await fetch(`${env.base}/api/specialists/invocations/${invoked.invocation.id}/close`, { method: 'POST', headers: JSON_HEADERS, body: '{}' });
    expect(close.status).toBe(200);
    const list = await (await fetch(`${env.base}/api/specialists/invocations`)).json() as { invocations: unknown[] };
    expect(list.invocations.length).toBeGreaterThan(0);
  });

  it('pago exige paidApproved por invocação e preço desconhecido é bloqueado no servidor', async () => {
    const { store, service } = setupService(true);
    const env = await start({ specialists: createSpecialistRoutes(service, store) });
    cleanups.push(env.close);
    const paid = store.createProfile({ name: 'Pago HTTP', role: 'implementacao', enabled: true, allowedPcs: ['local'], allowedProjects: ['C:\\Projetos\\A'], engine: 'opencode', modelID: 'paid-model', providerID: 'deepseek', costPolicy: 'paid-approval' });
    const unknown = store.createProfile({ name: 'Desconhecido HTTP', role: 'implementacao', enabled: true, allowedPcs: ['local'], allowedProjects: ['C:\\Projetos\\A'], engine: 'opencode', modelID: 'unknown-model' });
    const post = (profileId: string, extra: Record<string, unknown> = {}) => fetch(`${env.base}/api/specialists/invocations`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({ directorId: 'local', profileId, pc: 'local', project: 'C:\\Projetos\\A', objective: 'x', ...extra }),
    });
    expect((await post(paid.id)).status).toBe(403);
    expect((await post(unknown.id, { paidApproved: true })).status).toBe(403);
    const ok = await post(paid.id, { paidApproved: true, approvedBy: 'ceo' });
    expect(ok.status).toBe(202);
    const body = await ok.json() as { invocation: { id: string; costKind: string; paidApproved: boolean; costPolicy: string } };
    expect(body.invocation).toMatchObject({ costKind: 'paid', paidApproved: true, costPolicy: 'paid-approval' });
    await service.waitFor(body.invocation.id);
  });

  it('rejeita acesso fora do loopback/remoto, handler ausente e método inválido', async () => {
    const { store, service } = setupService(true);
    const env = await start({ specialists: createSpecialistRoutes(service, store) });
    cleanups.push(env.close);
    expect((await raw(env.base, '/api/specialists/status', { headers: { Host: 'fx-intelligence.lan' } })).status).toBe(403);
    const remoteEnv = await start({ specialists: createSpecialistRoutes(service, store), remote: { is: () => true, allows: () => false } });
    cleanups.push(remoteEnv.close);
    expect((await fetch(`${remoteEnv.base}/api/specialists/status`)).status).toBe(403);
    const noHandler = await start();
    cleanups.push(noHandler.close);
    expect((await fetch(`${noHandler.base}/api/specialists/status`)).status).toBe(404);
    expect((await fetch(`${env.base}/api/specialists/status`, { method: 'POST', headers: JSON_HEADERS, body: '{}' })).status).toBe(404);
    const badProfile = await fetch(`${env.base}/api/specialists/profiles`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ name: 'X', role: 'invalido' }) });
    expect(badProfile.status).toBe(400);
  });
});
