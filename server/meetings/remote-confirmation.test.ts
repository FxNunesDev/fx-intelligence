import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MeetingRecord } from '../../shared/meetings';
import type { SpecialistProfile } from '../../shared/specialists';
import { DirectorStore } from '../directors/store';
import { MeetingStore } from './store';
import { MeetingService, type MeetingCatalogModel } from './service';
import {
  createMeetingRuntime,
  type MeetingRuntime,
  type MeetingRuntimePending,
  type MeetingTurnInput,
  type MeetingTurnResult,
  type MeetingWorkerManagerLike,
  type MeetingWorkerTaskLike,
} from './runtime';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fx-meetings-remote-'));
  dirs.push(dir);
  return dir;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function turnText(over: Record<string, unknown> = {}): string {
  return '```reuniao\n' + JSON.stringify({
    fala: 'Fala de teste', propostas: [], divergencias: [], evidencias: [], decisoes: [], tarefas: [], ...over,
  }) + '\n```';
}

function profile(): SpecialistProfile {
  const now = 1_700_000_000_000;
  return {
    id: 'esp-free', name: 'Ana Livre', role: 'investigacao', description: '', charter: '', enabled: true,
    allowedPcs: ['worker-1'], allowedProjects: ['C:/proj'], engine: 'opencode', modelID: 'free-model',
    providerID: 'opencode', effort: 'medium', mode: 'plan', costPolicy: 'free-only', maxRounds: 3,
    maxParallel: 2, timeoutMs: 120_000, ephemeral: true, createdAt: now, updatedAt: now,
  };
}

function makeService(runtime: MeetingRuntime) {
  const store = new MeetingStore(join(tempDir(), 'meetings.json'));
  const directors = new DirectorStore(join(tempDir(), 'directors.json'));
  directors.create({
    pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS', engine: 'codex', modelID: 'gpt-test', effort: 'medium',
    directory: 'C:/proj-local', mode: 'plan', ref: { kind: 'local-codex', threadId: 'th', directory: 'C:/proj-local' },
  });
  const catalog = { models: async (): Promise<MeetingCatalogModel[]> => [{ id: 'free-model', providerID: 'opencode', free: true, cost: { input: 0, output: 0 }, price: 'free' }] };
  const service = new MeetingService({
    enabled: true,
    store,
    directors,
    workers: { list: () => [{ id: 'worker-1', name: 'SRV', status: 'online' }] },
    specialists: { listProfiles: () => [profile()] },
    catalog,
    runtime,
  });
  return { store, service };
}

function createInput(over: Record<string, unknown> = {}) {
  return {
    title: 'Reunião remota',
    agenda: { objective: 'Confirmar término remoto', topics: ['T1'], requiredOutputs: ['propostas'] },
    limits: { speechTimeoutMs: 5_000, maxRounds: 1 },
    participants: [{ kind: 'specialist', refId: 'esp-free', pc: 'worker-1', project: 'C:/proj' }],
    ...over,
  };
}

async function waitFor(store: MeetingStore, id: string, predicate: (m: MeetingRecord) => boolean, timeoutMs = 2_500): Promise<MeetingRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const m = store.get(id);
    if (m && predicate(m)) return m;
    await sleep(5);
  }
  throw new Error(`timeout esperando condição para ${id}: ${JSON.stringify(store.get(id)?.status)}`);
}

async function waitUntil(predicate: () => boolean, timeoutMs = 1_500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  throw new Error('timeout esperando condição');
}

