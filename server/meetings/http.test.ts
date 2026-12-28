import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../accounts/service';
import { DirectorStore } from '../directors/store';
import { NameStore } from '../model/names';
import { Office } from '../model/office';
import { setQuiet } from '../log';
import { createApiHandler } from '../http/app';
import { createRequestGuard } from '../http/guard';
import { Hub } from '../http/sse';
import { createMeetingRoutes } from './http';
import { MeetingService, type MeetingCatalogModel } from './service';
import { MeetingStore } from './store';
import type { MeetingRuntime, MeetingTurnResult } from './runtime';
import type { SpecialistProfile } from '../../shared/specialists';

setQuiet(true);

function profile(id: string): SpecialistProfile {
  const now = 1_700_000_000_000;
  return {
    id, name: 'Ana Livre', role: 'investigacao', description: '', charter: '', enabled: true,
    allowedPcs: ['worker-1'], allowedProjects: ['C:/proj'], engine: 'opencode', modelID: 'free-model', providerID: 'opencode',
    effort: 'medium', mode: 'plan', costPolicy: 'free-only', maxRounds: 3, maxParallel: 2, timeoutMs: 120_000,
    ephemeral: true, createdAt: now, updatedAt: now,
  };
}

function makeRuntime(): { runtime: MeetingRuntime; state: { calls: number } } {
  const state = { calls: 0 };
  const runtime: MeetingRuntime = {
    async execute(): Promise<MeetingTurnResult> {
      state.calls += 1;
      return {
        answer: '```reuniao\n' + JSON.stringify({
          fala: 'proposta via HTTP',
          propostas: [{ titulo: 'Plano HTTP', texto: 'Fazer via API' }],
          decisoes: [{ titulo: 'Aprovar HTTP', texto: 'Aprovado na ata' }],
          tarefas: [{ titulo: 'Tarefa HTTP', descricao: 'Ler projeto', diretorId: 'local', modo: 'plan', prioridade: 'low', decisaoTitulo: 'Aprovar HTTP' }],
        }) + '\n```',
        targetKind: 'fx', targetKey: 'fx:worker-1:task-http', workerId: 'worker-1', taskId: 'task-http', costReported: false,
      };
    },
    async cancel() {},
    async close() {},
  };
  return { runtime, state };
}

