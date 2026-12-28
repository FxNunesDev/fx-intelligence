import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomationCollectorPayload, AutomationRawTask, AutomationSnapshot } from '../../shared/automations';
import { AccountsService } from '../accounts/service';
import { AutomationManager } from '../automations/manager';
import { setQuiet } from '../log';
import { NameStore } from '../model/names';
import { Office } from '../model/office';
import { tempDir } from '../test/fixtures';
import { createApiHandler } from './app';
import { createRequestGuard } from './guard';
import { Hub } from './sse';

setQuiet(true);

const rawTask = (over: Partial<AutomationRawTask> = {}): AutomationRawTask => ({
  taskName: 'Rotina Local',
  taskPath: '\\FX\\',
  description: 'Rotina',
  author: 'Usuario',
  state: 'Ready',
  enabled: true,
  lastRunAt: Date.UTC(2026, 11, 18, 10, 0, 0),
  nextRunAt: Date.UTC(2026, 11, 19, 10, 0, 0),
  lastResultCode: 0,
  missedRuns: 0,
  actions: [{ execute: 'C:\\Python\\python.exe', workingDirectory: 'C:\\Projetos\\App', scriptPath: 'C:\\Projetos\\App\\rotina.py' }],
  triggers: [{ kind: 'daily', enabled: true, startBoundary: '2026-12-19T08:00:00', daysInterval: 1 }],
  ...over,
});