interface FakeWorker {
  manager: MeetingWorkerManagerLike;
  tasks: Map<string, MeetingWorkerTaskLike>;
  calls: Array<{ workerId: string; kind: string; payload: Record<string, unknown>; timeoutMs?: number }>;
  addCount(): number;
  setStart(fn: (task: MeetingWorkerTaskLike, payload: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>): void;
  setPrompt(fn: (task: MeetingWorkerTaskLike, payload: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>): void;
  setCancel(fn: (task: MeetingWorkerTaskLike | undefined, payload: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>): void;
}

function createFakeWorker(): FakeWorker {
  const tasks = new Map<string, MeetingWorkerTaskLike>();
  const calls: Array<{ workerId: string; kind: string; payload: Record<string, unknown>; timeoutMs?: number }> = [];
  let seq = 0;
  let startImpl: (task: MeetingWorkerTaskLike, payload: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown> =
    (task) => { task.state = 'working'; return { ok: true, sessionId: 'ses-1', model: 'free-model', provider: 'opencode' }; };
  let promptImpl: (task: MeetingWorkerTaskLike, payload: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown> =
    (task) => { task.state = 'working'; return { ok: true }; };
  let cancelImpl: (task: MeetingWorkerTaskLike | undefined, payload: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown> =
    () => ({ ok: true });
  const manager: MeetingWorkerManagerLike = {
    addTask(workerId, value) {
      seq += 1;
      const id = `task-${seq}`;
      tasks.set(id, { id, workerId, project: String(value.project ?? ''), state: 'starting', events: [] });
      return { id };
    },
    enqueue(workerId, kind, payload, timeoutMs) {
      calls.push({ workerId, kind, payload: { ...payload }, ...(timeoutMs !== undefined ? { timeoutMs } : {}) });
      const task = tasks.get(String(payload.taskId ?? ''));
      if (kind === 'start') return Promise.resolve(startImpl(task!, payload));
      if (kind === 'prompt') return Promise.resolve(promptImpl(task!, payload));
      if (kind === 'cancel') return Promise.resolve(cancelImpl(task, payload));
      return Promise.resolve({ ok: true });
    },
    updateTask(id, patch) {
      const task = tasks.get(id);
      if (task) Object.assign(task, patch);
    },
    task: (id) => tasks.get(id),
    event: () => true,
    archiveTask: (id) => { tasks.delete(id); return true; },
  };
  return {
    manager, tasks, calls,
    addCount: () => seq,
    setStart: (fn) => { startImpl = fn; },
    setPrompt: (fn) => { promptImpl = fn; },
    setCancel: (fn) => { cancelImpl = fn; },
  };
}

function scheduleAnswer(task: MeetingWorkerTaskLike, text: string, usage?: { cost?: number; tokensIn?: number; tokensOut?: number }) {
  setTimeout(() => {
    const current = task;
    current.events.push({ kind: 'answer', text: Buffer.from(text, 'utf8').toString('base64'), at: Date.now() });
    if (usage?.cost !== undefined) current.cost = usage.cost;
    if (usage?.tokensIn !== undefined) current.tokensIn = usage.tokensIn;
    if (usage?.tokensOut !== undefined) current.tokensOut = usage.tokensOut;
    current.state = 'idle';
  }, 3);
}

function fastRuntime(fake: FakeWorker, onPending?: (pending: MeetingRuntimePending) => void) {
  const runtime = createMeetingRuntime({
    workers: fake.manager,
    sleep: () => sleep(2),
    now: Date.now,
  });
  const wrapped: MeetingRuntime = {
    execute: (input: MeetingTurnInput) => runtime.execute({
      ...input,
      onPending: (pending) => { onPending?.(pending); input.onPending?.(pending); },
    }),
    cancel: (participant, reason) => runtime.cancel?.(participant, reason),
    close: (participant) => runtime.close?.(participant),
    usage: (participant) => runtime.usage?.(participant),
  };
  return wrapped;
}

describe('SL REUNIÃO 02.2 — confirmação de execução remota', () => {
  it('RC-01: runtime com start ok:false por timeout mantém pendência, cancela e só encerra no estado terminal', async () => {
    const fake = createFakeWorker();
    fake.setStart((task) => {
      task.state = 'working';
      return { ok: false, error: 'O Worker não respondeu a tempo.' };
    });
    fake.setCancel(() => ({ ok: true }));
    const pendings: MeetingRuntimePending[] = [];
    const runtime = createMeetingRuntime({ workers: fake.manager, sleep: () => sleep(2), now: Date.now });
    let settled = false;
    const execution = runtime.execute({
      meetingId: 'mt1',
      participant: {
        id: 'p1', kind: 'specialist', refId: 'esp-free', name: 'Ana', pc: 'worker-1', pcName: 'SRV',
        role: 'participant', project: 'C:/proj', engine: 'opencode', modelID: 'free-model', providerID: 'opencode',
        effort: 'medium', costPolicy: 'free-only', costKind: 'free', status: 'speaking', ephemeral: true,
      },
      prompt: 'fale', timeoutMs: 5_000, paidApproved: false,
      onPending: (p) => pendings.push(p),
    });
    execution.then(() => { settled = true; }, () => { settled = true; });
    await waitUntil(() => fake.calls.some((call) => call.kind === 'cancel'));
    await sleep(30);
    expect(settled).toBe(false);
    expect(fake.addCount()).toBe(1);
    expect(fake.calls.filter((call) => call.kind === 'start')).toHaveLength(1);
    expect(fake.calls.filter((call) => call.kind === 'cancel')[0].payload).toMatchObject({ taskId: 'task-1' });
    expect(pendings.some((p) => p.reason?.includes('inconclusiva'))).toBe(true);
    expect(fake.tasks.get('task-1')?.state).toBe('working');
    const task = fake.tasks.get('task-1')!;
    task.cost = 0.04; task.tokensIn = 9; task.tokensOut = 2;
    task.state = 'interrupted';
    await expect(execution).rejects.toThrow(/interrompida|tardio|remota/i);
    expect(await runtime.usage?.({
      id: 'p1', kind: 'specialist', refId: 'esp-free', name: 'Ana', pc: 'worker-1', pcName: 'SRV',
      role: 'participant', project: 'C:/proj', engine: 'opencode', modelID: 'free-model', providerID: 'opencode',
      effort: 'medium', costPolicy: 'free-only', costKind: 'free', status: 'speaking', ephemeral: true,
      targetKind: 'fx', workerId: 'worker-1', taskId: 'task-1',
    })).toMatchObject({ cost: 0.04, tokensIn: 9, tokensOut: 2 });
  });

  it('RC-01b: runtime com promessa de start que nunca resolve expira pelo prazo, cancela e aguarda terminal', async () => {
    const fake = createFakeWorker();
    fake.setStart((task) => {
      task.state = 'working';
      return new Promise<Record<string, unknown>>(() => undefined);
    });
    fake.setCancel((task) => {
      if (task) task.state = 'interrupted';
      return { ok: true };
    });
    const runtime = createMeetingRuntime({ workers: fake.manager, sleep: () => sleep(2), now: Date.now });
    const execution = runtime.execute({
      meetingId: 'mt1',
      participant: {
        id: 'p2', kind: 'specialist', refId: 'esp-free', name: 'Ana', pc: 'worker-1', pcName: 'SRV',
        role: 'participant', project: 'C:/proj', engine: 'opencode', modelID: 'free-model', providerID: 'opencode',
        effort: 'medium', costPolicy: 'free-only', costKind: 'free', status: 'speaking', ephemeral: true,
      },
      prompt: 'fale', timeoutMs: 25, paidApproved: false,
    });
    await expect(execution).rejects.toThrow(/interrompida/i);
    expect(fake.addCount()).toBe(1);
    expect(fake.calls.filter((call) => call.kind === 'start')).toHaveLength(1);
    expect(fake.calls.some((call) => call.kind === 'cancel')).toBe(true);
    expect(fake.tasks.get('task-1')?.state).toBe('interrupted');
  });

  it('RC-02: start executado sem resposta mantém reunião/alvo bloqueados até confirmação terminal e libera depois', async () => {
    const fake = createFakeWorker();
    let lost = true;
    fake.setStart((task) => {
      task.state = 'working';
      if (lost) return { ok: false, error: 'O Worker não respondeu a tempo.' };
      scheduleAnswer(task, turnText({ fala: 'depois', propostas: [{ titulo: 'P', texto: 'T' }] }));
      return { ok: true, sessionId: 'ses-1' };
    });
    fake.setCancel(() => ({ ok: true }));
    const runtime = fastRuntime(fake);
    const h = makeService(runtime);
    const m = await h.service.create(createInput());
    await h.service.start(m.id);
    const pending = await waitFor(h.store, m.id, (x) => x.participants[0].taskId === 'task-1' && x.participants[0].pendingReason !== undefined);
    expect(pending.executionPending).toBe(true);
    expect(pending.participants[0]).toMatchObject({ executionPending: true, taskId: 'task-1' });
    expect(pending.participants[0].terminationConfirmed).not.toBe(true);
    expect(pending.participants[0].pendingReason).toBeTruthy();
    await waitUntil(() => fake.calls.some((call) => call.kind === 'cancel'));
    expect(fake.addCount()).toBe(1);
    expect(fake.calls.filter((call) => call.kind === 'start')).toHaveLength(1);
    expect(fake.tasks.size).toBe(1);
    // Segunda reunião não pode reutilizar o alvo pendente.
    const second = await h.service.create(createInput());
    await expect(h.service.start(second.id)).rejects.toMatchObject({ status: 409 });
    // Worker confirma estado terminal (com custo/tokens disponíveis): só então libera.
    const task = fake.tasks.get('task-1')!;
    task.cost = 0.08; task.tokensIn = 15; task.tokensOut = 6; task.state = 'interrupted'; task.error = 'Cancelado no Worker.';
    const done = await waitFor(h.store, m.id, (x) => x.status === 'failed');
    expect(done.participants[0]).toMatchObject({
      executionPending: false, terminationConfirmed: true, lateResultIgnored: true,
      cost: 0.08, tokensIn: 15, tokensOut: 6, costReported: true,
    });
    expect(done.cost).toMatchObject({ totalCost: 0.08, tokensIn: 15, tokensOut: 6, source: 'reported' });
    // Alvo liberado: nova reunião no mesmo alvo inicia e conclui.
    lost = false;
    await h.service.start(second.id);
    const closed = await waitFor(h.store, second.id, (x) => x.status === 'closed');
    expect(closed.proposals).toHaveLength(1);
  });

  it('RC-03: prompt executado sem resposta não repete tarefa/prompt, ignora resposta tardia e registra custo', async () => {
    const fake = createFakeWorker();
    let startCalls = 0;
    let promptCalls = 0;
    fake.setStart((task) => {
      startCalls += 1;
      task.state = 'working';
      scheduleAnswer(task, turnText({ fala: 'rodada 1' }));
      return { ok: true, sessionId: 'ses-1' };
    });
    fake.setPrompt((task) => {
      promptCalls += 1;
      task.state = 'working';
      return { ok: false, error: 'O Worker não respondeu a tempo.' };
    });
    fake.setCancel(() => ({ ok: true }));
    const runtime = fastRuntime(fake);
    const h = makeService(runtime);
    const m = await h.service.create(createInput({
      agenda: { objective: 'Prompt remoto', topics: ['T'], requiredOutputs: ['decisoes'] },
      limits: { speechTimeoutMs: 5_000, maxRounds: 2 },
    }));
    await h.service.start(m.id);
    await waitUntil(() => promptCalls >= 1 && fake.calls.filter((call) => call.kind === 'cancel').length >= 1);
    await waitUntil(() => h.store.get(m.id)?.participants[0]?.pendingReason !== undefined);
    const pending = h.store.get(m.id)!;
    expect(pending.executionPending).toBe(true);
    expect(pending.participants[0]).toMatchObject({ taskId: 'task-1', sessionId: 'ses-1', executionPending: true });
    expect(startCalls).toBe(1);
    expect(promptCalls).toBe(1);
    expect(fake.addCount()).toBe(1);
    expect(fake.tasks.size).toBe(1);
    expect(fake.calls.filter((call) => call.kind === 'prompt')).toHaveLength(1);
    // Segunda reunião bloqueada enquanto alvo pendente.
    const second = await h.service.create(createInput());
    await expect(h.service.start(second.id)).rejects.toMatchObject({ status: 409 });
    // Worker conclui tardiamente: a resposta não pode virar fala/proposta da rodada 2.
    const task = fake.tasks.get('task-1')!;
    task.events.push({ kind: 'answer', text: Buffer.from(turnText({ fala: 'tardio', propostas: [{ titulo: 'X', texto: 'Y' }], decisoes: [{ titulo: 'Z', texto: 'W' }] }), 'utf8').toString('base64'), at: Date.now() });
    task.state = 'idle';
    task.cost = 0.11; task.tokensIn = 22; task.tokensOut = 7;
    const done = await waitFor(h.store, m.id, (x) => ['closed', 'failed'].includes(x.status));
    expect(done.proposals).toHaveLength(0);
    expect(done.decisions).toHaveLength(0);
    expect(done.messages.filter((msg) => msg.role === 'participant').map((msg) => msg.round)).toEqual([1]);
    expect(done.participants[0]).toMatchObject({
      executionPending: false, terminationConfirmed: true, lateResultIgnored: true,
      cost: 0.11, tokensIn: 22, tokensOut: 7, costReported: true,
    });
    expect(done.cost).toMatchObject({ totalCost: 0.11, tokensIn: 22, tokensOut: 7, source: 'reported' });
    expect(promptCalls).toBe(1);
    expect(startCalls).toBe(1);
    expect(fake.addCount()).toBe(1);
  });

  it('RC-04: cancelamento sem confirmação mantém encerramento pendente e alvo bloqueado', async () => {
    const fake = createFakeWorker();
    fake.setStart((task) => {
      task.state = 'working';
      return { ok: true, sessionId: 'ses-1' };
    });
    fake.setCancel(() => ({ ok: false, error: 'FX Worker está desconectado.' }));
    const runtime = fastRuntime(fake);
    const h = makeService(runtime);
    const m = await h.service.create(createInput());
    await h.service.start(m.id);
    await waitUntil(() => h.store.get(m.id)?.participants[0]?.sessionId === 'ses-1');
    const stopped = await h.service.stop(m.id);
    expect(stopped.status).toBe('closing');
    expect(stopped.executionPending).toBe(true);
    await waitUntil(() => h.store.get(m.id)?.participants[0]?.cancelFailed === true);
    const pending = h.store.get(m.id)!;
    expect(pending.participants[0]).toMatchObject({
      status: 'cancelling', executionPending: true, interruptSupported: false, cancelFailed: true,
    });
    expect(pending.participants[0].cancelError).toContain('desconectado');
    expect(pending.participants[0].pendingReason).toBeTruthy();
    expect(fake.calls.filter((call) => call.kind === 'cancel').length).toBeGreaterThanOrEqual(1);
    const second = await h.service.create(createInput());
    await expect(h.service.start(second.id)).rejects.toMatchObject({ status: 409 });
    await sleep(30);
    expect(h.store.get(m.id)?.status).toBe('closing');
    expect(h.store.get(m.id)?.executionPending).toBe(true);
    // Limpeza/confirmação terminal: libera somente depois.
    fake.tasks.get('task-1')!.state = 'failed';
    fake.tasks.get('task-1')!.error = 'Worker caiu.';
    const done = await waitFor(h.store, m.id, (x) => x.status === 'closed');
    expect(done.summary?.closingReason).toBe('user-stopped');
    expect(done.executionPending).toBe(false);
    expect(done.participants[0].terminationConfirmed).toBe(true);
  });

  it('RC-05: Worker offline no cancelamento e posterior reconexão libera alvo só após confirmação terminal', async () => {
    const fake = createFakeWorker();
    let online = false;
    fake.setStart((task) => {
      task.state = 'working';
      return { ok: true, sessionId: 'ses-1' };
    });
    fake.setCancel((task) => {
      if (!online) return { ok: false, error: 'FX Worker está desconectado.' };
      if (task) task.state = 'interrupted';
      return { ok: true };
    });
    const runtime = fastRuntime(fake);
    const h = makeService(runtime);
    const m = await h.service.create(createInput());
    await h.service.start(m.id);
    await waitUntil(() => h.store.get(m.id)?.participants[0]?.sessionId === 'ses-1');
    const stopped = await h.service.stop(m.id);
    expect(stopped.status).toBe('closing');
    await waitUntil(() => h.store.get(m.id)?.participants[0]?.cancelFailed === true);
    const cancelAttemptsOffline = fake.calls.filter((call) => call.kind === 'cancel').length;
    expect(cancelAttemptsOffline).toBeGreaterThanOrEqual(1);
    expect(h.store.get(m.id)?.executionPending).toBe(true);
    const second = await h.service.create(createInput());
    await expect(h.service.start(second.id)).rejects.toMatchObject({ status: 409 });
    // Worker volta: runtime retenta cancelamento sozinho; só libera com estado terminal confirmado.
    fake.tasks.get('task-1')!.cost = 0.06;
    fake.tasks.get('task-1')!.tokensIn = 13;
    fake.tasks.get('task-1')!.tokensOut = 4;
    online = true;
    await waitUntil(() => fake.calls.filter((call) => call.kind === 'cancel').length > cancelAttemptsOffline, 2_500);
    const done = await waitFor(h.store, m.id, (x) => x.status === 'closed');
    expect(done.summary?.closingReason).toBe('user-stopped');
    expect(done.executionPending).toBe(false);
    expect(done.participants[0]).toMatchObject({
      executionPending: false, terminationConfirmed: true, cost: 0.06, tokensIn: 13, tokensOut: 4,
    });
    // Alvo liberado: a segunda reunião inicia e conclui.
    fake.setStart((task) => {
      task.state = 'working';
      scheduleAnswer(task, turnText({ fala: 'ok', propostas: [{ titulo: 'P', texto: 'T' }] }));
      return { ok: true, sessionId: 'ses-2' };
    });
    await h.service.start(second.id);
    const closed2 = await waitFor(h.store, second.id, (x) => x.status === 'closed');
    expect(closed2.proposals).toHaveLength(1);
  });
});
