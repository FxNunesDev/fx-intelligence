import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AutomationCollectorPayload, AutomationRawTask } from '../../shared/automations';
import type { WorkerManager } from '../workers/manager';
import { AutomationManager, type AutomationManagerOptions } from './manager';

const roots: string[] = [];
async function tempFile(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'fx-automations-'));
  roots.push(root);
  return join(root, 'automations.json');
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

interface FakeWorker { id: string; name: string; version: string; status: string; lastSeen: number }
function fakeWorkers(initial: FakeWorker[], handler: (id: string, kind: string, payload: Record<string, unknown>) => Promise<Record<string, unknown> | AutomationCollectorPayload>) {
  let workers = initial;
  const calls: Array<{ id: string; kind: string; payload: Record<string, unknown>; timeout?: number }> = [];
  const enqueue = vi.fn(async (id: string, kind: string, payload: Record<string, unknown>, timeout?: number) => {
    calls.push({ id, kind, payload, timeout });
    return handler(id, kind, payload);
  });
  const manager = {
    list: () => workers.map((worker) => ({ ...worker, nodeId: worker.id, address: '100.64.0.1', os: 'Windows', currentTasks: [] })),
    enqueue,
  } as unknown as WorkerManager;
  return {
    manager,
    calls,
    enqueue,
    setWorkers(next: FakeWorker[]) { workers = next; },
  };
}

