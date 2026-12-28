import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MeetingParticipant, MeetingRecord } from '../../shared/meetings';
import type { SpecialistProfile } from '../../shared/specialists';
import { DirectorInbox } from '../directors/inbox';
import { DirectorStore } from '../directors/store';
import { MeetingStore } from './store';
import { MeetingService, type MeetingCatalogModel } from './service';
import {
  createMeetingRuntime,
  type MeetingRuntime,
  type MeetingRuntimeUsage,
  type MeetingTargetUpdate,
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
  const dir = mkdtempSync(join(tmpdir(), 'fx-meetings-safety-'));
  dirs.push(dir);
  return dir;
}

function turnText(over: Record<string, unknown> = {}): string {
  return '```reuniao\n' + JSON.stringify({
    fala: 'Fala de teste', propostas: [], divergencias: [], evidencias: [], decisoes: [], tarefas: [], ...over,
  }) + '\n```';
}

function makeDirectors(): DirectorStore {
  const store = new DirectorStore(join(tempDir(), 'directors.json'));
  store.create({
    pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS', engine: 'codex', modelID: 'gpt-test', effort: 'medium',
    directory: 'C:/proj-local', mode: 'plan', autonomy: 'auto',
    ref: { kind: 'local-codex', threadId: 'thread-director', directory: 'C:/proj-local' },
  });
  return store;
}

function profile(id: string, over: Partial<SpecialistProfile> = {}): SpecialistProfile {
  const now = 1_700_000_000_000;
  return {
    id, name: id === 'esp-free' ? 'Ana Livre' : id === 'esp-free2' ? 'Beto Livre' : 'Local Livre',
    role: 'investigacao', description: '', charter: '', enabled: true,
    allowedPcs: [id === 'esp-free2' ? 'worker-2' : id === 'esp-local' ? 'local' : 'worker-1'],
    allowedProjects: ['C:/proj'],
    engine: 'opencode', modelID: 'free-model', providerID: 'opencode', effort: 'medium', mode: 'plan',
    costPolicy: 'free-only', maxRounds: 3, maxParallel: 2, timeoutMs: 120_000, ephemeral: true,
    createdAt: now, updatedAt: now, ...over,
  };
}

function makeCatalog(): { models: () => Promise<MeetingCatalogModel[]> } {
  return { models: async () => [{ id: 'free-model', providerID: 'opencode', free: true, cost: { input: 0, output: 0 }, price: 'free' }] };
}

function makeService(runtime: MeetingRuntime, opts: { profiles?: SpecialistProfile[]; timeoutMs?: number } = {}) {
  const store = new MeetingStore(join(tempDir(), 'meetings.json'));
  const directors = makeDirectors();
  const profiles = opts.profiles ?? [profile('esp-free'), profile('esp-free2'), profile('esp-local')];
  const service = new MeetingService({
    enabled: true,
    store,
    directors,
    workers: { list: () => [
      { id: 'worker-1', name: 'SRV', status: 'online' },
      { id: 'worker-2', name: 'DESKTOP', status: 'online' },
    ] },
    specialists: { listProfiles: () => profiles },
    catalog: makeCatalog(),
    runtime,
  });
  return { store, directors, service };
}

function freeSpec(over: Record<string, unknown> = {}) {
  return { kind: 'specialist' as const, refId: 'esp-free', pc: 'worker-1', project: 'C:/proj', ...over };
}

function directorSpec() {
  return { kind: 'director' as const, refId: 'local', pc: 'local', project: 'C:/proj-local' };
}

function createInput(over: Record<string, unknown> = {}) {
  return {
    title: 'Reunião de segurança',
    agenda: { objective: 'Validar execução', topics: ['T1'], requiredOutputs: ['propostas'] },
    ...over,
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(store: MeetingStore, id: string, predicate: (m: MeetingRecord) => boolean, timeoutMs = 2_500): Promise<MeetingRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const m = store.get(id);
    if (m && predicate(m)) return m;
    await sleep(5);
  }
  throw new Error(`timeout esperando condição para ${id}: ${JSON.stringify(store.get(id)?.status)}`);
}

async function waitUntil(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  throw new Error('timeout esperando condição');
}

