import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../accounts/service';
import { DirectorStore } from '../directors/store';
import { createApiHandler } from '../http/app';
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
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const PROJECT = 'C:\\Projetos\\A';

type TestModel = { id: string; providerID: string; name?: string; cost?: { input?: number; output?: number }; free?: boolean; price?: 'free' | 'paid' | 'unknown' };

function setup() {
  const tmp = tempDir('fx-specialists-profile-validation-');
  cleanups.push(tmp.cleanup);
  const store = new SpecialistStore(join(tmp.dir, 'specialists.json'));
  const directors = new DirectorStore(join(tmp.dir, 'directors.json'));
  const created = directors.create({
    pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS', engine: 'codex', modelID: 'gpt-test', effort: 'medium', mode: 'plan',
    directory: PROJECT, ref: { kind: 'local-codex', threadId: 'thread-d', directory: PROJECT },
  });
  if (!created.ok) throw new Error(created.error);
  const calls: string[] = [];
  const runtime: SpecialistRuntime = {
    async execute(input) {
      calls.push(input.invocation.id);
      return {
        answer: 'FX_STATUS=OK\nResumo: ok\nEntregas/arquivos: nenhum\nEvidências: mock\nRiscos e pendências: nenhum\nPróximo passo: nenhum',
        targetKind: 'local-opencode', targetKey: 'local-opencode:sess-1', sessionId: 'sess-1',
      };
    },
  };
  let models: TestModel[] = [
    { id: 'free-model', providerID: 'opencode', name: 'Free', free: true, cost: { input: 0, output: 0 }, price: 'free' },
    { id: 'paid-model', providerID: 'deepseek', name: 'Paid', free: false, cost: { input: 0.5, output: 1 }, price: 'paid' },
    { id: 'unknown-model', providerID: 'opencode', name: 'Unknown', price: 'unknown' },
  ];
  let catalogError = false;
  let catalogCalls = 0;
  const service = new SpecialistService({
    enabled: true, store, directors,
    workers: { list: () => [] },
    catalog: {
      async models(_pc, _project, engine) {
        catalogCalls += 1;
        if (catalogError) throw new Error('catálogo indisponível');
        return engine === 'opencode' ? models : [];
      },
    },
    runtime,
    now: () => 5_000_000,
  });
  return {
    tmp, store, service, calls,
    setModels(next: TestModel[]) { models = next; },
    setCatalogError(value: boolean) { catalogError = value; },
    catalogCalls: () => catalogCalls,
  };
}

