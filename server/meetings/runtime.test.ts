import { describe, expect, it, vi } from 'vitest';
import type { MeetingParticipant } from '../../shared/meetings';
import { createMeetingRuntime, type MeetingWorkerManagerLike, type MeetingWorkerTaskLike } from './runtime';

const fastSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.min(ms, 5)));

function participant(over: Partial<MeetingParticipant> = {}): MeetingParticipant {
  return {
    id: 'p1',
    kind: 'director',
    refId: 'local',
    name: 'Ana',
    pc: 'worker-1',
    pcName: 'SRV',
    role: 'participant',
    project: 'C:/proj',
    engine: 'codex',
    modelID: 'gpt-test',
    effort: 'medium',
    costPolicy: 'codex-plan',
    costKind: 'codex-plan',
    status: 'speaking',
    ephemeral: true,
    ...over,
  };
}

interface WorkerFakeOptions {
  answer?: string;
  failStart?: boolean;
  cost?: number;
  tokensIn?: number;
  tokensOut?: number;
  autoAnswer?: boolean;
  cancelOffline?: boolean;
  cancelResult?: boolean;
  interruptOnCancel?: boolean;
}

function fakeWorkers(opts: WorkerFakeOptions = {}) {
  const tasks = new Map<string, MeetingWorkerTaskLike>();
  const enqueued: Array<{ workerId: string; kind: string; payload: Record<string, unknown> }> = [];
  const archived: string[] = [];
  let seq = 0;
  const manager: MeetingWorkerManagerLike = {
    addTask(workerId, value) {
      seq += 1;
      const id = `task-${seq}`;
      tasks.set(id, { id, workerId, project: String(value.project ?? ''), state: 'starting', events: [] });
      return { id };
    },
    async enqueue(workerId, kind, payload) {
      enqueued.push({ workerId, kind, payload: { ...payload } });
      if (kind === 'cancel') {
        if (opts.cancelOffline) throw new Error('Worker offline');
        if (opts.cancelResult === false) return { ok: false, error: 'cancel recusado' };
        const task = tasks.get(String(payload.taskId ?? ''));
        if (task && opts.interruptOnCancel) tasks.set(task.id, { ...task, state: 'interrupted', error: 'Cancelado.' });
        return { ok: true };
      }
      const taskId = String(payload.taskId ?? '');
      const task = tasks.get(taskId);
      if (kind === 'start' && opts.failStart) return { ok: false, error: 'FX Worker está desconectado.' };
      if (task) {
        const updated = { ...task, state: 'working', sessionId: task.sessionId ?? 'ses_meeting_1' };
        tasks.set(taskId, updated);
        if (opts.autoAnswer !== false && opts.answer) {
          setTimeout(() => {
            const current = tasks.get(taskId);
            if (!current || current.state !== 'working') return;
            tasks.set(taskId, {
              ...current,
              state: 'idle',
              ...(opts.cost !== undefined ? { cost: opts.cost } : {}),
              ...(opts.tokensIn !== undefined ? { tokensIn: opts.tokensIn } : {}),
              ...(opts.tokensOut !== undefined ? { tokensOut: opts.tokensOut } : {}),
              events: [...current.events, { kind: 'answer', text: Buffer.from(opts.answer!, 'utf8').toString('base64'), at: Date.now() }],
            });
          }, 2);
        }
      }
      return { ok: true, sessionId: 'ses_meeting_1', model: 'gpt-test', provider: 'codex' };
    },
    task(id) { return tasks.get(id); },
    updateTask(id, patch) {
      const task = tasks.get(id);
      if (task) tasks.set(id, { ...task, ...patch } as MeetingWorkerTaskLike);
    },
    event() { return true; },
    archiveTask(id) { archived.push(id); tasks.delete(id); return true; },
  };
  return { manager, enqueued, tasks, archived };
}

