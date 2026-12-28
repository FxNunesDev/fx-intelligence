import { describe, expect, it } from 'vitest';
import type { SpecialistInvocation, SpecialistProfile } from '../../shared/specialists';
import { createSpecialistRuntime, type SpecialistWorkerManagerLike } from './runtime';

function profile(patch: Partial<SpecialistProfile> = {}): SpecialistProfile {
  return {
    id: 'revisor', name: 'Revisor', role: 'revisao', description: '', charter: '', enabled: true,
    allowedPcs: ['local', 'w1'], allowedProjects: ['C:\\Projetos\\A'], engine: 'opencode', modelID: 'free-model',
    providerID: 'opencode', effort: 'default', mode: 'plan', costPolicy: 'free-only', maxRounds: 1, maxParallel: 1,
    timeoutMs: 10_000, ephemeral: true, createdAt: 1, updatedAt: 1, ...patch,
  };
}

function invocation(patch: Partial<SpecialistInvocation> = {}): SpecialistInvocation {
  return {
    id: 'sp_1', directorId: 'local', profileId: 'revisor', profileName: 'Revisor', role: 'revisao',
    project: 'C:\\Projetos\\A', projectName: 'A', pc: 'local', pcName: 'NOTEBOOK', lockKey: 'new:local:c:/projetos/a:revisor',
    requestText: '', objective: 'revisar', mode: 'plan', engine: 'opencode', modelID: 'free-model', providerID: 'opencode',
    effort: 'default', costPolicy: 'free-only', costKind: 'free', paidApproved: false, status: 'working',
    targetKey: 'x', createdAt: 1, updatedAt: 1, ...patch,
  };
}

