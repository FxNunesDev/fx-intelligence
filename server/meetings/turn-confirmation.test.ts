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
  const dir = mkdtempSync(join(tmpdir(), 'fx-meetings-turn-'));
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
    title: 'Turno remoto reutilizado',
    agenda: { objective: 'Confirmar novo turno', topics: ['T1'], requiredOutputs: ['propostas'] },
    limits: { speechTimeoutMs: 5_000, maxRounds: 1 },
    participants: [{ kind: 'specialist', refId: 'esp-free', pc: 'worker-1', project: 'C:/proj' }],
    ...over,
  };
}

async function waitFor(store: MeetingStore, id: string, predicate: (m: MeetingRecord) => boolean, timeoutMs = 3_000): Promise<MeetingRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const m = store.get(id);
    if (m && predicate(m)) return m;
    await sleep(5);
  }
  throw new Error(`timeout esperando condição para ${id}: ${JSON.stringify(store.get(id)?.status)}`);
}

async function waitUntil(predicate: () => boolean, timeoutMs = 2_500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  throw new Error('timeout esperando condição');
}

function participant(taskId: string, sessionId?: string) {
  return {
    id: 'p1', kind: 'specialist' as const, refId: 'esp-free', name: 'Ana Livre', pc: 'worker-1', pcName: 'SRV',
    role: 'participant' as const, project: 'C:/proj', engine: 'opencode' as const, modelID: 'free-model',
    providerID: 'opencode', effort: 'medium', costPolicy: 'free-only' as const, costKind: 'free' as const,
    status: 'speaking' as const, ephemeral: true, targetKind: 'fx' as const, workerId: 'worker-1', taskId,
    ...(sessionId ? { sessionId } : {}),
  };
}