async function start(service: SpecialistService, store: SpecialistStore): Promise<{ base: string; close: () => Promise<void> }> {
  const tmp = tempDir('fx-specialists-profile-validation-srv-');
  cleanups.push(tmp.cleanup);
  const late: { office?: Office } = {};
  const accounts = new AccountsService({ dirs: [], home: tmp.dir, env: {}, onChange: () => late.office?.markDirty() });
  const office = new Office({
    names: new NameStore(null), version: '9.9.9', startedAt: Date.now(), accounts: (s) => accounts.list(s), sources: () => [], accountName: () => undefined,
  });
  late.office = office;
  const hub = new Hub(office, { throttleMs: 10 });
  hub.start();
  const api = createApiHandler({
    office, hub, accounts, sources: () => [], version: '9.9.9', inDocker: false,
    specialists: createSpecialistRoutes(service, store),
  });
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

const profileBody = (patch: Record<string, unknown> = {}) => ({
  name: 'Revisor Validado', role: 'revisao', allowedPcs: ['local'], allowedProjects: [PROJECT],
  engine: 'opencode', providerID: 'opencode', modelID: 'free-model', costPolicy: 'free-only', mode: 'plan', ...patch,
});
const reqJson = async (res: Response) => ({ status: res.status, body: await res.json().catch(() => ({})) as Record<string, any> });

describe('proteção de perfis operacionais — modelo/custo/escopo/auditoria', () => {
  it('valida modelo/provedor/preço no servidor antes de habilitar e bloqueia desconhecido, indisponível e pago em free-only', async () => {
    const ctx = setup();
    const env = await start(ctx.service, ctx.store);
    cleanups.push(env.close);
    const post = (body: Record<string, unknown>) => fetch(`${env.base}/api/specialists/profiles`, {
      method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body),
    });

    const free = await reqJson(await post(profileBody({ name: 'Free OK', enabled: true, actor: 'Tester' })));
    expect(free.status).toBe(200);
    expect(free.body.profile).toMatchObject({ enabled: true, modelID: 'free-model', costPolicy: 'free-only' });

    const before = ctx.store.listProfiles().length;
    expect((await reqJson(await post(profileBody({ name: 'Pago em free-only', enabled: true, modelID: 'paid-model', providerID: 'deepseek' })))).status).toBe(403);
    expect((await reqJson(await post(profileBody({ name: 'Desconhecido', enabled: true, modelID: 'unknown-model', providerID: 'opencode' })))).status).toBe(403);
    expect((await reqJson(await post(profileBody({ name: 'Indisponível', enabled: true, modelID: 'nao-existe', providerID: 'opencode' })))).status).toBe(403);
    expect((await reqJson(await post(profileBody({ name: 'Provedor errado', enabled: true, modelID: 'free-model', providerID: 'openrouter' })))).status).toBe(403);
    ctx.setCatalogError(true);
    expect((await reqJson(await post(profileBody({ name: 'Catálogo fora', enabled: true })))).status).toBe(503);
    ctx.setCatalogError(false);
    expect(ctx.store.listProfiles()).toHaveLength(before);
    expect(ctx.calls).toHaveLength(0);

    // Perfil desabilitado pode ser salvo como rascunho; habilitar depois valida e pode ser bloqueado.
    const draft = await reqJson(await post(profileBody({ name: 'Rascunho pago', enabled: false, modelID: 'paid-model', providerID: 'deepseek' })));
    expect(draft.status).toBe(200);
    expect(draft.body.profile.enabled).toBe(false);
    const failedEnable = await reqJson(await fetch(`${env.base}/api/specialists/profiles/${draft.body.profile.id}`, {
      method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ enabled: true, actor: 'Tester' }),
    }));
    expect(failedEnable.status).toBe(403);
    expect(ctx.store.getProfile(draft.body.profile.id)?.enabled).toBe(false);

    // codex-plan é separado: aceita Codex mesmo com catálogo OpenCode fora, mas recusa costPolicy divergente.
    ctx.setCatalogError(true);
    const codexCalls = ctx.catalogCalls();
    const codex = await reqJson(await post(profileBody({ name: 'Codex Plano', role: 'revisao', engine: 'codex', providerID: '', modelID: 'gpt-test', costPolicy: 'codex-plan', enabled: true })));
    expect(codex.status).toBe(200);
    expect(codex.body.profile).toMatchObject({ engine: 'codex', costPolicy: 'codex-plan', enabled: true });
    expect(ctx.catalogCalls()).toBe(codexCalls);
    expect((await reqJson(await post(profileBody({ name: 'Codex errado', engine: 'codex', modelID: 'gpt-test', costPolicy: 'free-only' })))).status).toBe(400);
    ctx.setCatalogError(false);
  });

  it('permite modelo pago somente com paid-approval e exige aprovação individual na execução', async () => {
    const ctx = setup();
    const env = await start(ctx.service, ctx.store);
    cleanups.push(env.close);
    const created = await reqJson(await fetch(`${env.base}/api/specialists/profiles`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify(profileBody({ name: 'Pago Aprovado', role: 'implementacao', mode: 'build', modelID: 'paid-model', providerID: 'deepseek', costPolicy: 'paid-approval', enabled: true, actor: 'Tester' })),
    }));
    expect(created.status).toBe(200);
    const id = created.body.profile.id;
    const invoke = (extra: Record<string, unknown> = {}) => fetch(`${env.base}/api/specialists/invocations`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({ directorId: 'local', profileId: id, project: PROJECT, pc: 'local', objective: 'pago', ...extra }),
    });
    expect((await invoke()).status).toBe(403);
    expect(ctx.calls).toHaveLength(0);
    const ok = await reqJson(await invoke({ paidApproved: true, approvedBy: 'ceo' }));
    expect(ok.status).toBe(202);
    expect(ok.body.invocation).toMatchObject({ costKind: 'paid', paidApproved: true, approvedBy: 'ceo' });
    await ctx.service.waitFor(ok.body.invocation.id);
    expect(ctx.calls).toHaveLength(1);
  });

  it('revalida o catálogo antes de cada execução: modelo removido, desconhecido ou pago em free-only bloqueia sem runtime', async () => {
    const ctx = setup();
    const env = await start(ctx.service, ctx.store);
    cleanups.push(env.close);
    const created = await reqJson(await fetch(`${env.base}/api/specialists/profiles`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify(profileBody({ name: 'Livre Revalidado', role: 'implementacao', modelID: 'free-model', providerID: 'opencode', costPolicy: 'free-only', enabled: true })),
    }));
    expect(created.status).toBe(200);
    const id = created.body.profile.id;
    const invoke = () => fetch(`${env.base}/api/specialists/invocations`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({ directorId: 'local', profileId: id, project: PROJECT, pc: 'local', objective: 'executar' }),
    });
    const first = await reqJson(await invoke());
    expect(first.status).toBe(202);
    await ctx.service.waitFor(first.body.invocation.id);
    expect(ctx.calls).toHaveLength(1);

    ctx.setModels([{ id: 'paid-model', providerID: 'opencode', free: false, cost: { input: 0.5, output: 1 }, price: 'paid' }]);
    expect((await invoke()).status).toBe(403);
    ctx.setModels([{ id: 'free-model', providerID: 'opencode', price: 'unknown' }]);
    expect((await invoke()).status).toBe(403);
    ctx.setModels([]);
    expect((await invoke()).status).toBe(403);
    ctx.setCatalogError(true);
    expect((await invoke()).status).toBe(503);
    expect(ctx.calls).toHaveLength(1);
  });

  it('exige confirmação explícita para alterações sensíveis em perfil habilitado e preserva a auditoria', async () => {
    const ctx = setup();
    const env = await start(ctx.service, ctx.store);
    cleanups.push(env.close);
    const created = await reqJson(await fetch(`${env.base}/api/specialists/profiles`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify(profileBody({ name: 'Auditado', enabled: false, actor: 'Criador' })),
    }));
    expect(created.status).toBe(200);
    const id = created.body.profile.id;
    const enabled = await reqJson(await fetch(`${env.base}/api/specialists/profiles/${id}`, {
      method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ enabled: true, actor: 'Habilitador' }),
    }));
    expect(enabled.status).toBe(200);

    const patch = (body: Record<string, unknown>) => fetch(`${env.base}/api/specialists/profiles/${id}`, {
      method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(body),
    });
    // Nome/limites não são sensíveis: não exigem confirmação.
    const harmless = await reqJson(await patch({ name: 'Auditado 2', maxParallel: 2, timeoutMs: 60_000, actor: 'Editor' }));
    expect(harmless.status).toBe(200);
    expect(harmless.body.profile).toMatchObject({ name: 'Auditado 2', maxParallel: 2, timeoutMs: 60_000 });

    for (const change of [
      { modelID: 'paid-model', providerID: 'deepseek' },
      { costPolicy: 'paid-approval' },
      { allowedProjects: [PROJECT, 'C:\\Projetos\\B'] },
      { allowedPcs: ['local', 'w-win'] },
    ]) {
      const blocked = await reqJson(await patch({ ...change, actor: 'SemConfirmacao' }));
      expect(blocked.status).toBe(409);
      expect(blocked.body.details).toMatchObject({ requiresConfirmation: true });
      expect(Array.isArray(blocked.body.details.changes)).toBe(true);
    }
    expect(ctx.store.getProfile(id)).toMatchObject({ modelID: 'free-model', costPolicy: 'free-only', allowedProjects: [PROJECT], allowedPcs: ['local'] });

    // Confirmação sem modelo válido ainda é bloqueada pelo catálogo.
    const invalidConfirmed = await reqJson(await patch({ modelID: 'unknown-model', costPolicy: 'free-only', confirmSensitive: true, actor: 'Confirmador' }));
    expect(invalidConfirmed.status).toBe(403);
    expect(ctx.store.getProfile(id)?.modelID).toBe('free-model');

    // Alteração sensível válida com confirmação explícita é aplicada e auditada.
    const sensitive = await reqJson(await patch({
      modelID: 'paid-model', providerID: 'deepseek', costPolicy: 'paid-approval',
      allowedProjects: [PROJECT, 'C:\\Projetos\\B'], confirmSensitive: true, actor: 'Confirmador',
    }));
    expect(sensitive.status).toBe(200);
    expect(sensitive.body.profile).toMatchObject({ modelID: 'paid-model', costPolicy: 'paid-approval', allowedProjects: [PROJECT, 'C:\\Projetos\\B'] });

    const audit = await reqJson(await fetch(`${env.base}/api/specialists/profiles/audit?profileId=${encodeURIComponent(id)}`));
    expect(audit.status).toBe(200);
    const entries = audit.body.audit as Array<{ action: string; actor: string; confirmedSensitive: boolean; changes: Array<{ field: string }> }>;
    expect(entries.some((entry) => entry.action === 'create' && entry.actor === 'Criador')).toBe(true);
    expect(entries.some((entry) => entry.action === 'enable' && entry.actor === 'Habilitador')).toBe(true);
    expect(entries.some((entry) => entry.action === 'update' && entry.actor === 'Editor' && !entry.confirmedSensitive)).toBe(true);
    expect(entries.some((entry) => entry.action === 'update' && entry.actor === 'Confirmador' && entry.confirmedSensitive === true
      && entry.changes.some((change) => change.field === 'modelID') && entry.changes.some((change) => change.field === 'allowedProjects'))).toBe(true);
    expect(entries.some((entry) => entry.actor === 'SemConfirmacao')).toBe(false);
    expect(ctx.calls).toHaveLength(0);
  });
});