interface ControlledRuntime {
  runtime: MeetingRuntime;
  calls: MeetingTurnInput[];
  cancels: Array<{ participant: MeetingParticipant; reason?: 'cancel' | 'timeout' }>;
  closes: MeetingParticipant[];
  pending: Array<{ resolve: (r: MeetingTurnResult) => void; reject: (error: unknown) => void }>;
  setCancel(fn: (participant: MeetingParticipant, reason?: 'cancel' | 'timeout') => Promise<boolean> | boolean): void;
  setUsage(fn: (participant: MeetingParticipant) => Promise<MeetingRuntimeUsage> | MeetingRuntimeUsage): void;
}

function controlledRuntime(): ControlledRuntime {
  const calls: MeetingTurnInput[] = [];
  const cancels: Array<{ participant: MeetingParticipant; reason?: 'cancel' | 'timeout' }> = [];
  const closes: MeetingParticipant[] = [];
  const pending: Array<{ resolve: (r: MeetingTurnResult) => void; reject: (error: unknown) => void }> = [];
  let cancelImpl: (participant: MeetingParticipant, reason?: 'cancel' | 'timeout') => Promise<boolean> | boolean = () => true;
  let usageImpl: (participant: MeetingParticipant) => Promise<MeetingRuntimeUsage> | MeetingRuntimeUsage = () => ({});
  const runtime: MeetingRuntime = {
    execute(input) {
      calls.push(input);
      return new Promise<MeetingTurnResult>((resolve, reject) => { pending.push({ resolve, reject }); });
    },
    async cancel(participant, reason) {
      cancels.push({ participant: { ...participant }, reason });
      return cancelImpl(participant, reason);
    },
    async close(participant) { closes.push(participant); },
    async usage(participant) { return usageImpl(participant); },
  };
  return {
    runtime, calls, cancels, closes, pending,
    setCancel(fn) { cancelImpl = fn; },
    setUsage(fn) { usageImpl = fn; },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('Sala de Reunião 02.1 — segurança de execução e cancelamento', () => {
  it('ES-01: cancelamento antes de receber o ID mantém o alvo bloqueado e reenvia cancel quando o ID chega', async () => {
    const rt = controlledRuntime();
    rt.setCancel((p) => Boolean(p.taskId));
    const h = makeService(rt.runtime);
    const m = await h.service.create(createInput({ participants: [freeSpec()] }));
    await h.service.start(m.id);
    expect(rt.calls).toHaveLength(1);
    let current = h.store.get(m.id)!;
    expect(current.participants[0]).toMatchObject({ status: 'speaking', executionPending: true });
    expect(current.participants[0].workerId).toBeUndefined();
    expect(current.participants[0].taskId).toBeUndefined();

    // Cancelamento chega antes de o runtime descobrir o alvo: não há ID para cancelar ainda; fica pendente.
    const stopped = await h.service.stop(m.id);
    expect(stopped.status).toBe('closing');
    expect(stopped.executionPending).toBe(true);
    let p = stopped.participants[0];
    expect(p).toMatchObject({ status: 'cancelling', executionPending: true, interruptSupported: false, cancelFailed: true });
    expect(p.cancelRequestedAt).toBeDefined();
    expect(p.cancelError).toBeTruthy();
    expect(rt.cancels).toHaveLength(1);
    expect(rt.cancels[0].participant.taskId).toBeUndefined();
    expect(stopped.closingRequestedAt).toBeDefined();

    // Enquanto execução pendente/estado remoto desconhecido, outra reunião não pode ocupar o alvo.
    const m2 = await h.service.create(createInput({ participants: [freeSpec()] }));
    await expect(h.service.start(m2.id)).rejects.toMatchObject({ status: 409 });

    // O runtime descobre o taskId: o serviço registra e reenvia o cancelamento real.
    rt.calls[0].onTarget?.({ targetKind: 'fx', targetKey: 'fx:worker-1:task-1', workerId: 'worker-1', taskId: 'task-1' });
    await waitUntil(() => rt.cancels.length >= 2 && h.store.get(m.id)?.participants[0]?.interruptSupported === true);
    p = h.store.get(m.id)!.participants[0];
    expect(p).toMatchObject({ targetKind: 'fx', workerId: 'worker-1', taskId: 'task-1', interruptSupported: true, cancelFailed: false, executionPending: true });
    expect(p.cancelError).toBeUndefined();
    expect(rt.cancels.at(-1)?.participant).toMatchObject({ workerId: 'worker-1', taskId: 'task-1' });
    expect(rt.calls[0].signal?.aborted).toBe(true);
    expect(h.store.get(m.id)?.status).toBe('closing');
    expect(h.store.get(m.id)?.executionPending).toBe(true);
    await expect(h.service.start(m2.id)).rejects.toMatchObject({ status: 409 });

    // sessionId também é registrado assim que disponível, sem liberar o lock nem duplicar cancelamento já aceito.
    rt.calls[0].onTarget?.({ targetKind: 'fx', targetKey: 'fx:worker-1:task-1', workerId: 'worker-1', taskId: 'task-1', sessionId: 'ses-1' });
    p = h.store.get(m.id)!.participants[0];
    expect(p.sessionId).toBe('ses-1');
    expect(p.executionPending).toBe(true);
    expect(rt.cancels).toHaveLength(2);
    await expect(h.service.start(m2.id)).rejects.toMatchObject({ status: 409 });

    // Custo/tokens disponíveis são coletados mesmo após cancelamento; resposta tardia não vira fala/proposta.
    rt.setUsage(() => ({ cost: 0.3, tokensIn: 5, tokensOut: 2 }));
    rt.pending[0].resolve({
      answer: turnText({ fala: 'tarde demais', propostas: [{ titulo: 'X', texto: 'Y' }] }),
      targetKind: 'fx', targetKey: 'fx:worker-1:task-1', workerId: 'worker-1', taskId: 'task-1', sessionId: 'ses-1', costReported: false,
    });
    const done = await waitFor(h.store, m.id, (x) => x.status === 'closed');
    expect(done.summary?.closingReason).toBe('user-stopped');
    expect(done.proposals).toHaveLength(0);
    expect(done.messages.filter((msg) => msg.role === 'participant')).toHaveLength(0);
    expect(done.participants[0]).toMatchObject({
      status: 'cancelled', lateResultIgnored: true, terminationConfirmed: true, executionPending: false,
      cost: 0.3, tokensIn: 5, tokensOut: 2, costReported: true,
    });
    expect(done.cost).toMatchObject({ totalCost: 0.3, tokensIn: 5, tokensOut: 2, source: 'reported' });

    // A reunião 2 só inicia depois da confirmação de término da 1; e alvo tardio após encerrada é ignorado.
    rt.setCancel(() => true);
    const started2 = await h.service.start(m2.id);
    expect(started2.status).toBe('running');
    const stop2 = h.service.stop(m2.id);
    rt.pending[1].reject(new Error('Fim do teste.'));
    await stop2;
    const closed2 = await waitFor(h.store, m2.id, (x) => x.status === 'closed');
    expect(closed2.summary?.closingReason).toBe('user-stopped');

    const snapshot = JSON.stringify(h.store.get(m.id));
    rt.calls[0].onTarget?.({ targetKind: 'fx', workerId: 'worker-1', taskId: 'tardy-task' });
    await sleep(10);
    expect(JSON.stringify(h.store.get(m.id))).toBe(snapshot);
  });

  it('ES-02: cancelamento depois do ID usa interrupção real, bloqueia até término e ignora resposta tardia', async () => {
    const rt = controlledRuntime();
    rt.setCancel(() => true);
    rt.setUsage(() => ({ cost: 0.25, tokensIn: 8, tokensOut: 3 }));
    const h = makeService(rt.runtime);
    const m = await h.service.create(createInput({ participants: [freeSpec()] }));
    await h.service.start(m.id);
    rt.calls[0].onTarget?.({ targetKind: 'fx', targetKey: 'fx:worker-1:task-9', workerId: 'worker-1', taskId: 'task-9', sessionId: 'ses-9' });
    await waitUntil(() => h.store.get(m.id)?.participants[0]?.taskId === 'task-9');
    await h.service.stop(m.id);
    await waitUntil(() => rt.cancels.length >= 1);
    expect(rt.cancels[0]).toMatchObject({
      reason: 'cancel',
      participant: { targetKind: 'fx', workerId: 'worker-1', taskId: 'task-9', sessionId: 'ses-9' },
    });
    expect(rt.calls[0].signal?.aborted).toBe(true);
    let pendingMeeting = h.store.get(m.id)!;
    expect(pendingMeeting.status).toBe('closing');
    expect(pendingMeeting.participants[0]).toMatchObject({ executionPending: true, interruptSupported: true, cancelFailed: false });
    const m2 = await h.service.create(createInput({ participants: [freeSpec()] }));
    await expect(h.service.start(m2.id)).rejects.toMatchObject({ status: 409 });
    rt.pending[0].resolve({
      answer: turnText({ fala: 'resposta atrasada', propostas: [{ titulo: 'Nao pode', texto: 'X' }], decisoes: [{ titulo: 'Nao', texto: 'X' }] }),
      targetKind: 'fx', targetKey: 'fx:worker-1:task-9', workerId: 'worker-1', taskId: 'task-9', sessionId: 'ses-9', costReported: false,
    });
    pendingMeeting = await waitFor(h.store, m.id, (x) => x.status === 'closed');
    expect(pendingMeeting.proposals).toHaveLength(0);
    expect(pendingMeeting.decisions).toHaveLength(0);
    expect(pendingMeeting.messages.filter((x) => x.role === 'participant')).toHaveLength(0);
    expect(pendingMeeting.participants[0]).toMatchObject({
      lateResultIgnored: true, executionPending: false, terminationConfirmed: true, cost: 0.25, tokensIn: 8, tokensOut: 3,
    });
  });

  it('ES-03: timeout do Codex local aborta o processo real, registra threadId e custo/tokens disponíveis', async () => {
    const codexInputs: Array<Record<string, unknown>> = [];
    let aborted = false;
    const codex = {
      prompt(input: {
        threadId?: string; directory: string; prompt: string; model?: string; effort?: string; mode?: string;
        timeoutMs?: number; signal?: AbortSignal; onThreadId?: (threadId: string) => void;
      }) {
        codexInputs.push({ ...input, signal: Boolean(input.signal) });
        input.onThreadId?.('thread-codex-1');
        return new Promise<{ answer: string; threadId?: string }>((_resolve, reject) => {
          input.signal?.addEventListener('abort', () => { aborted = true; reject(new Error('Codex interrompido.')); }, { once: true });
        });
      },
    };
    const base = createMeetingRuntime({ codex, now: Date.now, sleep: (ms) => sleep(Math.min(ms, 5)) });
    const cancels: Array<{ reason?: string; threadId?: string }> = [];
    const runtime: MeetingRuntime = {
      execute: (input) => base.execute(input),
      cancel: async (participant, reason) => {
        cancels.push({ reason, threadId: participant.threadId });
        return base.cancel?.(participant, reason);
      },
      close: (participant) => base.close?.(participant),
      usage: (participant) => base.usage?.(participant),
    };
    const h = makeService(runtime, { timeoutMs: 40 });
    const m = await h.service.create(createInput({
      costPolicy: 'codex-plan',
      participants: [directorSpec()],
      agenda: { objective: 'Objetivo', topics: ['T'], requiredOutputs: ['propostas'] },
      limits: { speechTimeoutMs: 40, maxDurationMs: 60_000, maxRounds: 1 },
    }));
    const approval = m.approvals.find((a) => a.kind === 'codex-plan')!;
    await h.service.approve(m.id, approval.id, { decision: 'approve' });
    await h.service.start(m.id);
    const done = await waitFor(h.store, m.id, (x) => ['failed', 'closed'].includes(x.status));
    expect(done.status).toBe('failed');
    expect(aborted).toBe(true);
    expect(codexInputs[0]).toMatchObject({ directory: 'C:/proj-local', mode: 'plan', model: 'gpt-test', signal: true });
    expect(Number(codexInputs[0].timeoutMs)).toBeGreaterThan(0);
    expect(Number(codexInputs[0].timeoutMs)).toBeLessThanOrEqual(40);
    expect(cancels.length).toBeGreaterThanOrEqual(1);
    expect(cancels[0]).toMatchObject({ reason: 'timeout', threadId: 'thread-codex-1' });
    expect(done.participants[0]).toMatchObject({
      targetKind: 'local-codex', threadId: 'thread-codex-1', status: 'timeout', executionPending: false,
      terminationConfirmed: true, lateResultIgnored: true, interruptSupported: true,
    });
    expect(done.participants[0].timedOutAt).toBeDefined();
    expect(done.participants[0].cancelRequestedAt).toBeDefined();
  });

  it('ES-04: OpenCode ignora resposta parcial, timeout interrompe sessão e coleta custo/tokens', async () => {
    let clock = 1_000;
    const interrupts: string[] = [];
    let messagesCalls = 0;
    const partial = { type: 'assistant', time: { created: 1_200 }, content: [{ type: 'text', text: '```reuniao\n{"fala":"parcial"}\n```' }] };
    const opencode = {
      async createSession() { return { id: 'ses-op-1' }; },
      async prompt() { /* inicia turno */ },
      async messages() { messagesCalls += 1; return [partial]; },
      async sessionInfo() { return { cost: 0.02, tokens: { input: 11, output: 4 } }; },
      async interruptSession(id: string) { interrupts.push(id); return true; },
      async archiveSession() { /* opcional */ },
    };
    const base = createMeetingRuntime({
      opencode,
      now: () => clock,
      sleep: async () => { clock += 100; await sleep(2); },
    });
    const h = makeService(base, { timeoutMs: 45 });
    const m = await h.service.create(createInput({
      participants: [freeSpec({ refId: 'esp-local', pc: 'local', project: 'C:/proj' })],
      agenda: { objective: 'Objetivo', topics: ['T'], requiredOutputs: ['propostas'] },
      limits: { speechTimeoutMs: 45, maxDurationMs: 60_000, maxRounds: 1 },
    }));
    await h.service.start(m.id);
    const done = await waitFor(h.store, m.id, (x) => ['failed', 'closed'].includes(x.status));
    expect(interrupts).toEqual(['ses-op-1']);
    expect(messagesCalls).toBeGreaterThanOrEqual(1);
    expect(done.status).toBe('failed');
    // Resposta parcial nunca virou fala/proposta.
    expect(done.proposals).toHaveLength(0);
    expect(done.messages.filter((x) => x.role === 'participant')).toHaveLength(0);
    expect(done.participants[0]).toMatchObject({
      targetKind: 'local-opencode', sessionId: 'ses-op-1', status: 'timeout', executionPending: false,
      terminationConfirmed: true, lateResultIgnored: true, cost: 0.02, tokensIn: 11, tokensOut: 4, costReported: true,
    });
    expect(done.cost).toMatchObject({ totalCost: 0.02, tokensIn: 11, tokensOut: 4, source: 'reported' });
  });

  it('ES-05: Worker recebeu start e perdeu a resposta; timeout cancela mas só libera após estado terminal do Worker', async () => {
    function fakeWorkers(answerNewTasks = false) {
      const tasks = new Map<string, MeetingWorkerTaskLike>();
      const enqueued: Array<{ workerId: string; kind: string; payload: Record<string, unknown> }> = [];
      let seq = 0;
      let autoAnswer = answerNewTasks;
      const manager: MeetingWorkerManagerLike = {
        addTask(workerId, value) {
          seq += 1;
          const id = `task-${seq}`;
          tasks.set(id, { id, workerId, project: String(value.project ?? ''), state: 'starting', events: [] });
          return { id };
        },
        async enqueue(_workerId, kind, payload) {
          enqueued.push({ workerId: _workerId, kind, payload: { ...payload } });
          const taskId = String(payload.taskId ?? '');
          const task = tasks.get(taskId);
          if (kind === 'cancel') return { ok: true };
          if (task) {
            const updated = { ...task, state: 'working', sessionId: task.sessionId ?? 'ses-worker-1' };
            tasks.set(taskId, updated);
            if (autoAnswer) {
              setTimeout(() => {
                const current = tasks.get(taskId);
                if (!current || current.state !== 'working') return;
                tasks.set(taskId, {
                  ...current,
                  state: 'idle',
                  events: [...current.events, { kind: 'answer', text: Buffer.from(turnText({ fala: 'worker ok', propostas: [{ titulo: 'W', texto: 'W' }] }), 'utf8').toString('base64'), at: Date.now() }],
                });
              }, 2);
            }
          }
          return { ok: true, sessionId: 'ses-worker-1', model: 'free-model', provider: 'opencode' };
        },
        updateTask(id, patch) {
          const task = tasks.get(id);
          if (task) tasks.set(id, { ...task, ...patch } as MeetingWorkerTaskLike);
        },
        task: (id) => tasks.get(id),
        event: () => true,
        archiveTask: (id) => { tasks.delete(id); return true; },
      };
      return { manager, tasks, enqueued, setAutoAnswer: (value: boolean) => { autoAnswer = value; } };
    }
    const fake = fakeWorkers(false);
    const runtime = createMeetingRuntime({ workers: fake.manager, sleep: () => sleep(5), now: Date.now });
    const h = makeService(runtime, { timeoutMs: 40 });
    const m = await h.service.create(createInput({
      participants: [freeSpec()],
      agenda: { objective: 'Objetivo', topics: ['T'], requiredOutputs: ['propostas'] },
      limits: { speechTimeoutMs: 40, maxDurationMs: 60_000, maxRounds: 1 },
    }));
    await h.service.start(m.id);
    await waitUntil(() => fake.enqueued.some((e) => e.kind === 'start'));
    // Start respondeu OK (taskId/sessionId registrados), mas nenhuma resposta chega do Worker.
    await waitUntil(() => h.store.get(m.id)?.participants[0]?.sessionId === 'ses-worker-1');
    await waitUntil(() => h.store.get(m.id)?.participants[0]?.timedOutAt !== undefined);
    await waitUntil(() => fake.enqueued.some((e) => e.kind === 'cancel'));
    const cancelEntry = fake.enqueued.find((e) => e.kind === 'cancel')!;
    expect(cancelEntry.payload).toMatchObject({ taskId: 'task-1', sessionId: 'ses-worker-1' });
    await sleep(30);
    let pending = h.store.get(m.id)!;
    expect(pending.status).toBe('running');
    expect(pending.executionPending).toBe(true);
    expect(pending.participants[0]).toMatchObject({
      status: 'cancelling', executionPending: true, timedOutAt: expect.any(Number), interruptSupported: true,
    });
    expect(pending.proposals).toHaveLength(0);
    // Enquanto o Worker não confirmar o término, o alvo continua bloqueado para outra reunião.
    const m2 = await h.service.create(createInput({ participants: [freeSpec()] }));
    await expect(h.service.start(m2.id)).rejects.toMatchObject({ status: 409 });
    // Custo/tokens disponíveis na task são coletados depois, quando o Worker confirma o estado terminal.
    const task = fake.tasks.get('task-1')!;
    fake.tasks.set('task-1', { ...task, state: 'interrupted', error: 'Interrompida pelo Worker.', cost: 0.07, tokensIn: 20, tokensOut: 8 });
    const done = await waitFor(h.store, m.id, (x) => x.status === 'failed');
    expect(done.participants[0]).toMatchObject({
      status: 'timeout', executionPending: false, terminationConfirmed: true, lateResultIgnored: true,
      cost: 0.07, tokensIn: 20, tokensOut: 8, costReported: true,
    });
    expect(done.cost).toMatchObject({ totalCost: 0.07, tokensIn: 20, tokensOut: 8, source: 'reported' });
    // Só agora o alvo foi liberado: a segunda reunião pode iniciar e concluir normalmente.
    fake.setAutoAnswer(true);
    await h.service.start(m2.id);
    const closed2 = await waitFor(h.store, m2.id, (x) => x.status === 'closed');
    expect(closed2.proposals).toHaveLength(1);
  });

  it('ES-06: Worker offline ao cancelar mantém a reunião em encerramento e o alvo bloqueado até confirmação', async () => {
    const tasks = new Map<string, MeetingWorkerTaskLike>();
    const enqueued: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    let seq = 0;
    const manager: MeetingWorkerManagerLike = {
      addTask(workerId, value) {
        seq += 1;
        const id = `task-${seq}`;
        tasks.set(id, { id, workerId, project: String(value.project ?? ''), state: 'starting', events: [] });
        return { id };
      },
      async enqueue(_workerId, kind, payload) {
        enqueued.push({ kind, payload: { ...payload } });
        if (kind === 'cancel') throw new Error('Worker offline');
        const task = tasks.get(String(payload.taskId ?? ''));
        if (task) tasks.set(task.id, { ...task, state: 'working', sessionId: 'ses-w1' });
        return { ok: true, sessionId: 'ses-w1', model: 'free-model', provider: 'opencode' };
      },
      updateTask(id, patch) {
        const task = tasks.get(id);
        if (task) tasks.set(id, { ...task, ...patch } as MeetingWorkerTaskLike);
      },
      task: (id) => tasks.get(id),
      event: () => true,
      archiveTask: (id) => { tasks.delete(id); return true; },
    };
    const runtime = createMeetingRuntime({ workers: manager, sleep: () => sleep(5), now: Date.now });
    const h = makeService(runtime);
    const m = await h.service.create(createInput({ participants: [freeSpec()] }));
    await h.service.start(m.id);
    await waitUntil(() => h.store.get(m.id)?.participants[0]?.sessionId === 'ses-w1');
    const stopped = await h.service.stop(m.id);
    expect(stopped.status).toBe('closing');
    expect(stopped.executionPending).toBe(true);
    expect(stopped.participants[0]).toMatchObject({
      status: 'cancelling', executionPending: true, interruptSupported: false, cancelFailed: true,
    });
    expect(stopped.participants[0].cancelError).toBeTruthy();
    expect(enqueued.some((e) => e.kind === 'cancel')).toBe(true);
    const m2 = await h.service.create(createInput({ participants: [freeSpec()] }));
    await expect(h.service.start(m2.id)).rejects.toMatchObject({ status: 409 });
    await sleep(30);
    expect(h.store.get(m.id)?.status).toBe('closing');
    expect(h.store.get(m.id)?.executionPending).toBe(true);
    // Worker volta e confirma estado terminal; custo/tokens da task são registrados na finalização.
    const task = tasks.get('task-1')!;
    tasks.set('task-1', { ...task, state: 'failed', error: 'Worker caiu.', cost: 0.05, tokensIn: 9, tokensOut: 3 });
    const done = await waitFor(h.store, m.id, (x) => x.status === 'closed');
    expect(done.summary?.closingReason).toBe('user-stopped');
    expect(done.participants[0]).toMatchObject({
      status: 'cancelled', executionPending: false, terminationConfirmed: true, lateResultIgnored: true,
      cancelFailed: true, cost: 0.05, tokensIn: 9, tokensOut: 3,
    });
    expect(done.cost).toMatchObject({ totalCost: 0.05, tokensIn: 9, tokensOut: 3, source: 'reported' });
  });

  it('ES-07: duas reuniões no mesmo alvo são bloqueadas, mas alvos diferentes podem rodar em paralelo', async () => {
    const rt = controlledRuntime();
    rt.setCancel(() => true);
    const h = makeService(rt.runtime);
    const m1 = await h.service.create(createInput({ participants: [freeSpec()] }));
    await h.service.start(m1.id);
    rt.calls[0].onTarget?.({ targetKind: 'fx', workerId: 'worker-1', taskId: 'task-a', sessionId: 'ses-a' });
    await waitUntil(() => h.store.get(m1.id)?.participants[0]?.taskId === 'task-a');
    const sameTarget = await h.service.create(createInput({ participants: [freeSpec()] }));
    await expect(h.service.start(sameTarget.id)).rejects.toMatchObject({ status: 409 });
    // Mesmo participante do diretor/PC em outra reunião também é bloqueado enquanto houver execução pendente.
    const otherTarget = await h.service.create(createInput({
      participants: [freeSpec({ refId: 'esp-free2', pc: 'worker-2' })],
    }));
    const startedOther = await h.service.start(otherTarget.id);
    expect(startedOther.status).toBe('running');
    expect(rt.calls).toHaveLength(2);
    // Limpeza: encerra a segunda (alvo distinto) e cancela a primeira.
    const other = rt.calls[1];
    other.onTarget?.({ targetKind: 'fx', workerId: 'worker-2', taskId: 'task-b', sessionId: 'ses-b' });
    await waitUntil(() => h.store.get(otherTarget.id)?.participants[0]?.taskId === 'task-b');
    const stopOther = h.service.stop(otherTarget.id);
    await waitUntil(() => rt.cancels.some((c) => c.participant.taskId === 'task-b'));
    rt.pending[1].reject(new Error('Cancelado no teste.'));
    await stopOther;
    await waitFor(h.store, otherTarget.id, (x) => x.status === 'closed');
    const stopFirst = h.service.stop(m1.id);
    await waitUntil(() => rt.cancels.some((c) => c.participant.taskId === 'task-a'));
    rt.pending[0].reject(new Error('Cancelado no teste.'));
    await stopFirst;
    await waitFor(h.store, m1.id, (x) => x.status === 'closed');
    // Agora o mesmo alvo está livre.
    const accepted = await h.service.start(sameTarget.id);
    expect(accepted.status).toBe('running');
    const stop3 = h.service.stop(sameTarget.id);
    rt.pending[2].reject(new Error('Fim.'));
    await stop3;
    await waitFor(h.store, sameTarget.id, (x) => x.status === 'closed');
  });

  it('ES-08: pausa/retomada durante execução pendente não duplica fala nem sessão/alvo', async () => {
    const rt = controlledRuntime();
    rt.setCancel(() => true);
    const h = makeService(rt.runtime);
    const m = await h.service.create(createInput({
      participants: [freeSpec()],
      agenda: { objective: 'Objetivo', topics: ['T'], requiredOutputs: ['decisoes'] },
      limits: { maxRounds: 2 },
    }));
    await h.service.start(m.id);
    expect(rt.calls).toHaveLength(1);
    // Pausa enquanto o turno está pendente: não cancela nem cria nova execução; retoma depois sem duplicar.
    const paused = await h.service.pause(m.id);
    expect(paused.status).toBe('paused');
    expect(paused.participants[0].executionPending).toBe(true);
    expect(rt.calls).toHaveLength(1);
    rt.calls[0].onTarget?.({ targetKind: 'fx', workerId: 'worker-1', taskId: 'task-p', sessionId: 'ses-p' });
    rt.pending[0].resolve({
      answer: turnText({ fala: 'fala 1' }),
      targetKind: 'fx', targetKey: 'fx:worker-1:task-p', workerId: 'worker-1', taskId: 'task-p', sessionId: 'ses-p', costReported: false,
    });
    const afterTurn = await waitFor(h.store, m.id, (x) => x.status === 'paused' && x.messages.some((msg) => msg.role === 'participant'));
    expect(afterTurn.participants[0]).toMatchObject({ taskId: 'task-p', sessionId: 'ses-p', executionPending: false });
    expect(afterTurn.messages.filter((msg) => msg.role === 'participant')).toHaveLength(1);
    await sleep(15);
    expect(rt.calls).toHaveLength(1);
    await h.service.resume(m.id);
    await waitUntil(() => rt.calls.length >= 2);
    // O segundo turno reutiliza o mesmo alvo/sessão (sem abrir segunda sessão).
    expect(rt.calls[1].participant).toMatchObject({ taskId: 'task-p', sessionId: 'ses-p' });
    rt.pending[1].resolve({
      answer: turnText({ fala: 'fala 2' }),
      targetKind: 'fx', targetKey: 'fx:worker-1:task-p', workerId: 'worker-1', taskId: 'task-p', sessionId: 'ses-p', costReported: false,
    });
    const done = await waitFor(h.store, m.id, (x) => x.status === 'closed');
    expect(rt.calls).toHaveLength(2);
    expect(done.summary?.closingReason).toBe('max-rounds');
    expect(done.messages.filter((msg) => msg.role === 'participant').map((msg) => msg.round)).toEqual([1, 2]);
    expect(done.messages.filter((msg) => msg.role === 'participant')).toHaveLength(2);
  });

  it('ES-09: preserva filas, delegações e histórico existentes dos diretores durante execução/cancelamento', async () => {
    const rt = controlledRuntime();
    rt.setCancel(() => true);
    const h = makeService(rt.runtime);
    const added = h.directors.addDelegation('local', {
      targetKey: 'alvo-antigo', targetKind: 'fx', targetName: 'Agente Antigo', project: 'C:/antigo', projectName: 'Antigo',
      instruction: 'Instrução antiga', complexity: 'low', status: 'proposed', auto: false, round: 1, chainId: 'chain-antiga',
    });
    expect(added.ok).toBe(true);
    h.directors.append('local', { role: 'ceo', text: 'Mensagem antiga do CEO.', kind: 'message' });
    const inbox = new DirectorInbox(join(tempDir(), 'director-inbox.json'));
    inbox.put('local', { id: 'q-existing', text: 'Mensagem na fila', createdAt: 1, status: 'pending', recorded: false });
    const beforeDirector = JSON.stringify(h.directors.get('local'));
    const beforeInbox = JSON.stringify(inbox.list('local'));

    const m = await h.service.create(createInput({
      costPolicy: 'codex-plan',
      participants: [directorSpec()],
    }));
    const approval = m.approvals.find((a) => a.kind === 'codex-plan')!;
    await h.service.approve(m.id, approval.id, { decision: 'approve' });
    await h.service.start(m.id);
    rt.calls[0].onTarget?.({ targetKind: 'fx', workerId: 'local', taskId: 'task-dir', sessionId: 'ses-dir' });
    await waitUntil(() => h.store.get(m.id)?.participants[0]?.taskId === 'task-dir');
    await h.service.stop(m.id);
    rt.pending[0].resolve({
      answer: turnText({ fala: 'tarde', propostas: [{ titulo: 'P', texto: 'T' }] }),
      targetKind: 'fx', targetKey: 'fx:local:task-dir', workerId: 'local', taskId: 'task-dir', sessionId: 'ses-dir', costReported: false,
    });
    await waitFor(h.store, m.id, (x) => x.status === 'closed');
    expect(JSON.stringify(h.directors.get('local'))).toBe(beforeDirector);
    expect(JSON.stringify(inbox.list('local'))).toBe(beforeInbox);
  });
});