describe('MeetingRuntime — execução, cancelamento real e confirmação', () => {
  it('MR-RT01: Worker registra taskId antes do start e sessionId depois, lê custo/tokens e arquiva', async () => {
    const fake = fakeWorkers({ answer: '```reuniao\n{"fala":"resposta"}\n```', cost: 0.12, tokensIn: 30, tokensOut: 12 });
    const runtime = createMeetingRuntime({ workers: fake.manager, sleep: fastSleep, now: Date.now });
    const targets: unknown[] = [];
    const p = participant({ engine: 'opencode', modelID: 'free-model', providerID: 'opencode', costKind: 'free' });
    const first = await runtime.execute({
      meetingId: 'mt1', participant: p, prompt: 'fale', timeoutMs: 1_000, paidApproved: false,
      onTarget: (target) => targets.push(target),
    });
    expect(first).toMatchObject({
      answer: '```reuniao\n{"fala":"resposta"}\n```', targetKind: 'fx', taskId: 'task-1', sessionId: 'ses_meeting_1',
      cost: 0.12, tokensIn: 30, tokensOut: 12, costReported: true,
    });
    expect(targets[0]).toMatchObject({ targetKind: 'fx', workerId: 'worker-1', taskId: 'task-1' });
    expect(targets[1]).toMatchObject({ targetKind: 'fx', workerId: 'worker-1', taskId: 'task-1', sessionId: 'ses_meeting_1' });
    expect(fake.enqueued[0]).toMatchObject({ kind: 'start' });
    expect(fake.enqueued[0].payload).toMatchObject({ mode: 'plan', engine: 'opencode', modelID: 'free-model', paidApproved: false });

    const second = await runtime.execute({
      meetingId: 'mt1',
      participant: { ...p, taskId: first.taskId, sessionId: first.sessionId, targetKind: 'fx' },
      prompt: 'continue',
      timeoutMs: 1_000,
      paidApproved: false,
    });
    expect(second.taskId).toBe('task-1');
    expect(fake.enqueued[1]).toMatchObject({ kind: 'prompt' });
    expect(fake.enqueued[1].payload).toMatchObject({ taskId: 'task-1', mode: 'plan', existingProject: true });
    await runtime.usage?.({ ...p, targetKind: 'fx', workerId: 'worker-1', taskId: 'task-1' });
    expect(await runtime.usage?.({ ...p, targetKind: 'fx', workerId: 'worker-1', taskId: 'task-1' })).toMatchObject({ cost: 0.12, tokensIn: 30, tokensOut: 12 });
    await runtime.close?.({ ...p, targetKind: 'fx', taskId: 'task-1' });
    expect(fake.archived).toEqual(['task-1']);
  });

  it('MR-RT02: Worker recusado no start, cancel sem alvo e cancelamento com taskId+sessionId', async () => {
    const fake = fakeWorkers({ failStart: true, interruptOnCancel: true });
    const runtime = createMeetingRuntime({ workers: fake.manager, sleep: fastSleep, now: Date.now });
    await expect(runtime.execute({ meetingId: 'mt1', participant: participant({ engine: 'codex' }), prompt: 'p', timeoutMs: 1_000, paidApproved: true }))
      .rejects.toThrow('FX Worker está desconectado');
    expect(fake.tasks.get('task-1')?.state).toBe('failed');
    // Sem taskId não dá para confirmar cancelamento remoto.
    expect(await runtime.cancel?.(participant({ targetKind: 'fx', workerId: 'worker-1' }))).toBe(false);
    const ok = await runtime.cancel?.(participant({ targetKind: 'fx', workerId: 'worker-1', taskId: 'task-1', sessionId: 'ses_meeting_1' }));
    expect(ok).toBe(true);
    expect(fake.enqueued.at(-1)).toMatchObject({ kind: 'cancel', payload: { taskId: 'task-1', sessionId: 'ses_meeting_1' } });
  });

  it('MR-RT03: Worker recebeu start mas perdeu a resposta — cancelamento não presume encerramento até estado terminal', async () => {
    const fake = fakeWorkers({ autoAnswer: false });
    const runtime = createMeetingRuntime({ workers: fake.manager, sleep: fastSleep, now: Date.now });
    const targets: Array<Record<string, unknown>> = [];
    const p = participant({ engine: 'opencode', modelID: 'free-model', providerID: 'opencode', costKind: 'free' });
    let settled = false;
    const running = runtime.execute({
      meetingId: 'mt1', participant: p, prompt: 'fale', timeoutMs: 100, paidApproved: false,
      onTarget: (target) => targets.push(target as Record<string, unknown>),
    }).then(() => { settled = true; }, () => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(settled).toBe(false);
    const taskId = String(targets[0].taskId);
    const ok = await runtime.cancel?.(participant({ id: 'p1', pc: 'worker-1', engine: 'opencode', targetKind: 'fx', workerId: 'worker-1', taskId, sessionId: 'ses_meeting_1' }));
    expect(ok).toBe(true);
    // Mesmo com cancel aceito, a task continua working: a execução NÃO termina por presunção.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    expect(fake.tasks.get(taskId)?.state).toBe('working');
    // Só a confirmação terminal do Worker encerra a promise.
    fake.tasks.set(taskId, { ...fake.tasks.get(taskId)!, state: 'interrupted', error: 'Interrompida pelo Worker.' });
    await expect(running).resolves.toBeUndefined();
    expect(settled).toBe(true);
  });

  it('MR-RT04: Worker offline no cancelamento devolve false e mantém execução pendente até estado terminal', async () => {
    const fake = fakeWorkers({ autoAnswer: false, cancelOffline: true });
    const runtime = createMeetingRuntime({ workers: fake.manager, sleep: fastSleep, now: Date.now });
    const targets: Array<Record<string, unknown>> = [];
    let settled = false;
    const running = runtime.execute({
      meetingId: 'mt1', participant: participant({ engine: 'codex' }), prompt: 'p', timeoutMs: 100, paidApproved: true,
      onTarget: (target) => targets.push(target as Record<string, unknown>),
    }).then(() => { settled = true; }, () => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const taskId = String(targets[0].taskId);
    await expect(runtime.cancel?.(participant({ targetKind: 'fx', workerId: 'worker-1', taskId, sessionId: 'ses_meeting_1' })))
      .rejects.toThrow('Worker offline');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    fake.tasks.set(taskId, { ...fake.tasks.get(taskId)!, state: 'failed', error: 'Worker caiu.' });
    await running;
    expect(settled).toBe(true);
  });

  it('MR-RT05: Codex local recebe timeoutMs/signal, registra threadId cedo e abort real encerra a promise', async () => {
    const inputs: Array<Record<string, unknown>> = [];
    let rejectPrompt: ((error: Error) => void) | undefined;
    const codex = {
      prompt: vi.fn((input: {
        threadId?: string; directory: string; prompt: string; model?: string; effort?: string; mode?: string;
        timeoutMs?: number; signal?: AbortSignal; onThreadId?: (threadId: string) => void;
      }) => {
        inputs.push({ ...input, signal: !!input.signal });
        input.onThreadId?.('thread-codex');
        return new Promise<{ answer: string; threadId?: string }>((_resolve, reject) => {
          rejectPrompt = reject;
          input.signal?.addEventListener('abort', () => reject(new Error('Codex interrompido.')), { once: true });
        });
      }),
    };
    const runtime = createMeetingRuntime({ codex, now: Date.now });
    const targets: Array<Record<string, unknown>> = [];
    const controller = new AbortController();
    const p = participant({ pc: 'local', pcName: 'NOTEBOOK', engine: 'codex' });
    const running = runtime.execute({
      meetingId: 'mt1', participant: p, prompt: 'pergunta', timeoutMs: 250, paidApproved: false, signal: controller.signal,
      onTarget: (target) => targets.push(target as Record<string, unknown>),
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(inputs[0]).toMatchObject({ directory: 'C:/proj', prompt: 'pergunta', mode: 'plan', model: 'gpt-test', timeoutMs: 250, signal: true });
    expect(inputs[0].threadId).toBeUndefined();
    expect(targets[0]).toMatchObject({ targetKind: 'local-codex', threadId: 'thread-codex' });
    expect(await runtime.cancel?.(participant({ pc: 'local', engine: 'codex', targetKind: 'local-codex', threadId: 'thread-codex' }), 'timeout')).toBe(true);
    controller.abort();
    await expect(running).rejects.toThrow('Codex interrompido.');
    expect(rejectPrompt).toBeDefined();
    expect(await runtime.usage?.(p)).toEqual({});
  });

  it('MR-RT06: OpenCode só conclui com resposta completa (ignora parcial) e expõe uso após interrupção', async () => {
    let clock = 1_000;
    const prompted: string[] = [];
    let calls = 0;
    let interrupted: string | undefined;
    const partial = { type: 'assistant', time: { created: 1_500 }, content: [{ type: 'text', text: 'parcial' }] };
    const complete = { type: 'assistant', finish: 'stop', time: { created: 1_500, completed: 2_500 }, content: [{ type: 'text', text: 'resposta completa' }] };
    const opencode = {
      async createSession(input: { directory: string; title?: string; agent?: string; model?: { id: string; providerID: string } }) {
        expect(input.agent).toBe('plan');
        return { id: 'ses_ephemeral' };
      },
      async prompt(sessionId: string, text: string) { prompted.push(`${sessionId}:${text}`); },
      async messages() {
        calls += 1;
        return calls === 1 ? [partial] : [partial, complete];
      },
      async sessionInfo() { return { cost: 0.02, tokens: { input: 12, output: 4 } }; },
      async archiveSession(id: string) { interrupted = `archive:${id}`; },
      async interruptSession(id: string) { interrupted = `interrupt:${id}`; return true; },
    };
    const runtime = createMeetingRuntime({ opencode, now: () => clock, sleep: async () => { clock += 500; } });
    const targets: Array<Record<string, unknown>> = [];
    const p = participant({ pc: 'local', pcName: 'NOTEBOOK', engine: 'opencode', modelID: 'free-model', providerID: 'opencode', costKind: 'free' });
    const result = await runtime.execute({
      meetingId: 'mt1', participant: p, prompt: 'oi', timeoutMs: 5_000, paidApproved: false,
      onTarget: (target) => targets.push(target as Record<string, unknown>),
    });
    expect(prompted).toEqual(['ses_ephemeral:oi']);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(targets[0]).toMatchObject({ targetKind: 'local-opencode', sessionId: 'ses_ephemeral' });
    expect(result).toMatchObject({
      answer: 'resposta completa', targetKind: 'local-opencode', sessionId: 'ses_ephemeral',
      cost: 0.02, tokensIn: 12, tokensOut: 4, costReported: true,
    });
    expect(await runtime.usage?.({ ...p, targetKind: 'local-opencode', sessionId: 'ses_ephemeral' })).toMatchObject({ cost: 0.02, tokensIn: 12, tokensOut: 4 });
    expect(await runtime.cancel?.(participant({ pc: 'local', engine: 'opencode', targetKind: 'local-opencode', sessionId: 'ses_ephemeral', status: 'speaking' }))).toBe(true);
    expect(interrupted).toBe('interrupt:ses_ephemeral');
    await runtime.close?.({ ...p, targetKind: 'local-opencode', sessionId: 'ses_ephemeral' });
    expect(interrupted).toBe('archive:ses_ephemeral');
  });
});