describe('API /api/meetings', () => {
  let base = '';
  let close: () => Promise<void> = async () => {};
  let cleanup = () => {};
  let store: MeetingStore;
  let directors: DirectorStore;
  let runtimeHandle: { runtime: MeetingRuntime; state: { calls: number } };
  let apiFactory: (enabled: boolean) => ReturnType<typeof createApiHandler>;

  beforeEach(async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'fx-meetings-http-'));
    cleanup = () => rmSync(tmp, { recursive: true, force: true });
    const late: { office?: Office } = {};
    const accounts = new AccountsService({ dirs: [], home: tmp, env: {}, onChange: () => late.office?.markDirty() });
    const office = new Office({ names: new NameStore(null), version: '9.9.9', startedAt: 1, accounts: (s) => accounts.list(s), sources: () => [], accountName: () => undefined });
    late.office = office;
    const hub = new Hub(office, { throttleMs: 10 });
    hub.start();
    store = new MeetingStore(join(tmp, 'meetings.json'));
    directors = new DirectorStore(join(tmp, 'directors.json'));
    directors.create({
      pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS', engine: 'codex', modelID: 'gpt-test', effort: 'medium',
      directory: 'C:/proj-local', mode: 'plan', ref: { kind: 'local-codex', threadId: 'th', directory: 'C:/proj-local' },
    });
    runtimeHandle = makeRuntime();
    const catalog = { models: async (): Promise<MeetingCatalogModel[]> => [{ id: 'free-model', providerID: 'opencode', free: true, cost: { input: 0, output: 0 }, price: 'free' }] };
    apiFactory = (enabled: boolean) => {
      const service = new MeetingService({
        enabled,
        store,
        directors,
        workers: { list: () => [{ id: 'worker-1', name: 'SRV', status: 'online' }] },
        specialists: { listProfiles: () => [profile('esp-free')] },
        catalog,
        runtime: runtimeHandle.runtime,
      });
      return createApiHandler({
        office, hub, accounts, sources: () => [], version: '9.9.9', inDocker: false,
        meetings: createMeetingRoutes(service),
        remote: { is: (req) => req.headers['x-test-remote'] === '1', allows: () => false },
      });
    };
    const runServer = async (enabled: boolean) => {
      const api = apiFactory(enabled);
      const guard = createRequestGuard();
      const server = http.createServer((req, res) => {
        if (guard(req, res)) return;
        if (!api(req, res, new URL(req.url ?? '/', 'http://x'))) res.end();
      });
      await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      close = () => new Promise((ok) => { hub.stop(); server.closeAllConnections(); server.close(() => ok()); });
    };
    await runServer(true);
  });

  afterEach(async () => {
    await close();
    cleanup();
  });

  const post = (path: string, body?: unknown, headers: Record<string, string> = {}) => fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body ?? {}),
  });

  it('MR-HT01: fluxo HTTP local cria, lista, aprova, inicia, detalha, aprova decisão/ação, encaminha e arquiva', async () => {
    let res = await fetch(`${base}/api/meetings/status`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ enabled: true, active: 0, meetings: 0 });

    res = await fetch(`${base}/api/meetings/options`);
    expect(res.status).toBe(200);
    const options = await res.json() as { enabled: boolean; directors: unknown[]; specialists: unknown[]; knowledge: { enabled: boolean } };
    expect(options.enabled).toBe(true);
    expect(options.directors).toHaveLength(1);
    expect(options.specialists).toHaveLength(1);
    expect(runtimeHandle.state.calls).toBe(0);

    res = await post('/api/meetings', {
      title: 'Reunião HTTP',
      agenda: { objective: 'Testar API', topics: ['T1'], requiredOutputs: ['propostas'] },
      costPolicy: 'codex-plan',
      participants: [{ kind: 'director', refId: 'local', pc: 'local', project: 'C:/proj-local' }],
    });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { ok: boolean; meeting: { id: string; status: string; approvals: Array<{ id: string; kind: string }> } };
    expect(created.meeting.status).toBe('draft');
    expect(runtimeHandle.state.calls).toBe(0);
    const id = created.meeting.id;
    const codexApproval = created.meeting.approvals.find((a) => a.kind === 'codex-plan')!;

    res = await fetch(`${base}/api/meetings`);
    const list = await res.json() as { enabled: boolean; meetings: Array<{ id: string; pendingApprovals: number }> };
    expect(list.enabled).toBe(true);
    expect(list.meetings[0]).toMatchObject({ id, pendingApprovals: 1 });

    // Início sem aprovação -> 409 e awaiting-approval.
    res = await post(`/api/meetings/${id}/start`);
    expect(res.status).toBe(409);
    expect((await fetch(`${base}/api/meetings/${id}`).then((r) => r.json()) as { meeting: { status: string } }).meeting.status).toBe('awaiting-approval');

    // Aprovação explícita.
    res = await post(`/api/meetings/${id}/approvals/${codexApproval.id}`, { decision: 'approve', decidedBy: 'teste' });
    expect(res.status).toBe(200);
    expect((await res.json() as { meeting: { status: string } }).meeting.status).toBe('ready');

    res = await post(`/api/meetings/${id}/start`);
    expect(res.status).toBe(200);
    // Aguarda encerrar (runtime fake é imediato).
    let done: { status: string; decisions: Array<{ id: string }>; actions: Array<{ id: string }>; approvals: Array<{ id: string; kind: string }> } | undefined;
    for (let i = 0; i < 100; i += 1) {
      const detail = await fetch(`${base}/api/meetings/${id}`).then((r) => r.json()) as { meeting: typeof done };
      if (detail.meeting && ['closed', 'failed', 'cancelled'].includes(detail.meeting.status)) { done = detail.meeting; break; }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(done?.status).toBe('closed');
    expect(runtimeHandle.state.calls).toBe(1);
    expect(done?.decisions).toHaveLength(1);
    expect(done?.actions).toHaveLength(1);

    // Mensagem humana depois de encerrada é recusada com 409.
    res = await post(`/api/meetings/${id}/messages`, { text: 'oi' });
    expect(res.status).toBe(409);

    res = await post(`/api/meetings/${id}/decisions/${done!.decisions[0].id}`, { decision: 'approve' });
    expect(res.status).toBe(200);
    res = await post(`/api/meetings/${id}/actions/${done!.actions[0].id}/hand-off`);
    expect(res.status).toBe(200);
    const handed = await res.json() as { meeting: { actions: Array<{ status: string }> } };
    expect(handed.meeting.actions[0].status).toBe('handed-off');
    expect(directors.get('local')?.thread.at(-1)?.delegationId).toBe(`meeting:${id}:${done!.actions[0].id}`);

    res = await post(`/api/meetings/${id}/archive`);
    expect(res.status).toBe(200);
    res = await fetch(`${base}/api/meetings`);
    expect((await res.json() as { meetings: unknown[] }).meetings).toHaveLength(0);
    res = await fetch(`${base}/api/meetings?archived=1`);
    expect((await res.json() as { meetings: unknown[] }).meetings).toHaveLength(1);
  });

  it('MR-HT02: validação de corpo/rotas, método e bloqueio remoto', async () => {
    expect((await post('/api/meetings', { title: '' })).status).toBe(400);
    expect((await fetch(`${base}/api/meetings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(405);
    expect((await fetch(`${base}/api/meetings/nao-existe`)).status).toBe(404);
    expect((await post('/api/meetings/nao-existe/start')).status).toBe(404);
    // Remoto (mesmo com host loopback) nunca acessa a Sala de Reunião.
    const remote = await fetch(`${base}/api/meetings`, { headers: { 'x-test-remote': '1' } });
    expect(remote.status).toBe(403);
    const remotePost = await post('/api/meetings', { title: 'x', agenda: { objective: 'x', topics: ['x'] } }, { 'x-test-remote': '1' });
    expect(remotePost.status).toBe(403);
  });

  it('MR-HT03: flag desligada responde vazio/503 sem expor dados nem iniciar nada', async () => {
    await close();
    const api = apiFactory(false);
    const guard = createRequestGuard();
    const server = http.createServer((req, res) => {
      if (guard(req, res)) return;
      if (!api(req, res, new URL(req.url ?? '/', 'http://x'))) res.end();
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => new Promise((ok) => { server.closeAllConnections(); server.close(() => ok()); });

    expect((await fetch(`${base}/api/meetings/status`).then((r) => r.json()))).toEqual({ enabled: false, active: 0, meetings: 0 });
    expect(await fetch(`${base}/api/meetings`).then((r) => r.json())).toEqual({ enabled: false, meetings: [] });
    const options = await fetch(`${base}/api/meetings/options`).then((r) => r.json()) as { enabled: boolean; directors: unknown[] };
    expect(options).toMatchObject({ enabled: false, directors: [], specialists: [], workers: [] });
    const create = await post('/api/meetings', { title: 'x', agenda: { objective: 'x', topics: ['x'] } });
    expect(create.status).toBe(503);
    expect(runtimeHandle.state.calls).toBe(0);
  });
});