interface FakeWorker {
  manager: MeetingWorkerManagerLike;
  tasks: Map<string, MeetingWorkerTaskLike>;
  calls: Array<{ kind: string; payload: Record<string, unknown> }>;
  addCount(): number;
  setStart(fn: (task: MeetingWorkerTaskLike) => Promise<Record<string, unknown>> | Record<string, unknown>): void;
  setPrompt(fn: (task: MeetingWorkerTaskLike, payload: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>): void;
  setCancel(fn: (task: MeetingWorkerTaskLike | undefined, payload: Record<string, unknown>) => Promise<Record<string, unknown>> | Record<string, unknown>): void;
}

function createFakeWorker(): FakeWorker {
  const tasks = new Map<string, MeetingWorkerTaskLike>();
  const calls: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  let seq = 0;
  let startImpl: (task: MeetingWorkerTaskLike) => Promise<Record<string, unknown>> | Record<string, unknown> =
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
    enqueue(_workerId, kind, payload) {
      calls.push({ kind, payload: { ...payload } });
      const task = tasks.get(String(payload.taskId ?? ''));
      if (kind === 'start') return Promise.resolve(startImpl(task!));
      if (kind === 'prompt') return Promise.resolve(promptImpl(task!, payload));
      if (kind === 'cancel') return Promise.resolve(cancelImpl(task, payload));
      return Promise.resolve({ ok: true });
    },
    updateTask(id, patch) {
      const task = tasks.get(id);
      if (task) Object.assign(task, patch);
    },
    task: (id) => tasks.get(id),
    event: (_workerId, event) => {
      const task = tasks.get(String(event.taskId ?? ''));
      if (!task) return false;
      task.events.push({ kind: String(event.kind ?? 'event'), ...(typeof event.text === 'string' ? { text: event.text } : {}), at: Date.now() });
      return true;
    },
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

function scheduleAnswer(task: MeetingWorkerTaskLike, text: string) {
  setTimeout(() => {
    task.events.push({ kind: 'answer', text: Buffer.from(text, 'utf8').toString('base64'), at: Date.now() });
    task.state = 'idle';
  }, 3);
}

function fastRuntime(fake: FakeWorker, onPending?: (pending: MeetingRuntimePending) => void): MeetingRuntime {
  const runtime = createMeetingRuntime({ workers: fake.manager, sleep: () => sleep(2), now: Date.now });
  return {
    execute: (input: MeetingTurnInput) => runtime.execute({
      ...input,
      onPending: (pending) => { onPending?.(pending); input.onPending?.(pending); },
    }),
    cancel: (p, r) => runtime.cancel?.(p, r),
    close: (p) => runtime.close?.(p),
    usage: (p) => runtime.usage?.(p),
  };
}

describe('SL REUNIÃO 02.3 — confirmação do novo turno remoto', () => {
  it('TC-01: prompt perdido em tarefa reutilizada com idle antigo não confirma o turno nem retorna a resposta antiga', async () => {
    const tasks = new Map<string, MeetingWorkerTaskLike>();
    const oldAnswer = { kind: 'answer', text: Buffer.from(turnText({ fala: 'RESPOSTA ANTIGA' }), 'utf8').toString('base64'), at: 500 };
    tasks.set('task-reuse', {
      id: 'task-reuse', workerId: 'worker-1', project: 'C:/proj', state: 'idle', sessionId: 'sess-reuse', events: [oldAnswer],
    });
    let promptCalls = 0;
    let addCalls = 0;
    let cancelPayload: Record<string, unknown> | undefined;
    const claims: string[] = [];
    const pendings: MeetingRuntimePending[] = [];
    const manager: MeetingWorkerManagerLike = {
      addTask() { addCalls += 1; throw new Error('não deveria criar tarefa no reuso'); },
      enqueue(_workerId, kind, payload) {
        claims.push(kind);
        if (kind === 'prompt') {
          promptCalls += 1;
          // Worker recebeu prompt, mas a resposta se perdeu e o estado antigo permanece idle.
          return Promise.resolve({ ok: false, error: 'O Worker não respondeu a tempo.' });
        }
        if (kind === 'cancel') {
          cancelPayload = payload;
          return Promise.resolve({ ok: true });
        }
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
    const runtime = createMeetingRuntime({ workers: manager, sleep: () => sleep(2), now: Date.now });
    let settled = false;
    const execution = runtime.execute({
      meetingId: 'mt1', participant: participant('task-reuse', 'sess-reuse'), prompt: 'novo turno', timeoutMs: 10_000, paidApproved: false,
      onPending: (p) => pendings.push(p),
    });
    execution.then(() => { settled = true; }, () => { settled = true; });
    await waitUntil(() => claims.includes('cancel'));
    await sleep(30);
    expect(settled).toBe(false);
    expect(addCalls).toBe(0);
    expect(promptCalls).toBe(1);
    expect(claims.filter((k) => k === 'start')).toHaveLength(0);
    expect(claims.filter((k) => k === 'prompt')).toHaveLength(1);
    expect(cancelPayload).toMatchObject({ taskId: 'task-reuse', sessionId: 'sess-reuse' });
    expect(pendings.some((p) => p.reason?.includes('inconclusiva'))).toBe(true);
    const task = tasks.get('task-reuse')!;
    expect(task.state).toBe('idle');
    expect(task.events[0]).toBe(oldAnswer);
    // Trabalho do novo turno chega depois, mas houve cancelamento/pendência: vira resultado tardio ignorado.
    task.state = 'working';
    await sleep(10);
    task.events.push({ kind: 'answer', text: Buffer.from(turnText({ fala: 'RESPOSTA NOVA' }), 'utf8').toString('base64'), at: Date.now() });
    task.state = 'idle';
    await expect(execution).rejects.toThrow(/tardio|interrompida/i);
    expect(promptCalls).toBe(1);
  });

  it('TC-02: idle antigo com resposta antiga não confirma; novo turno só resolve com resposta nova', async () => {
    const tasks = new Map<string, MeetingWorkerTaskLike>();
    tasks.set('task-reuse-ok', {
      id: 'task-reuse-ok', workerId: 'worker-1', project: 'C:/proj', state: 'idle', sessionId: 'sess-ok',
      events: [{ kind: 'answer', text: Buffer.from(turnText({ fala: 'ANTIGA' }), 'utf8').toString('base64'), at: 500 }],
    });
    let promptCalls = 0;
    let addCalls = 0;
    const manager: MeetingWorkerManagerLike = {
      addTask() { addCalls += 1; throw new Error('não deveria criar tarefa no reuso'); },
      enqueue(_workerId, kind) {
        if (kind === 'prompt') { promptCalls += 1; return Promise.resolve({ ok: true, sessionId: 'sess-ok' }); }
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
    const runtime = createMeetingRuntime({ workers: manager, sleep: () => sleep(2), now: Date.now });
    let settled = false;
    const execution = runtime.execute({
      meetingId: 'mt1', participant: participant('task-reuse-ok', 'sess-ok'), prompt: 'novo turno', timeoutMs: 10_000, paidApproved: false,
    });
    execution.then(() => { settled = true; }, () => { settled = true; });
    await sleep(25);
    // Estado idle antigo + resposta antiga não confirmam o novo turno.
    expect(settled).toBe(false);
    expect(promptCalls).toBe(1);
    expect(addCalls).toBe(0);
    const task = tasks.get('task-reuse-ok')!;
    task.state = 'working';
    await sleep(10);
    task.events.push({ kind: 'answer', text: Buffer.from(turnText({ fala: 'NOVA' }), 'utf8').toString('base64'), at: Date.now() });
    task.state = 'idle';
    const result = await execution;
    expect(result.answer).toContain('NOVA');
    expect(result.answer).not.toContain('ANTIGA');
    expect(promptCalls).toBe(1);
  });

  it('TC-03: prompt perdido com idle antigo, cancelamento sem confirmação e reconexão mantêm alvo bloqueado até terminal do novo turno', async () => {
    const fake = createFakeWorker();
    let startCalls = 0;
    let promptCalls = 0;
    let online = false;
    let newTurn = false;
    fake.setStart((task) => {
      startCalls += 1;
      task.state = 'working';
      scheduleAnswer(task, startCalls === 1
        ? turnText({ fala: 'rodada 1' })
        : turnText({ fala: 'novo turno', propostas: [{ titulo: 'Nova', texto: 'Proposta nova' }] }));
      return { ok: true, sessionId: 'ses-reuse', model: 'free-model', provider: 'opencode' };
    });
    fake.setPrompt((task) => {
      promptCalls += 1;
      if (!newTurn) {
        // Prompt do segundo turno: Worker executou, mas a resposta se perdeu e a task continua idle do turno 1.
        return { ok: false, error: 'O Worker não respondeu a tempo.' };
      }
      task.state = 'working';
      scheduleAnswer(task, turnText({ fala: 'novo turno', propostas: [{ titulo: 'Nova', texto: 'Proposta nova' }] }));
      return { ok: true, sessionId: 'ses-reuse' };
    });
    fake.setCancel((task) => {
      if (!online) return { ok: false, error: 'FX Worker está desconectado.' };
      // Reconectou e aceitou o cancelamento, mas ainda não mudou o estado antigo da task.
      return { ok: true, taskState: task?.state };
    });
    const pendings: MeetingRuntimePending[] = [];
    const runtime = fastRuntime(fake, (p) => pendings.push(p));
    const h = makeService(runtime);
    const m = await h.service.create(createInput({
      agenda: { objective: 'Turno reutilizado', topics: ['T'], requiredOutputs: ['decisoes'] },
      limits: { speechTimeoutMs: 5_000, maxRounds: 2 },
    }));
    await h.service.start(m.id);
    await waitUntil(() => promptCalls >= 1 && fake.calls.filter((c) => c.kind === 'cancel').length >= 1);
    await waitUntil(() => h.store.get(m.id)?.participants[0]?.cancelFailed === true);
    let pending = h.store.get(m.id)!;
    const task = fake.tasks.get('task-1')!;
    // Task continua idle com a resposta antiga do turno 1 (sem transição ativa/evento novo do turno 2).
    expect(task.state).toBe('idle');
    expect(pending.executionPending).toBe(true);
    expect(pending.participants[0]).toMatchObject({
      taskId: 'task-1', sessionId: 'ses-reuse', executionPending: true, interruptSupported: false, cancelFailed: true,
    });
    expect(pending.participants[0].pendingReason).toBeTruthy();
    expect(pending.participants[0].cancelError).toContain('desconectado');
    expect(startCalls).toBe(1);
    expect(promptCalls).toBe(1);
    expect(fake.addCount()).toBe(1);
    expect(fake.tasks.size).toBe(1);
    expect(fake.calls.filter((c) => c.kind === 'prompt')).toHaveLength(1);
    // Segunda reunião impedida de reutilizar o alvo pendente.
    const second = await h.service.create(createInput());
    await expect(h.service.start(second.id)).rejects.toMatchObject({ status: 409 });
    // Worker reconecta e aceita cancelamento, mas mantém o estado antigo idle: ainda não pode liberar.
    online = true;
    const offlineCancelCalls = fake.calls.filter((c) => c.kind === 'cancel').length;
    await waitUntil(() => fake.calls.filter((c) => c.kind === 'cancel').length > offlineCancelCalls, 3_000);
    await sleep(25);
    expect(fake.tasks.get('task-1')?.state).toBe('idle');
    expect(h.store.get(m.id)?.executionPending).toBe(true);
    expect(h.store.get(m.id)?.participants[0]?.executionPending).toBe(true);
    await expect(h.service.start(second.id)).rejects.toMatchObject({ status: 409 });
    // Confirmação terminal do novo turno (estado diferente do idle antigo) libera o alvo.
    const liveTask = fake.tasks.get('task-1')!;
    liveTask.cost = 0.12; liveTask.tokensIn = 25; liveTask.tokensOut = 9;
    liveTask.state = 'interrupted';
    liveTask.error = 'Interrompida no turno novo.';
    const done = await waitFor(h.store, m.id, (x) => ['closed', 'failed'].includes(x.status));
    expect(done.executionPending).toBe(false);
    expect(done.participants[0]).toMatchObject({
      executionPending: false, terminationConfirmed: true, lateResultIgnored: true,
      cost: 0.12, tokensIn: 25, tokensOut: 9, costReported: true,
    });
    // Apenas a fala da rodada 1 (resposta antiga) existe; a resposta antiga não virou fala da rodada 2.
    expect(done.messages.filter((msg) => msg.role === 'participant').map((msg) => msg.round)).toEqual([1]);
    expect(done.messages.filter((msg) => msg.role === 'participant')[0].text).toContain('rodada 1');
    expect(done.proposals).toHaveLength(0);
    expect(done.decisions).toHaveLength(0);
    expect(promptCalls).toBe(1);
    expect(startCalls).toBe(1);
    expect(fake.addCount()).toBe(1);
    // Alvo liberado: nova reunião no mesmo alvo inicia e recebe apenas a resposta nova do novo turno.
    newTurn = true;
    await h.service.start(second.id);
    const closed2 = await waitFor(h.store, second.id, (x) => x.status === 'closed');
    expect(closed2.proposals).toHaveLength(1);
    expect(closed2.proposals[0].title).toBe('Nova');
    expect(closed2.messages.filter((msg) => msg.role === 'participant')[0].text).toContain('novo turno');
    expect(startCalls).toBe(2);
    expect(promptCalls).toBe(1);
    expect(fake.addCount()).toBe(2);
    expect(pendings.some((p) => p.cancelFailed === true)).toBe(true);
  });
});