describe('API /api/automations', () => {
  let base = '';
  let close: () => Promise<void> = async () => {};
  let cleanup = () => {};
  let office: Office;
  let hub: Hub;
  let accounts: AccountsService;
  let manager: AutomationManager;
  let collected: AutomationRawTask[] = [];
  let collector: ReturnType<typeof vi.fn>;
  let clock = 1_700_000_000_000;
  let workspaceDir = '';

  beforeEach(async () => {
    const tmp = tempDir();
    cleanup = tmp.cleanup;
    workspaceDir = tmp.dir;
    const late: { office?: Office } = {};
    accounts = new AccountsService({ dirs: [], home: tmp.dir, env: {}, onChange: () => late.office?.markDirty() });
    office = new Office({ names: new NameStore(null), version: '9.9.9', startedAt: clock, accounts: (s) => accounts.list(s), sources: () => [], accountName: () => undefined });
    late.office = office;
    hub = new Hub(office, { throttleMs: 10 });
    hub.start();
    collected = [rawTask()];
    collector = vi.fn(async (): Promise<AutomationCollectorPayload> => ({ ok: true, tasks: collected.map((t) => ({ ...t })), collectedAt: clock }));
    manager = new AutomationManager({ file: `${tmp.dir}/automations.json`, collectLocal: collector as never, now: () => clock, localComputerName: 'NOTEBOOK' });
    const api = createApiHandler({ office, hub, accounts, sources: () => [], version: '9.9.9', inDocker: false, automations: manager });
    const guard = createRequestGuard();
    const server = http.createServer((req, res) => {
      if (guard(req, res)) return;
      if (!api(req, res, new URL(req.url ?? '/', 'http://x'))) res.end();
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    close = () => new Promise((ok) => { hub.stop(); server.closeAllConnections(); server.close(() => ok()); });
  });

  afterEach(async () => {
    await close();
    cleanup();
  });

  it('AUT-H01: GET lê cache sem executar o coletor; POST refresh coleta uma vez', async () => {
    let res = await fetch(`${base}/api/automations`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    let body = (await res.json()) as AutomationSnapshot;
    expect(body.tasks).toHaveLength(0);
    expect(collector).not.toHaveBeenCalled();

    const refresh = await fetch(`${base}/api/automations/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'full', comando: 'qualquer-coisa-ignorada' }) });
    expect(refresh.status).toBe(200);
    const refreshed = (await refresh.json()) as AutomationSnapshot & { ok: boolean };
    expect(refreshed.ok).toBe(true);
    expect(refreshed.tasks).toHaveLength(1);
    expect(collector).toHaveBeenCalledTimes(1);
    expect(collector).toHaveBeenCalledWith({ statusOnly: false });

    for (let i = 0; i < 3; i += 1) {
      res = await fetch(`${base}/api/automations`);
      body = (await res.json()) as AutomationSnapshot;
      expect(body.tasks).toHaveLength(1);
    }
    expect(collector).toHaveBeenCalledTimes(1);
  });

  it('AUT-H02: summary, detalhe e histórico refletem os dados reais', async () => {
    await fetch(`${base}/api/automations/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const summaryRes = await fetch(`${base}/api/automations/summary`);
    expect(summaryRes.status).toBe(200);
    const summary = (await summaryRes.json()) as { summary: { total: number; scheduled: number }; attention: unknown[]; computers: unknown[] };
    expect(summary.summary).toMatchObject({ total: 1, scheduled: 1 });
    expect(summary.computers).toHaveLength(1);

    const list = (await (await fetch(`${base}/api/automations`)).json()) as AutomationSnapshot;
    const id = list.tasks[0].id;
    const detailRes = await fetch(`${base}/api/automations/${encodeURIComponent(id)}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { task: { taskName: string; businessStatus: string }; history: unknown[] };
    expect(detail.task).toMatchObject({ taskName: 'Rotina Local', businessStatus: 'unknown' });
    expect(detail.history).toEqual([]);

    clock += 60_000;
    collected = [rawTask({ lastRunAt: Date.UTC(2026, 11, 18, 11, 0, 0), lastResultCode: 1, state: 'Ready' })];
    await fetch(`${base}/api/automations/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const historyRes = await fetch(`${base}/api/automations/${encodeURIComponent(id)}/history`);
    expect(historyRes.status).toBe(200);
    const history = (await historyRes.json()) as { taskId: string; events: Array<{ kind: string }> };
    expect(history.taskId).toBe(id);
    expect(history.events.map((e) => e.kind).sort()).toEqual(['last-run', 'result-changed']);
    expect((await fetch(`${base}/api/automations/nao-existe`)).status).toBe(404);
    expect((await fetch(`${base}/api/automations/nao-existe/history`)).status).toBe(404);
  });

  it('AUT-H03: candidatas ficam ocultas por padrão e classificação manual funciona pela API', async () => {
    collected = [
      rawTask(),
      rawTask({ taskName: 'Executável Candidato', actions: [{ execute: 'C:\\Program Files\\Empresa\\app.exe', workingDirectory: 'C:\\Program Files\\Empresa', scriptPath: '' }] }),
    ];
    await fetch(`${base}/api/automations/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    let snap = (await (await fetch(`${base}/api/automations`)).json()) as AutomationSnapshot;
    expect(snap.tasks).toHaveLength(1);
    expect(snap.hiddenCandidates).toBe(1);
    snap = (await (await fetch(`${base}/api/automations?includeCandidates=1`)).json()) as AutomationSnapshot;
    expect(snap.tasks).toHaveLength(2);
    const candidate = snap.tasks.find((t) => t.taskName === 'Executável Candidato')!;

    let res = await fetch(`${base}/api/automations/${encodeURIComponent(candidate.id)}/classify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'visible' }) });
    expect(res.status).toBe(200);
    snap = (await (await fetch(`${base}/api/automations`)).json()) as AutomationSnapshot;
    expect(snap.tasks.map((t) => t.id)).toContain(candidate.id);

    res = await fetch(`${base}/api/automations/${encodeURIComponent(candidate.id)}/classify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'hidden' }) });
    expect(res.status).toBe(200);
    snap = (await (await fetch(`${base}/api/automations?includeCandidates=1`)).json()) as AutomationSnapshot;
    expect(snap.tasks.map((t) => t.id)).not.toContain(candidate.id);

    expect((await fetch(`${base}/api/automations/${encodeURIComponent(candidate.id)}/classify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'qualquer' }) })).status).toBe(400);
    expect((await fetch(`${base}/api/automations/nao-existe/classify`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision: 'visible' }) })).status).toBe(404);
  });

  it('AUT-H04: métodos inválidos e modo status', async () => {
    expect((await fetch(`${base}/api/automations`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status).toBe(405);
    expect((await fetch(`${base}/api/automations/refresh`, { method: 'GET' })).status).toBe(405);
    const refresh = await fetch(`${base}/api/automations/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'status' }) });
    expect(refresh.status).toBe(200);
    expect(collector).toHaveBeenCalledWith({ statusOnly: true });
  });

  it.runIf(process.platform === 'win32')('AUT-H06: critérios de evidência validam caminhos autorizados, salvam, verificam e removem', async () => {
    await writeFile(join(workspaceDir, 'saida.csv'), 'resultado valido', 'utf8');
    collected = [rawTask({
      actions: [{ execute: 'cmd.exe', workingDirectory: workspaceDir, scriptPath: join(workspaceDir, 'rotina.py') }],
    })];
    await fetch(`${base}/api/automations/refresh`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const list = (await (await fetch(`${base}/api/automations`)).json()) as AutomationSnapshot;
    const id = list.tasks[0].id;
    expect(list.tasks[0].businessStatus).toBe('unknown');

    // Caminho fora das raízes autorizadas é recusado pelo servidor.
    const outside = await fetch(`${base}/api/automations/${encodeURIComponent(id)}/criteria`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: join(dirname(workspaceDir), 'fora.txt') }),
    });
    expect(outside.status).toBe(400);
    const absolute = await fetch(`${base}/api/automations/${encodeURIComponent(id)}/criteria`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: 'C:\\Windows\\System32\\cmd.exe' }),
    });
    expect(absolute.status).toBe(400);

    const created = await fetch(`${base}/api/automations/${encodeURIComponent(id)}/criteria`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'Relatório diário', path: 'saida.csv', minSizeBytes: 5, maxAgeMinutes: 60 }),
    });
    expect(created.status).toBe(200);
    const createdBody = (await created.json()) as { criterion?: { id: string; path: string }; criteria?: unknown[]; task?: { businessStatus: string }; allowedRoots?: string[] };
    expect(createdBody.criterion).toMatchObject({ path: join(workspaceDir, 'saida.csv') });
    expect(createdBody.criteria).toHaveLength(1);
    expect(createdBody.task?.businessStatus).toBe('verified-ok');
    expect(createdBody.allowedRoots).toContain(workspaceDir);

    const criteria = await fetch(`${base}/api/automations/${encodeURIComponent(id)}/criteria`);
    expect(criteria.status).toBe(200);
    const criterionId = createdBody.criterion!.id;
    const disabled = await fetch(`${base}/api/automations/${encodeURIComponent(id)}/criteria/${encodeURIComponent(criterionId)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: false }),
    });
    expect(disabled.status).toBe(200);
    expect(((await disabled.json()) as { task?: { businessStatus: string } }).task?.businessStatus).toBe('unknown');

    const checked = await fetch(`${base}/api/automations/${encodeURIComponent(id)}/evidence/check`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    expect(checked.status).toBe(200);

    const removed = await fetch(`${base}/api/automations/${encodeURIComponent(id)}/criteria/${encodeURIComponent(criterionId)}`, {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    expect(removed.status).toBe(200);
    const removedBody = (await removed.json()) as { criteria?: unknown[]; task?: { businessStatus: string } };
    expect(removedBody.criteria).toEqual([]);
    expect(removedBody.task?.businessStatus).toBe('unknown');
    expect((await fetch(`${base}/api/automations/${encodeURIComponent(id)}/criteria`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: 'saida.csv', minSizeBytes: -1 }),
    })).status).toBe(400);
  });

  it('AUT-H05: acesso remoto é recusado, como nas rotas dos Workers', async () => {
    const api = createApiHandler({
      office, hub, accounts, sources: () => [], version: '9.9.9', inDocker: false, automations: manager,
      remote: { is: () => true, allows: () => true },
    });
    const guard = createRequestGuard();
    const server = http.createServer((req, res) => {
      if (guard(req, res)) return;
      if (!api(req, res, new URL(req.url ?? '/', 'http://x'))) res.end();
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const port = (server.address() as AddressInfo).port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/automations`);
      expect(res.status).toBe(403);
    } finally {
      await new Promise<void>((ok) => { server.closeAllConnections(); server.close(() => ok()); });
    }
  });
});