const localTask = (over: Partial<AutomationRawTask> = {}): AutomationRawTask => ({
  taskName: 'Rotina Python',
  taskPath: '\\FX\\',
  description: 'Rotina local',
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
const workerTask = (over: Partial<AutomationRawTask> = {}): AutomationRawTask => ({
  ...localTask(),
  taskName: 'Rotina Python',
  taskPath: '\\FX\\',
  actions: [{ execute: 'cmd.exe', workingDirectory: 'C:\\Projetos\\SRV', scriptPath: 'C:\\Projetos\\SRV\\rotina.bat' }],
  ...over,
});

function payload(tasks: AutomationRawTask[], collectedAt?: number, over: Partial<AutomationCollectorPayload> = {}): AutomationCollectorPayload {
  return { ok: true, tasks, collectedAt, mode: 'full', complete: true, ...over };
}

function taskIn(dir: string, over: Partial<AutomationRawTask> = {}): AutomationRawTask {
  return localTask({
    actions: [{ execute: 'cmd.exe', workingDirectory: dir, scriptPath: join(dir, 'rotina.bat') }],
    ...over,
  });
}

describe('AutomationManager', () => {
  it('mantém execução observada no histórico sem publicá-la como resultado de negócio', async () => {
    const file = await tempFile();
    let lastRunAt = Date.UTC(2026, 11, 18, 10);
    const audit = vi.fn();
    const manager = new AutomationManager({ file, audit, collectLocal: async () => payload([localTask({ lastRunAt })]) });
    await manager.refresh('full');
    lastRunAt += 60_000;
    await manager.refresh('full');
    expect(manager.snapshot().tasks).toHaveLength(1);
    expect(audit.mock.calls.filter(([e]) => e.kind === 'reported')).toHaveLength(0);
    const saved = JSON.parse(await readFile(file, 'utf8')) as { history: Array<{ kind: string }> };
    expect(saved.history.some(e => e.kind === 'last-run')).toBe(true);
  });

  it('AUT-M01: coleta local e Workers, consolida e persiste o último inventário válido', async () => {
    const file = await tempFile();
    let clock = 1_700_000_000_000;
    const local = vi.fn(async () => payload([localTask()]));
    const workers = fakeWorkers([{ id: 'w1', name: 'SRV', version: '1.1.77', status: 'online', lastSeen: clock }], async () => payload([workerTask()]));
    const manager = new AutomationManager({ file, workers: workers.manager, collectLocal: local, now: () => clock, staleAfterMs: 60_000 });
    await manager.refresh('full');
    expect(local).toHaveBeenCalledTimes(1);
    expect(workers.calls).toMatchObject([{ id: 'w1', kind: 'automation-list', payload: {} }]);
    const snap = manager.snapshot();
    expect(snap.computers.map((c) => c.name).sort()).toEqual(['NOTEBOOK', 'SRV']);
    expect(snap.tasks).toHaveLength(2);
    const ids = snap.tasks.map((t) => t.id);
    expect(new Set(ids).size).toBe(2);
    expect(existsSync(file)).toBe(true);

    // Sem refresh: a leitura é somente cache e não executa o coletor.
    manager.snapshot();
    manager.snapshot();
    expect(local).toHaveBeenCalledTimes(1);

    const raw = JSON.parse(await readFile(file, 'utf8')) as { tasks: unknown[]; computers: unknown[] };
    expect(raw.tasks).toHaveLength(2);
    expect(raw.computers).toHaveLength(2);

    // Reinício: recupera dados persistidos sem inventar tarefas.
    const reloadedLocal = vi.fn(async () => ({ ok: false, error: 'não deveria rodar no snapshot' }));
    const reloaded = new AutomationManager({ file, workers: workers.manager, collectLocal: reloadedLocal, now: () => clock });
    const restored = reloaded.snapshot();
    expect(restored.tasks).toHaveLength(2);
    expect(restored.summary.total).toBe(2);
    expect(reloadedLocal).not.toHaveBeenCalled();
  });

  it('AUT-M02: falha de coleta preserva o inventário, registra uma vez e registra a recuperação', async () => {
    const file = await tempFile();
    let clock = 1_700_000_000_000;
    let mode: 'ok' | 'fail' = 'ok';
    const local = vi.fn(async () => mode === 'ok' ? payload([localTask()]) : { ok: false, error: 'Agendador indisponível' });
    const manager = new AutomationManager({ file, collectLocal: local, now: () => clock, staleAfterMs: 600_000 });
    await manager.refresh('full');
    const id = manager.snapshot().tasks[0].id;
    mode = 'fail';
    clock += 1_000;
    await manager.refresh('full');
    expect(manager.snapshot().tasks.map((t) => t.id)).toEqual([id]);
    expect(manager.snapshot().computers.find((c) => c.id === 'local')?.lastError).toBe('Agendador indisponível');
    expect(manager.history(id)).toHaveLength(0);
    const failedOnce = manager.snapshot().attention.filter((a) => a.kind === 'collection-failed');
    expect(failedOnce).toHaveLength(1);

    // Mesmo erro repetido não gera histórico duplicado.
    clock += 1_000;
    await manager.refresh('full');
    const raw = JSON.parse(await readFile(file, 'utf8')) as { history: Array<{ kind: string }> };
    expect(raw.history.filter((e) => e.kind === 'collection-failed')).toHaveLength(1);

    mode = 'ok';
    clock += 1_000;
    await manager.refresh('full');
    expect(manager.snapshot().computers.find((c) => c.id === 'local')?.lastError).toBeUndefined();
    expect(manager.snapshot().attention.some((a) => a.kind === 'collection-failed')).toBe(false);
    const after = JSON.parse(await readFile(file, 'utf8')) as { history: Array<{ kind: string }> };
    expect(after.history.filter((e) => e.kind === 'collection-recovered')).toHaveLength(1);
  });

  it('AUT-M03: Worker offline preserva o último inventário e a reconexão registra evento sem duplicar', async () => {
    const file = await tempFile();
    let clock = 1_700_000_000_000;
    let online = true;
    let resultCode = 0;
    let lastRun = Date.UTC(2026, 11, 18, 10, 0, 0);
    const workers = fakeWorkers([{ id: 'w1', name: 'SRV', version: '1.1.77', status: 'online', lastSeen: clock }], async () => payload([workerTask({ lastResultCode: resultCode, lastRunAt: lastRun })]));
    const manager = new AutomationManager({ file, workers: workers.manager, collectLocal: async () => payload([]), now: () => clock, staleAfterMs: 60_000 });
    await manager.refresh('full');
    const id = manager.snapshot().tasks[0].id;
    expect(manager.snapshot().tasks[0].online).toBe(true);

    online = false;
    workers.setWorkers([{ id: 'w1', name: 'SRV', version: '1.1.77', status: 'offline', lastSeen: clock }]);
    await manager.refresh('full');
    let snap = manager.snapshot();
    expect(snap.tasks).toHaveLength(1);
    expect(snap.tasks[0]).toMatchObject({ id, online: false, stale: true });
    expect(snap.computers.find((c) => c.id === 'w1')).toMatchObject({ online: false, stale: true });
    expect(snap.attention.some((a) => a.kind === 'computer-offline')).toBe(true);
    // Offline repetido não duplica o evento.
    clock += 1_000;
    await manager.refresh('full');
    let raw = JSON.parse(await readFile(file, 'utf8')) as { history: Array<{ kind: string; taskId?: string }> };
    expect(raw.history.filter((e) => e.kind === 'computer-offline')).toHaveLength(1);

    online = true;
    resultCode = 1;
    lastRun += 60_000;
    workers.setWorkers([{ id: 'w1', name: 'SRV', version: '1.1.77', status: 'online', lastSeen: clock }]);
    await manager.refresh('full');
    snap = manager.snapshot();
    expect(snap.tasks[0]).toMatchObject({ id, online: true, stale: false, technicalStatus: 'error' });
    raw = JSON.parse(await readFile(file, 'utf8')) as { history: Array<{ kind: string; taskId?: string }> };
    expect(raw.history.filter((e) => e.kind === 'computer-reconnected')).toHaveLength(1);
    expect(raw.history.filter((e) => e.kind === 'last-run' && e.taskId === id)).toHaveLength(1);
    expect(raw.history.filter((e) => e.kind === 'result-changed' && e.taskId === id)).toHaveLength(1);
    expect(online).toBe(true);
  });

  it('AUT-M04: timeout e Worker ocupado não apagam o inventário anterior', async () => {
    const file = await tempFile();
    let clock = 1_700_000_000_000;
    let next: Record<string, unknown> | AutomationCollectorPayload = payload([workerTask()]);
    const workers = fakeWorkers([{ id: 'w1', name: 'SRV', version: '1.1.77', status: 'online', lastSeen: clock }], async () => next);
    const manager = new AutomationManager({ file, workers: workers.manager, collectLocal: async () => payload([]), now: () => clock });
    await manager.refresh('full');
    const id = manager.snapshot().tasks[0].id;

    next = { ok: false, error: 'O Worker não respondeu a tempo.' };
    await manager.refresh('full');
    let snap = manager.snapshot();
    expect(snap.tasks.map((t) => t.id)).toEqual([id]);
    expect(snap.computers.find((c) => c.id === 'w1')?.lastError).toContain('não respondeu');
    expect(snap.attention.some((a) => a.kind === 'collection-failed')).toBe(true);

    next = { ok: false, busy: true, error: 'Ha uma sessao FX ativa' };
    await manager.refresh('full');
    snap = manager.snapshot();
    expect(snap.tasks.map((t) => t.id)).toEqual([id]);
    expect(snap.computers.find((c) => c.id === 'w1')?.note).toContain('ocupado');
    expect(snap.tasks[0].stale).toBe(true);
  });

  it('AUT-M05: cache, controle de concorrência e refresh de estado', async () => {
    const file = await tempFile();
    let clock = 1_700_000_000_000;
    let resolveLocal: ((value: AutomationCollectorPayload) => void) | undefined;
    let localCalls = 0;
    const local = vi.fn(async (_opts: { statusOnly: boolean }) => {
      localCalls += 1;
      if (localCalls === 1) return new Promise<AutomationCollectorPayload>((resolve) => { resolveLocal = resolve; });
      return payload([localTask()]);
    });
    const workers = fakeWorkers([{ id: 'w1', name: 'SRV', version: '1.1.77', status: 'online', lastSeen: clock }], async () => payload([]));
    const manager = new AutomationManager({ file, workers: workers.manager, collectLocal: local, now: () => clock });
    const first = manager.refresh('full');
    const second = manager.refresh('full');
    expect(local).toHaveBeenCalledTimes(1);
    resolveLocal?.(payload([localTask()]));
    await Promise.all([first, second]);
    expect(local).toHaveBeenCalledTimes(1);

    await manager.refresh('status');
    expect(local).toHaveBeenCalledTimes(2);
    expect(local.mock.calls[1]?.[0]).toEqual({ statusOnly: true });
    expect(workers.calls.at(-1)).toMatchObject({ kind: 'automation-list', payload: { mode: 'status' } });

    manager.snapshot();
    manager.snapshot();
    expect(local).toHaveBeenCalledTimes(2);
  });

  it('AUT-M06: Worker antigo continua compatível e não recebe comandos que não entende', async () => {
    const file = await tempFile();
    const clock = 1_700_000_000_000;
    const workers = fakeWorkers([{ id: 'old', name: 'PC-REMOTO', version: '1.1.76', status: 'online', lastSeen: clock }], async () => ({ ok: false, error: 'Ação desconhecida.' }));
    const manager = new AutomationManager({ file, workers: workers.manager, collectLocal: async () => payload([localTask()]), now: () => clock });
    await expect(manager.refresh('full')).resolves.toBeUndefined();
    expect(workers.calls).toHaveLength(0);
    const snap = manager.snapshot();
    expect(snap.tasks).toHaveLength(1);
    const old = snap.computers.find((c) => c.id === 'old');
    expect(old).toMatchObject({ online: true, collectorAvailable: false });
    expect(old?.note).toContain('1.1.77');
    expect(snap.computers.find((c) => c.id === 'local')?.online).toBe(true);
  });

  it('AUT-M07: histórico só registra mudanças observadas e respeita retenção', async () => {
    const file = await tempFile();
    let clock = 1_700_000_000_000;
    let task = localTask();
    const manager = new AutomationManager({ file, collectLocal: async () => payload([task]), now: () => clock, maxHistoryPerTask: 3 });
    await manager.refresh('full');
    const id = manager.snapshot().tasks[0].id;
    expect(manager.history(id)).toHaveLength(0);

    clock += 1_000;
    task = localTask({ lastRunAt: Date.UTC(2026, 11, 18, 11, 0, 0), lastResultCode: 1 });
    await manager.refresh('full');
    expect(manager.history(id).map((e) => e.kind).sort()).toEqual(['last-run', 'result-changed']);
    clock += 1_000;
    await manager.refresh('full');
    expect(manager.history(id)).toHaveLength(2);

    clock += 1_000;
    task = { ...task, enabled: false, state: 'Disabled' };
    await manager.refresh('full');
    expect(manager.history(id).map((e) => e.kind)).toContain('disabled');

    clock += 1_000;
    task = { ...task, enabled: true, state: 'Ready', lastRunAt: Date.UTC(2026, 11, 18, 12, 0, 0), lastResultCode: 0 };
    await manager.refresh('full');
    expect(manager.history(id).length).toBeLessThanOrEqual(3);
    const raw = JSON.parse(await readFile(file, 'utf8')) as { history: Array<{ taskId?: string }> };
    expect(raw.history.filter((e) => e.taskId === id).length).toBeLessThanOrEqual(3);

    // Nova tarefa descoberta depois da linha de base gera evento.
    clock += 1_000;
    task = localTask({ lastRunAt: Date.UTC(2026, 11, 18, 12, 0, 0), lastResultCode: 0 });
    await manager.refresh('full');
    const before = (JSON.parse(await readFile(file, 'utf8')) as { history: unknown[] }).history.length;
    task = localTask();
    await manager.refresh('full');
    // Garante que nada novo foi escrito quando nada mudou.
    expect((JSON.parse(await readFile(file, 'utf8')) as { history: unknown[] }).history.length).toBe(before);
  });

  it('AUT-M08: classificação manual de candidatas é persistida e inclui/oculta tarefas', async () => {
    const file = await tempFile();
    const clock = 1_700_000_000_000;
    const candidate = localTask({
      taskName: 'Executável empresarial',
      actions: [{ execute: 'C:\\Program Files\\Empresa\\app.exe', workingDirectory: 'C:\\Program Files\\Empresa', scriptPath: '' }],
    });
    const manager = new AutomationManager({ file, collectLocal: async () => payload([localTask(), candidate]), now: () => clock });
    await manager.refresh('full');
    let snap = manager.snapshot();
    expect(snap.tasks.map((t) => t.taskName)).toEqual(['Rotina Python']);
    expect(snap.hiddenCandidates).toBe(1);
    snap = manager.snapshot({ includeCandidates: true });
    const hidden = snap.tasks.find((t) => t.taskName === 'Executável empresarial')!;
    expect(hidden.relevance).toBe('candidate');

    expect(manager.classify(hidden.id, 'visible')).toBe(true);
    expect(manager.snapshot().tasks.map((t) => t.taskName)).toContain('Executável empresarial');
    const reloaded = new AutomationManager({ file, collectLocal: async () => payload([]), now: () => clock });
    expect(reloaded.snapshot().tasks.map((t) => t.taskName)).toContain('Executável empresarial');

    expect(manager.classify(hidden.id, 'hidden')).toBe(true);
    expect(manager.snapshot({ includeCandidates: true }).tasks.map((t) => t.taskName)).not.toContain('Executável empresarial');
    expect(manager.classify(hidden.id, 'auto')).toBe(true);
    expect(manager.snapshot().tasks.map((t) => t.taskName)).not.toContain('Executável empresarial');
    expect(manager.classify('nao-existe', 'visible')).toBe(false);
  });

  it('AUT-M09: dados vencidos viram stale e geram atenção sem apagar o inventário', async () => {
    const file = await tempFile();
    let clock = 1_700_000_000_000;
    const manager = new AutomationManager({ file, collectLocal: async () => payload([localTask()]), now: () => clock, staleAfterMs: 5_000 });
    await manager.refresh('full');
    expect(manager.snapshot().tasks[0].stale).toBe(false);
    clock += 10_000;
    const snap = manager.snapshot();
    expect(snap.tasks).toHaveLength(1);
    expect(snap.tasks[0]).toMatchObject({ online: true, stale: true });
    expect(snap.attention.some((a) => a.kind === 'stale-data')).toBe(true);
  });

  it('AUT-M10: opções de intervalo e contexto do manager são configuráveis', async () => {
    const file = await tempFile();
    const opts: AutomationManagerOptions = {
      file, collectLocal: async () => payload([localTask()]), localComputerName: 'NOTEBOOK-TESTE', now: () => 1_700_000_000_000,
    };
    const manager = new AutomationManager(opts);
    await manager.refresh('full');
    expect(manager.snapshot().tasks[0].computerName).toBe('NOTEBOOK-TESTE');
    expect(manager.refreshStatus().lastFullAt).toBe(1_700_000_000_000);
  });

  it('falha parcial marca a evidência preservada da tarefa como desatualizada', async () => {
    const file = await tempFile();
    const dir = dirname(file);
    const path = join(dir, 'saida.txt');
    await writeFile(path, 'evidência sintética');
    const task = taskIn(dir);
    let next = payload([task]);
    const manager = new AutomationManager({ file, collectLocal: async () => next });
    await manager.refresh('full');
    const id = manager.snapshot().tasks[0].id;
    const added = manager.addCriterion(id, { path });
    expect(added.ok).toBe(true);
    if (!added.ok) throw new Error(added.error);
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'verified-ok', evidence: { stale: false } });
    next = payload([], undefined, { complete: false, failedCount: 1, failedTasks: [{ taskName: task.taskName, taskPath: task.taskPath, error: 'Acesso negado' }] });
    await manager.refresh('full');
    expect(manager.snapshot().tasks[0]).toMatchObject({ online: true, stale: true, businessStatus: 'verified-ok', evidence: { stale: true } });
    expect(manager.taskDetail(id)?.task).toMatchObject({ stale: true, evidence: { stale: true } });
    expect(manager.updateCriterion(id, added.criterion.id, { enabled: false }).ok).toBe(true);
    expect(manager.taskDetail(id)).toMatchObject({ task: { businessStatus: 'unknown' } });
    expect(manager.taskDetail(id)?.evidence).toBeUndefined();
  });

  it('AUT-M11: falha parcial preserva a tarefa conhecida, marca como desatualizada e não cria remoção', async () => {
    const file = await tempFile();
    let clock = 1_700_000_000_000;
    const taskA = localTask({ taskName: 'Tarefa A' });
    const taskB = localTask({ taskName: 'Tarefa B', lastRunAt: Date.UTC(2026, 11, 10, 8, 0, 0) });
    let next: AutomationCollectorPayload = payload([taskA, taskB]);
    const manager = new AutomationManager({ file, collectLocal: async () => next, now: () => clock });
    await manager.refresh('full');
    let snap = manager.snapshot();
    const idA = snap.tasks.find((t) => t.taskName === 'Tarefa A')!.id;
    const idB = snap.tasks.find((t) => t.taskName === 'Tarefa B')!.id;
    const oldBRun = snap.tasks.find((t) => t.id === idB)!.lastRunAt;

    clock += 60_000;
    next = payload(
      [{ ...taskA, lastRunAt: Date.UTC(2026, 11, 19, 12, 0, 0), lastResultCode: 1 }],
      clock,
      { complete: false, failedCount: 1, failedTasks: [{ taskName: 'Tarefa B', taskPath: '\\FX\\', error: 'Acesso negado' }] },
    );
    await manager.refresh('full');
    snap = manager.snapshot();
    expect(snap.tasks).toHaveLength(2);
    const a = snap.tasks.find((t) => t.id === idA)!;
    const b = snap.tasks.find((t) => t.id === idB)!;
    expect(a).toMatchObject({ technicalStatus: 'error', stale: false });
    expect(b).toMatchObject({ lastRunAt: oldBRun, stale: true });
    expect(snap.computers.find((c) => c.id === 'local')?.lastError).toContain('Falha parcial');
    expect(snap.attention.some((item) => item.kind === 'collection-failed')).toBe(true);
    expect(snap.attention.some((item) => item.kind === 'stale-data' && item.taskId === idB)).toBe(true);
    let raw = JSON.parse(await readFile(file, 'utf8')) as { history: Array<{ kind: string }> };
    expect(raw.history.filter((e) => e.kind === 'task-removed')).toHaveLength(0);

    // Recuperação: a próxima coleta completa confirma os dados e limpa o erro sem remoção indevida.
    clock += 60_000;
    next = payload([{ ...taskA, lastRunAt: Date.UTC(2026, 11, 19, 12, 0, 0), lastResultCode: 1 }, taskB], clock);
    await manager.refresh('full');
    snap = manager.snapshot();
    expect(snap.tasks.find((t) => t.id === idB)).toMatchObject({ stale: false });
    expect(snap.tasks.find((t) => t.id === idA)).toMatchObject({ stale: false });
    expect(snap.computers.find((c) => c.id === 'local')?.lastError).toBeUndefined();
    raw = JSON.parse(await readFile(file, 'utf8')) as { history: Array<{ kind: string }> };
    expect(raw.history.filter((e) => e.kind === 'collection-recovered')).toHaveLength(1);
    expect(raw.history.filter((e) => e.kind === 'task-removed')).toHaveLength(0);
  });

  it('AUT-M12: acesso negado preserva tudo; inventário vazio só remove em coleta completa confiável', async () => {
    const file = await tempFile();
    let clock = 1_700_000_000_000;
    let next: AutomationCollectorPayload = payload([localTask({ taskName: 'A' }), localTask({ taskName: 'B' })]);
    const manager = new AutomationManager({ file, collectLocal: async () => next, now: () => clock });
    await manager.refresh('full');
    const ids = manager.snapshot().tasks.map((t) => t.id);

    next = { ok: false, error: 'Acesso negado ao Agendador', accessDenied: true };
    await manager.refresh('full');
    let snap = manager.snapshot();
    expect(snap.tasks.map((t) => t.id).sort()).toEqual([...ids].sort());
    expect(snap.tasks.every((t) => t.stale)).toBe(true);
    expect(snap.computers.find((c) => c.id === 'local')?.lastError).toContain('Acesso negado');
    clock += 1_000;
    await manager.refresh('full');
    let raw = JSON.parse(await readFile(file, 'utf8')) as { history: Array<{ kind: string }> };
    expect(raw.history.filter((e) => e.kind === 'collection-failed')).toHaveLength(1);
    expect(raw.history.filter((e) => e.kind === 'task-removed')).toHaveLength(0);
    expect(raw.history.filter((e) => e.kind === 'task-discovered')).toHaveLength(0);

    // Recuperação
    next = payload([localTask({ taskName: 'A' }), localTask({ taskName: 'B' })]);
    await manager.refresh('full');
    snap = manager.snapshot();
    expect(snap.tasks.every((t) => !t.stale)).toBe(true);
    expect(snap.computers.find((c) => c.id === 'local')?.lastError).toBeUndefined();

    // Inventário vazio incompleto: não remove nada.
    next = payload([], clock, { complete: false });
    await manager.refresh('full');
    snap = manager.snapshot();
    expect(snap.tasks).toHaveLength(2);
    expect(snap.tasks.every((t) => t.stale)).toBe(true);
    raw = JSON.parse(await readFile(file, 'utf8')) as { history: Array<{ kind: string }> };
    expect(raw.history.filter((e) => e.kind === 'task-removed')).toHaveLength(0);

    // Inventário vazio completo e confiável: confirma as duas remoções.
    next = payload([], clock);
    await manager.refresh('full');
    snap = manager.snapshot();
    expect(snap.tasks).toHaveLength(0);
    expect(snap.computers.find((c) => c.id === 'local')?.taskCount).toBe(0);
    raw = JSON.parse(await readFile(file, 'utf8')) as { history: Array<{ kind: string }> };
    expect(raw.history.filter((e) => e.kind === 'task-removed')).toHaveLength(2);
  });

  it('AUT-M13: truncamento e resposta sem confirmação de completude preservam tarefas ausentes', async () => {
    const file = await tempFile();
    let clock = 1_700_000_000_000;
    const taskA = localTask({ taskName: 'A' });
    const taskB = localTask({ taskName: 'B' });
    let next: AutomationCollectorPayload = payload([taskA, taskB]);
    const manager = new AutomationManager({ file, collectLocal: async () => next, now: () => clock });
    await manager.refresh('full');
    const idB = manager.snapshot().tasks.find((t) => t.taskName === 'B')!.id;

    for (const over of [
      { complete: false, truncated: true },
      { complete: false },
      { complete: undefined, truncated: false, mode: undefined },
    ] as Array<Partial<AutomationCollectorPayload>>) {
      clock += 1_000;
      next = payload([{ ...taskA, lastRunAt: Date.UTC(2026, 11, 19, 13, clock % 60_000) }], clock, over);
      await manager.refresh('full');
      const snap = manager.snapshot();
      expect(snap.tasks.map((t) => t.taskName).sort()).toEqual(['A', 'B']);
      expect(snap.tasks.find((t) => t.id === idB)?.stale).toBe(true);
    }
    const raw = JSON.parse(await readFile(file, 'utf8')) as { history: Array<{ kind: string }> };
    expect(raw.history.filter((e) => e.kind === 'task-removed')).toHaveLength(0);
  });

  it('AUT-M14: timeout do coletor local preserva o inventário e recupera depois', async () => {
    const file = await tempFile();
    let clock = 1_700_000_000_000;
    let hang = false;
    let fail = false;
    const local = vi.fn(async (_opts: { statusOnly: boolean }) => {
      if (hang) return new Promise<AutomationCollectorPayload>(() => undefined);
      if (fail) throw new Error('falha transitória');
      return payload([localTask()]);
    });
    const manager = new AutomationManager({ file, collectLocal: local, now: () => clock, localTimeoutMs: 60 });
    await manager.refresh('full');
    const id = manager.snapshot().tasks[0].id;
    hang = true;
    clock += 1_000;
    await manager.refresh('full');
    let snap = manager.snapshot();
    expect(snap.tasks.map((t) => t.id)).toEqual([id]);
    expect(snap.tasks[0]).toMatchObject({ stale: true });
    expect(snap.computers.find((c) => c.id === 'local')?.lastError).toContain('Tempo esgotado');

    hang = false;
    fail = true;
    clock += 1_000;
    await manager.refresh('full');
    snap = manager.snapshot();
    expect(snap.tasks.map((t) => t.id)).toEqual([id]);
    expect(snap.tasks[0].stale).toBe(true);

    fail = false;
    clock += 1_000;
    await manager.refresh('full');
    snap = manager.snapshot();
    expect(snap.tasks[0]).toMatchObject({ id, stale: false });
    expect(snap.computers.find((c) => c.id === 'local')?.lastError).toBeUndefined();
  });

  it('AUT-M15: StatusOnly atualiza estados sem apagar campos estáticos nem criar tarefa incompleta', async () => {
    const file = await tempFile();
    let clock = 1_700_000_000_000;
    let statusOnlyCall = false;
    const local = vi.fn(async (opts: { statusOnly: boolean }): Promise<AutomationCollectorPayload> => {
      statusOnlyCall = opts.statusOnly;
      if (!opts.statusOnly) return payload([localTask({ taskName: 'A', lastRunAt: Date.UTC(2026, 11, 18, 10, 0, 0), lastResultCode: 0 })]);
      return {
        ok: true,
        mode: 'status',
        complete: false,
        tasks: [
          { taskName: 'A', taskPath: '\\FX\\', state: 'Running', enabled: true, lastRunAt: Date.UTC(2026, 11, 19, 9, 0, 0), lastResultCode: 0x41301, missedRuns: 1 },
          { taskName: 'Nova sem inventário', taskPath: '\\FX\\', state: 'Ready', enabled: true, lastRunAt: null, lastResultCode: 0, missedRuns: 0 },
        ],
      };
    });
    const manager = new AutomationManager({ file, collectLocal: local, now: () => clock });
    await manager.refresh('full');
    const before = manager.snapshot().tasks[0];
    clock += 10_000;
    await manager.refresh('status');
    expect(statusOnlyCall).toBe(true);
    const snap = manager.snapshot();
    expect(snap.tasks).toHaveLength(1);
    const after = snap.tasks[0];
    expect(after.id).toBe(before.id);
    expect(after).toMatchObject({
      technicalStatus: 'running',
      lastResultCode: 0x41301,
      stale: false,
      scriptPath: before.scriptPath,
      executable: before.executable,
      projectName: before.projectName,
      description: before.description,
      missedRuns: 1,
    });
    expect(snap.computers.find((c) => c.id === 'local')?.lastError).toBeUndefined();
  });

  it('AUT-M16: respostas inconsistentes nunca removem tarefas conhecidas', async () => {
    const file = await tempFile();
    let clock = 1_700_000_000_000;
    const taskA = localTask({ taskName: 'A' });
    const taskB = localTask({ taskName: 'B' });
    let next: AutomationCollectorPayload = payload([taskA, taskB]);
    const manager = new AutomationManager({ file, collectLocal: async () => next, now: () => clock });
    await manager.refresh('full');
    const ids = manager.snapshot().tasks.map((task) => task.id).sort();

    const cases: Array<{ name: string; payload: AutomationCollectorPayload }> = [
      { name: 'mode status com complete=true', payload: { ok: true, mode: 'status', complete: true, tasks: [] } },
      { name: 'mode ausente', payload: { ok: true, complete: true, tasks: [] } as AutomationCollectorPayload },
      { name: 'mode desconhecido', payload: { ok: true, mode: 'other' as never, complete: true, tasks: [] } },
      { name: 'tasks ausente', payload: { ok: true, mode: 'full', complete: true } as AutomationCollectorPayload },
      { name: 'tasks não é array', payload: { ok: true, mode: 'full', complete: true, tasks: { a: 1 } as never } },
      { name: 'tarefa sem forma', payload: { ok: true, mode: 'full', complete: true, tasks: [{ foo: 'bar' }] as never } },
      { name: 'tarefa sem taskPath', payload: { ok: true, mode: 'full', complete: true, tasks: [{ taskName: 'A' }] as never } },
      { name: 'truncated=true', payload: { ok: true, mode: 'full', complete: true, truncated: true, tasks: [] } },
      { name: 'complete=false', payload: { ok: true, mode: 'full', complete: false, tasks: [] } },
      { name: 'complete ausente', payload: { ok: true, mode: 'full', tasks: [] } as AutomationCollectorPayload },
      { name: 'failedTasks presente', payload: { ok: true, mode: 'full', complete: true, tasks: [], failedTasks: [{ taskName: 'B', taskPath: '\\FX\\', error: 'erro' }] } },
      { name: 'failedCount presente', payload: { ok: true, mode: 'full', complete: true, tasks: [], failedCount: 1 } },
      { name: 'failedTasks inválido', payload: { ok: true, mode: 'full', complete: true, tasks: [], failedTasks: 'erro' as never } },
      { name: 'failedCount inválido', payload: { ok: true, mode: 'full', complete: true, tasks: [], failedCount: -1 as never } },
      { name: 'accessDenied=true', payload: { ok: true, mode: 'full', complete: true, accessDenied: true, tasks: [] } },
    ];

    for (const testCase of cases) {
      clock += 1_000;
      next = testCase.payload;
      await manager.refresh('full');
      const snap = manager.snapshot();
      expect(snap.tasks.map((task) => task.id).sort(), testCase.name).toEqual(ids);
      expect(snap.tasks.every((task) => task.stale), testCase.name).toBe(true);
    }
    let raw = JSON.parse(await readFile(file, 'utf8')) as { history: Array<{ kind: string }> };
    expect(raw.history.filter((event) => event.kind === 'task-removed')).toHaveLength(0);

    // Recuperação com coleta completa válida: tarefas continuam e voltam a ficar atualizadas.
    clock += 1_000;
    next = payload([taskA, taskB]);
    await manager.refresh('full');
    const recovered = manager.snapshot();
    expect(recovered.tasks.map((task) => task.id).sort()).toEqual(ids);
    expect(recovered.tasks.every((task) => !task.stale)).toBe(true);
    raw = JSON.parse(await readFile(file, 'utf8')) as { history: Array<{ kind: string }> };
    expect(raw.history.filter((event) => event.kind === 'task-removed')).toHaveLength(0);
  });

  it('AUT-M17: evidência local comprova, falha, vence e registra histórico sem duplicar', async () => {
    const file = await tempFile();
    const dir = dirname(file);
    let clock = Date.now();
    const task = taskIn(dir, { lastResultCode: 0, lastRunAt: new Date(clock - 60_000).getTime() });
    const manager = new AutomationManager({ file, collectLocal: async () => payload([task]), now: () => clock });
    await manager.refresh('full');
    let snap = manager.snapshot();
    const id = snap.tasks[0].id;
    // Código técnico zero sem critério não é sucesso de negócio.
    expect(snap.tasks[0]).toMatchObject({ technicalStatus: 'ok', businessStatus: 'unknown', criteriaCount: 0 });

    const output = join(dir, 'saida.csv');
    const added = manager.addCriterion(id, { label: 'Relatório diário', path: output });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    const criterionId = added.criterion.id;
    await manager.verifyTask(id);
    snap = manager.snapshot();
    expect(snap.tasks[0]).toMatchObject({ businessStatus: 'verified-failed', businessReason: 'missing' });
    expect(snap.attention.find((item) => item.kind === 'business-failed')).toMatchObject({
      taskId: id, computerName: 'NOTEBOOK', evidencePath: output, evidenceReason: 'missing', verifiedAt: clock,
    });

    await writeFile(output, 'x'.repeat(20), 'utf8');
    clock += 1_000;
    await manager.verifyTask(id);
    snap = manager.snapshot();
    expect(snap.tasks[0]).toMatchObject({ businessStatus: 'verified-ok', businessReason: 'ok', criteriaCount: 1 });
    expect(snap.summary).toMatchObject({ businessVerified: 1, businessFailed: 0, businessUnknown: 0, businessExpired: 0 });
    const verifiedHistory = manager.history(id).filter((event) => event.kind === 'business-verified').length;
    expect(verifiedHistory).toBe(1);
    await manager.verifyTask(id);
    expect(manager.history(id).filter((event) => event.kind === 'business-verified').length).toBe(1);

    expect(manager.updateCriterion(id, criterionId, { minSizeBytes: 100 })).toMatchObject({ ok: true });
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'verified-failed', businessReason: 'too-small' });

    expect(manager.updateCriterion(id, criterionId, { minSizeBytes: null, maxAgeMinutes: 5 })).toMatchObject({ ok: true });
    clock += 6 * 60_000;
    await manager.verifyTask(id);
    snap = manager.snapshot();
    expect(snap.tasks[0]).toMatchObject({ businessStatus: 'evidence-expired', businessReason: 'too-old' });
    expect(snap.attention.find((item) => item.kind === 'business-expired')).toMatchObject({
      taskId: id, evidencePath: output, evidenceReason: 'too-old', verifiedAt: clock,
    });
    expect(manager.history(id).some((event) => event.kind === 'business-expired')).toBe(true);
    expect(manager.history(id).some((event) => event.kind === 'business-failed')).toBe(true);
  });

  it('AUT-M19: expande arquivo datado local sem ler conteúdo e exige validade', async () => {
    const file = await tempFile();
    const dir = dirname(file);
    const clock = Date.now();
    const date = new Date(clock);
    const today = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const manager = new AutomationManager({ file, collectLocal: async () => payload([taskIn(dir)]), now: () => clock + 5_000 });
    await manager.refresh('full');
    const id = manager.snapshot().tasks[0].id;
    expect(manager.addCriterion(id, { path: join(dir, 'relatorio_{YYYY-MM-DD}.pdf') }).ok).toBe(false);
    expect(manager.addCriterion(id, { path: join(dir, 'relatorio_{YYYY-MM-DD}.pdf'), maxAgeMinutes: 60 }).ok).toBe(true);
    await writeFile(join(dir, `relatorio_${today}.pdf`), 'sintetico', 'utf8');
    await manager.verifyTask(id);
    expect(manager.snapshot().tasks[0]).toMatchObject({ businessStatus: 'verified-ok' });
    expect(manager.taskDetail(id)?.evidence?.checks[0].path).toBe(join(dir, `relatorio_${today}.pdf`));
  });

  it.runIf(process.platform === 'win32')('AUT-M18: acesso negado mantém não verificado e caminhos fora das raízes são recusados', async () => {
    const file = await tempFile();
    const dir = dirname(file);
    let clock = Date.now();
    const task = taskIn(dir);
    const manager = new AutomationManager({
      file,
      collectLocal: async () => payload([task]),
      now: () => clock,
      statLocalEvidence: async (requests) => requests.map((request) => ({
        criterionId: request.criterionId, path: request.path, state: 'denied' as const, error: 'EACCES: acesso negado',
      })),
    });
    await manager.refresh('full');
    const id = manager.snapshot().tasks[0].id;
    const outside = join(dirname(dir), 'outro-projeto', 'saida.txt');
    const rejected = manager.addCriterion(id, { path: outside });
    expect(rejected.ok).toBe(false);
    const systemRejected = manager.addCriterion(id, { path: 'C:\\Windows\\System32\\cmd.exe' });
    expect(systemRejected.ok).toBe(false);

    const added = manager.addCriterion(id, { path: join(dir, 'saida.csv') });
    expect(added.ok).toBe(true);
    if (!added.ok) return;
    await manager.verifyTask(id);
    const snap = manager.snapshot();
    expect(snap.tasks[0]).toMatchObject({ businessStatus: 'unknown', businessReason: 'access-denied' });
    expect(snap.summary.businessVerified).toBe(0);
    expect(snap.attention.find((item) => item.kind === 'business-unverified')).toMatchObject({
      taskId: id, evidencePath: join(dir, 'saida.csv'), evidenceReason: 'access-denied', verifiedAt: clock,
    });
    expect(manager.history(id).some((event) => event.kind === 'business-verified')).toBe(false);
  });

  it.runIf(process.platform === 'win32')('AUT-M19: computador offline preserva a última evidência de negócio sem inventar resultado', async () => {
    const file = await tempFile();
    let clock = Date.now();
    const remoteTask = workerTask({
      taskName: 'Rotina Remota',
      actions: [{ execute: 'cmd.exe', workingDirectory: 'C:\\Projetos\\SRV', scriptPath: 'C:\\Projetos\\SRV\\rotina.bat' }],
    });
    let evidenceChecks = 0;
    const workers = fakeWorkers(
      [{ id: 'w1', name: 'SRV', version: '1.1.80', status: 'online', lastSeen: clock }],
      async (_id, kind, workerPayload) => {
        if (kind === 'automation-list') return payload([remoteTask]);
        if (kind === 'evidence-check') {
          evidenceChecks += 1;
          const tasks = Array.isArray(workerPayload.tasks) ? workerPayload.tasks as Array<{ taskName: string; taskPath: string; criteria: Array<{ criterionId: string; path: string }> }> : [];
          return {
            ok: true,
            results: tasks.map((task) => ({
              taskName: task.taskName,
              taskPath: task.taskPath,
              criteria: task.criteria.map((criterion) => ({
                criterionId: criterion.criterionId, state: 'ok', reason: 'ok', exists: true, sizeBytes: 128, modifiedAt: clock - 1_000,
              })),
            })),
          };
        }
        return { ok: true };
      },
    );
    const manager = new AutomationManager({ file, workers: workers.manager, collectLocal: async () => payload([]), now: () => clock });
    await manager.refresh('full');
    const id = manager.snapshot().tasks[0].id;
    expect(manager.addCriterion(id, { label: 'Saída SRV', path: 'C:\\Projetos\\SRV\\saida.csv' })).toMatchObject({ ok: true });
    await manager.verifyTask(id);
    let snap = manager.snapshot();
    expect(snap.tasks[0]).toMatchObject({ businessStatus: 'verified-ok', evidence: { offline: false, stale: false } });
    expect(evidenceChecks).toBe(1);

    workers.setWorkers([{ id: 'w1', name: 'SRV', version: '1.1.80', status: 'offline', lastSeen: clock }]);
    clock += 5_000;
    await manager.refresh('full');
    snap = manager.snapshot();
    expect(snap.tasks[0]).toMatchObject({
      online: false,
      stale: true,
      businessStatus: 'verified-ok',
      evidence: { offline: true, stale: true, businessStatus: 'verified-ok' },
    });
    expect(evidenceChecks).toBe(1);
    const reloaded = new AutomationManager({ file, workers: workers.manager, collectLocal: async () => ({ ok: false, error: 'x' }), now: () => clock });
    expect(reloaded.snapshot().tasks[0]).toMatchObject({ businessStatus: 'verified-ok', evidence: { offline: true } });
  });
});