describe('runtime de especialistas com mocks', () => {
  it('Worker: enfileira start existente, lê resposta e arquiva no fechamento', async () => {
    const tasks = new Map<string, ReturnType<SpecialistWorkerManagerLike['task']>>();
    const manager: SpecialistWorkerManagerLike = {
      addTask(workerId, value) {
        const task = { id: 'task-1', workerId, project: String(value.project), state: 'starting', events: [] as Array<{ kind: string; text?: string; at?: number }> };
        tasks.set(task.id, task);
        return { id: task.id };
      },
      async enqueue(_workerId, kind, payload) {
        if (kind === 'start' || kind === 'prompt') {
          const task = tasks.get(String(payload.taskId));
          if (task) {
            task.state = 'idle';
            task.events.push({ kind: 'answer', text: 'FX_STATUS=OK\nResumo: worker ok', at: 1_000 });
          }
          return { ok: true, sessionId: 'sess-1', model: 'free-model', provider: 'opencode' };
        }
        return { ok: true };
      },
      updateTask(id, patch) {
        const task = tasks.get(id);
        if (task) Object.assign(task, patch, patch.state === 'working' ? { state: 'idle' } : {});
      },
      task: (id) => tasks.get(id),
      archiveTask: (id) => tasks.delete(id),
    };
    const runtime = createSpecialistRuntime({ workers: manager, now: () => 1_000, sleep: async () => undefined });
    const input = { profile: profile(), invocation: invocation({ pc: 'w1', pcName: 'SRV', paidApproved: false }), prompt: 'fazer', timeoutMs: 10_000 };
    const result = await runtime.execute(input);
    expect(result).toMatchObject({ answer: 'FX_STATUS=OK\nResumo: worker ok', targetKind: 'fx', workerId: 'w1', taskId: 'task-1' });
    await runtime.close?.({ ...input.invocation, ...result }, 'done');
    expect(tasks.size).toBe(0);
  });

  it('Codex local: usa thread existente, registra threadId cedo e devolve threadId', async () => {
    const calls: unknown[] = [];
    const targetCalls: unknown[] = [];
    const runtime = createSpecialistRuntime({
      codex: {
        async prompt(input) {
          calls.push(input);
          input.onThreadId?.('thread-codex');
          return { answer: 'FX_STATUS=OK\nResumo: codex ok', threadId: 'thread-codex' };
        },
      },
    });
    const inv = invocation({ engine: 'codex', modelID: 'gpt-test', costKind: 'codex-plan', costPolicy: 'codex-plan' });
    const result = await runtime.execute({
      profile: profile({ engine: 'codex', modelID: 'gpt-test', costPolicy: 'codex-plan' }),
      invocation: inv, prompt: 'revisar', timeoutMs: 1000,
      onTarget: (target) => { targetCalls.push(target); },
    });
    expect(calls[0]).toMatchObject({ directory: 'C:\\Projetos\\A', prompt: 'revisar', mode: 'plan', timeoutMs: 1000 });
    expect(targetCalls[0]).toMatchObject({ targetKind: 'local-codex', threadId: 'thread-codex' });
    expect(result).toMatchObject({ answer: 'FX_STATUS=OK\nResumo: codex ok', targetKind: 'local-codex', threadId: 'thread-codex' });
  });

  it('OpenCode local: cria sessão e aguarda a resposta completa, ignorando resposta parcial', async () => {
    const prompted: string[] = [];
    let calls = 0;
    const partial = { type: 'assistant', time: { created: 2_000 }, content: [{ type: 'text', text: 'FX_STATUS=OK\nResumo: parcial' }] };
    const complete = { type: 'assistant', finish: 'stop', time: { created: 2_000, completed: 2_100 }, content: [{ type: 'text', text: 'FX_STATUS=OK\nResumo: opencode ok' }] };
    const runtime = createSpecialistRuntime({
      opencode: {
        async createSession() { return { id: 'session-1' }; },
        async prompt(_sessionId, text) { prompted.push(text); },
        async messages() {
          calls += 1;
          return calls === 1 ? [partial] : [partial, complete];
        },
        async archiveSession() { /* mock */ },
        async sessionInfo() { return { cost: 0.02, tokens: { input: 12, output: 4 } }; },
      },
      now: () => 1_000,
      sleep: async () => undefined,
    });
    const result = await runtime.execute({ profile: profile(), invocation: invocation(), prompt: 'revisar', timeoutMs: 1000 });
    expect(prompted).toEqual(['revisar']);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(result).toMatchObject({
      answer: 'FX_STATUS=OK\nResumo: opencode ok', targetKind: 'local-opencode', sessionId: 'session-1',
      cost: 0.02, tokensIn: 12, tokensOut: 4,
    });
  });

  it('Worker: start recebido com resposta perdida solicita cancel e só encerra com estado terminal', async () => {
    const tasks = new Map<string, { id: string; workerId: string; project: string; state: string; events: Array<{ kind: string; text?: string; at?: number }> }>();
    const calls: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    let addCount = 0;
    let startCount = 0;
    const manager: SpecialistWorkerManagerLike = {
      addTask(workerId, value) {
        addCount += 1;
        const task = { id: 'task-lost', workerId, project: String(value.project), state: 'starting', events: [] };
        tasks.set(task.id, task);
        return { id: task.id };
      },
      async enqueue(_workerId, kind, payload) {
        calls.push({ kind, payload });
        const task = tasks.get(String(payload.taskId));
        if (kind === 'start') {
          startCount += 1;
          if (task) task.state = 'working';
          return { ok: false, error: 'O Worker não respondeu a tempo.' };
        }
        if (kind === 'cancel') {
          if (task) task.state = 'interrupted';
          return { ok: true };
        }
        return { ok: true };
      },
      updateTask(id, patch) {
        const task = tasks.get(id);
        if (task) Object.assign(task, patch);
      },
      task: (id) => tasks.get(id),
      archiveTask: (id) => tasks.delete(id),
    };
    const targets: unknown[] = [];
    const pending: unknown[] = [];
    const runtime = createSpecialistRuntime({ workers: manager, now: () => 1_000, sleep: async () => undefined });
    await expect(runtime.execute({
      profile: profile(),
      invocation: invocation({ pc: 'w1', pcName: 'SRV' }),
      prompt: 'fazer',
      timeoutMs: 10_000,
      onTarget: (target) => { targets.push(target); },
      onPending: (value) => { pending.push(value); },
    })).rejects.toThrow(/interrompida/i);
    expect(addCount).toBe(1);
    expect(startCount).toBe(1);
    expect(calls.filter((call) => call.kind === 'start')).toHaveLength(1);
    expect(calls.filter((call) => call.kind === 'cancel')[0]?.payload).toMatchObject({ taskId: 'task-lost' });
    expect(targets[0]).toMatchObject({ workerId: 'w1', taskId: 'task-lost' });
    expect(pending[0]).toMatchObject({ reason: expect.stringContaining('inconclusiva') });
  });

  it('Worker: enqueue ok:false por timeout e cancel offline mantêm pendência até confirmação terminal', async () => {
    const tasks = new Map<string, { id: string; workerId: string; project: string; state: string; events: Array<{ kind: string; text?: string; at?: number }> }>();
    const calls: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    let addCount = 0;
    const manager: SpecialistWorkerManagerLike = {
      addTask(workerId, value) {
        addCount += 1;
        const task = { id: 'task-offline', workerId, project: String(value.project), state: 'starting', events: [] };
        tasks.set(task.id, task);
        return { id: task.id };
      },
      async enqueue(_workerId, kind, payload) {
        calls.push({ kind, payload });
        if (kind === 'start') return { ok: false, error: 'O Worker não respondeu a tempo.' };
        if (kind === 'cancel') return { ok: false, error: 'FX Worker está desconectado.' };
        return { ok: true };
      },
      updateTask(id, patch) {
        const task = tasks.get(id);
        if (task) Object.assign(task, patch);
      },
      task: (id) => tasks.get(id),
      archiveTask: (id) => tasks.delete(id),
    };
    const pending: Array<{ reason?: string; cancelFailed?: boolean; interruptSupported?: boolean }> = [];
    const runtime = createSpecialistRuntime({ workers: manager, now: () => 1_000, sleep: async () => undefined });
    const execution = runtime.execute({
      profile: profile(),
      invocation: invocation({ pc: 'w1', pcName: 'SRV' }),
      prompt: 'fazer',
      timeoutMs: 10_000,
      onPending: (value) => { pending.push(value); },
    });
    let settled = false;
    execution.then(() => { settled = true; }, () => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    expect(addCount).toBe(1);
    expect(calls.filter((call) => call.kind === 'cancel').length).toBeGreaterThanOrEqual(1);
    expect(pending.some((item) => item.cancelFailed === true && item.interruptSupported === false && item.reason?.includes('desconectado'))).toBe(true);
    tasks.get('task-offline')!.state = 'interrupted';
    await expect(execution).rejects.toThrow(/interrompida/i);
    expect(addCount).toBe(1);
    expect(calls.filter((call) => call.kind === 'start')).toHaveLength(1);
  });

  it('Worker: resposta atrasada após execução remota inconclusiva/cancelada não vira sucesso', async () => {
    const tasks = new Map<string, { id: string; workerId: string; project: string; state: string; events: Array<{ kind: string; text?: string; at?: number }> }>();
    let cancelCount = 0;
    const manager: SpecialistWorkerManagerLike = {
      addTask(workerId, value) {
        const task = { id: 'task-late', workerId, project: String(value.project), state: 'starting', events: [] };
        tasks.set(task.id, task);
        return { id: task.id };
      },
      async enqueue(_workerId, kind, payload) {
        if (kind === 'start') {
          const task = tasks.get(String(payload.taskId));
          if (task) task.state = 'working';
          return { ok: false, error: 'O Worker não respondeu a tempo.' };
        }
        if (kind === 'cancel') {
          cancelCount += 1;
          // Aceita o cancelamento, mas o report terminal atrasa; o Worker pode concluir depois.
          return { ok: true };
        }
        return { ok: true };
      },
      updateTask(id, patch) {
        const task = tasks.get(id);
        if (task) Object.assign(task, patch);
      },
      task: (id) => tasks.get(id),
    };
    const runtime = createSpecialistRuntime({ workers: manager, now: () => 1_000, sleep: async () => undefined });
    const execution = runtime.execute({
      profile: profile(),
      invocation: invocation({ pc: 'w1', pcName: 'SRV' }),
      prompt: 'fazer',
      timeoutMs: 10_000,
    });
    let settled = false;
    execution.then(() => { settled = true; }, () => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    expect(cancelCount).toBeGreaterThanOrEqual(1);
    const task = tasks.get('task-late')!;
    task.events.push({ kind: 'answer', text: 'FX_STATUS=OK\\nResumo: atrasado', at: 1_000_050 });
    task.state = 'idle';
    await expect(execution).rejects.toThrow(/tardio|interrompida/i);
  });

  it('Worker: start sem resposta (promessa pendente) expira, solicita cancel e aguarda terminal', async () => {
    const tasks = new Map<string, { id: string; workerId: string; project: string; state: string; events: Array<{ kind: string; text?: string; at?: number }> }>();
    const calls: Array<{ kind: string; payload: Record<string, unknown> }> = [];
    const manager: SpecialistWorkerManagerLike = {
      addTask(workerId, value) {
        const task = { id: 'task-hung', workerId, project: String(value.project), state: 'starting', events: [] };
        tasks.set(task.id, task);
        return { id: task.id };
      },
      enqueue(_workerId, kind, payload) {
        calls.push({ kind, payload });
        if (kind === 'start') {
          const task = tasks.get(String(payload.taskId));
          if (task) task.state = 'working';
          return new Promise<Record<string, unknown>>(() => undefined);
        }
        if (kind === 'cancel') {
          const task = tasks.get(String(payload.taskId));
          if (task) task.state = 'interrupted';
          return Promise.resolve({ ok: true });
        }
        return Promise.resolve({ ok: true });
      },
      updateTask(id, patch) {
        const task = tasks.get(id);
        if (task) Object.assign(task, patch);
      },
      task: (id) => tasks.get(id),
    };
    const runtime = createSpecialistRuntime({ workers: manager, now: () => 1_000, sleep: async () => undefined });
    await expect(runtime.execute({
      profile: profile(),
      invocation: invocation({ pc: 'w1', pcName: 'SRV' }),
      prompt: 'fazer',
      timeoutMs: 10,
    })).rejects.toThrow(/interrompida/i);
    expect(calls.filter((call) => call.kind === 'start')).toHaveLength(1);
    expect(calls.filter((call) => call.kind === 'cancel')[0]?.payload).toMatchObject({ taskId: 'task-hung' });
  });

  it('Worker reutilizado: idle antigo não confirma o novo turno nem a resposta antiga vira resultado', async () => {
    const tasks = new Map<string, { id: string; workerId: string; project: string; state: string; sessionId?: string; events: Array<{ kind: string; text?: string; at?: number }> }>();
    const oldAnswer = { kind: 'answer', text: 'RESPOSTA ANTIGA', at: 500 };
    tasks.set('task-reuse', {
      id: 'task-reuse', workerId: 'w1', project: 'C:\\Projetos\\A', state: 'idle', sessionId: 'sess-reuse',
      events: [oldAnswer],
    });
    let promptCalls = 0;
    const manager: SpecialistWorkerManagerLike = {
      addTask() { throw new Error('não deveria criar tarefa no reuso'); },
      async enqueue(_workerId, kind, payload) {
        if (kind === 'prompt') {
          promptCalls += 1;
          // Worker recebeu o prompt, mas a resposta se perdeu e o estado antigo continua idle.
          return { ok: false, error: 'O Worker não respondeu a tempo.' };
        }
        if (kind === 'cancel') {
          return { ok: false, error: 'FX Worker está desconectado.' };
        }
        return { ok: true };
      },
      updateTask(id, patch) {
        const task = tasks.get(id);
        if (task) Object.assign(task, patch);
      },
      task: (id) => tasks.get(id),
    };
    const runtime = createSpecialistRuntime({ workers: manager, now: () => 1_000, sleep: async () => undefined });
    const previous = invocation({ id: 'sp_old', pc: 'w1', pcName: 'SRV', taskId: 'task-reuse', sessionId: 'sess-reuse', targetKind: 'fx', targetKey: 'fx:w1:task-reuse', status: 'done' });
    const current = invocation({ id: 'sp_new', pc: 'w1', pcName: 'SRV', taskId: 'task-reuse', sessionId: 'sess-reuse', targetKind: 'fx', targetKey: 'fx:w1:task-reuse' });
    const execution = runtime.execute({ profile: profile(), invocation: current, reuse: previous, prompt: 'novo turno', timeoutMs: 10_000 });
    let settled = false;
    execution.then(() => { settled = true; }, () => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    expect(promptCalls).toBe(1);
    const task = tasks.get('task-reuse')!;
    task.state = 'working';
    await new Promise((resolve) => setTimeout(resolve, 10));
    task.events.push({ kind: 'answer', text: 'RESPOSTA NOVA', at: 1_000_050 });
    task.state = 'idle';
    await expect(execution).rejects.toThrow(/tardio|interrompida/i);
    // O estado antigo nunca virou resultado; o teste de sucesso do novo turno está coberto abaixo.
    expect(promptCalls).toBe(1);
    expect(task.events[0]).toMatchObject({ text: 'RESPOSTA ANTIGA' });
  });

  it('Worker reutilizado: idle antigo com resposta antiga só resolve com resposta nova do turno', async () => {
    const tasks = new Map<string, { id: string; workerId: string; project: string; state: string; sessionId?: string; events: Array<{ kind: string; text?: string; at?: number }> }>();
    tasks.set('task-reuse-ok', {
      id: 'task-reuse-ok', workerId: 'w1', project: 'C:\\Projetos\\A', state: 'idle', sessionId: 'sess-ok',
      events: [{ kind: 'answer', text: 'ANTIGA!', at: 500 }],
    });
    let promptCalls = 0;
    let promptPayload: Record<string, unknown> | undefined;
    const manager: SpecialistWorkerManagerLike = {
      addTask() { throw new Error('não deveria criar tarefa no reuso'); },
      async enqueue(_workerId, kind, payload) {
        if (kind === 'prompt') {
          promptCalls += 1;
          promptPayload = payload;
          return { ok: true, sessionId: 'sess-ok' };
        }
        return { ok: true };
      },
      updateTask(id, patch) {
        const task = tasks.get(id);
        if (task) Object.assign(task, patch);
      },
      task: (id) => tasks.get(id),
    };
    const runtime = createSpecialistRuntime({ workers: manager, now: () => 1_000, sleep: async () => undefined });
    const previous = invocation({ id: 'sp_old_ok', pc: 'w1', pcName: 'SRV', taskId: 'task-reuse-ok', sessionId: 'sess-ok', targetKind: 'fx', targetKey: 'fx:w1:task-reuse-ok', status: 'done' });
    const current = invocation({ id: 'sp_new_ok', pc: 'w1', pcName: 'SRV', taskId: 'task-reuse-ok', sessionId: 'sess-ok', targetKind: 'fx', targetKey: 'fx:w1:task-reuse-ok' });
    const execution = runtime.execute({ profile: profile(), invocation: current, reuse: previous, prompt: 'novo turno', timeoutMs: 10_000 });
    let settled = false;
    execution.then(() => { settled = true; }, () => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    const task = tasks.get('task-reuse-ok')!;
    task.state = 'working';
    await new Promise((resolve) => setTimeout(resolve, 10));
    task.events.push({ kind: 'answer', text: 'NOVA!', at: 1_000_050 });
    task.state = 'idle';
    const result = await execution;
    expect(result.answer).toBe('NOVA!');
    expect(result.answer).not.toBe('ANTIGA');
    expect(promptCalls).toBe(1);
    expect(promptPayload).toMatchObject({ existingProject: true });
  });

  it('Worker reutilizado: resposta perdida com idle antigo e cancel offline mantém pendência até terminal novo', async () => {
    const tasks = new Map<string, { id: string; workerId: string; project: string; state: string; sessionId?: string; events: Array<{ kind: string; text?: string; at?: number }> }>();
    tasks.set('task-reuse-offline', {
      id: 'task-reuse-offline', workerId: 'w1', project: 'C:\\Projetos\\A', state: 'idle', sessionId: 'sess-off',
      events: [{ kind: 'answer', text: 'ANTIGA', at: 500 }],
    });
    let promptCalls = 0;
    let cancelPayload: Record<string, unknown> | undefined;
    const pending: Array<{ reason?: string; cancelFailed?: boolean; interruptSupported?: boolean }> = [];
    const manager: SpecialistWorkerManagerLike = {
      addTask() { throw new Error('não deveria criar tarefa no reuso'); },
      async enqueue(_workerId, kind, payload) {
        if (kind === 'prompt') {
          promptCalls += 1;
          return { ok: false, error: 'O Worker não respondeu a tempo.' };
        }
        if (kind === 'cancel') {
          cancelPayload = payload;
          return { ok: false, error: 'FX Worker está desconectado.' };
        }
        return { ok: true };
      },
      updateTask(id, patch) {
        const task = tasks.get(id);
        if (task) Object.assign(task, patch);
      },
      task: (id) => tasks.get(id),
    };
    const runtime = createSpecialistRuntime({ workers: manager, now: () => 1_000, sleep: async () => undefined });
    const previous = invocation({ id: 'sp_old_off', pc: 'w1', pcName: 'SRV', taskId: 'task-reuse-offline', sessionId: 'sess-off', targetKind: 'fx', targetKey: 'fx:w1:task-reuse-offline', status: 'done' });
    const current = invocation({ id: 'sp_new_off', pc: 'w1', pcName: 'SRV', taskId: 'task-reuse-offline', sessionId: 'sess-off', targetKind: 'fx', targetKey: 'fx:w1:task-reuse-offline' });
    const execution = runtime.execute({
      profile: profile(), invocation: current, reuse: previous, prompt: 'novo turno', timeoutMs: 10_000,
      onPending: (value) => { pending.push(value); },
    });
    let settled = false;
    execution.then(() => { settled = true; }, () => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    expect(promptCalls).toBe(1);
    expect(cancelPayload).toMatchObject({ taskId: 'task-reuse-offline', sessionId: 'sess-off' });
    expect(pending.some((item) => item.cancelFailed === true && item.reason?.includes('desconectado'))).toBe(true);
    const task = tasks.get('task-reuse-offline')!;
    expect(task.state).toBe('idle');
    task.state = 'interrupted';
    await expect(execution).rejects.toThrow(/interrompida/i);
    expect(promptCalls).toBe(1);
  });
});
