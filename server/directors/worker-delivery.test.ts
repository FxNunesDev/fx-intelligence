import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkerManager } from '../workers/manager';
import { reusableAgentTaskForTarget, watchWorkerDelegation } from './worker-delivery';

afterEach(() => { vi.useRealTimers(); });

function fakeWorkers(task: Record<string, unknown>): WorkerManager {
  return {
    task: () => task,
    taskHistory: () => Array.isArray(task.events) ? task.events as never[] : [],
  } as unknown as WorkerManager;
}

it('reutiliza a tarefa visível existente do agente escolhido como alvo', () => {
  const task = { id: 't1', workerId: 'srv', archived: false } as never;
  const workers = { task: (id: string) => id === 't1' ? task : undefined };
  expect(reusableAgentTaskForTarget(workers as never, { workerId: 'srv', taskId: 't1' })).toBe(task);
  expect(reusableAgentTaskForTarget(workers as never, { workerId: 'outro', taskId: 't1' })).toBeUndefined();
  const archived = { id: 't2', workerId: 'srv', archived: true } as never;
  expect(reusableAgentTaskForTarget({ task: () => archived } as never, { workerId: 'srv', taskId: 't2' })).toBeUndefined();
});

describe('watcher de delegação no Worker', () => {
  it('interrupção por reinício do painel vira stalled, nunca failed', async () => {
    vi.useFakeTimers();
    const patches: Array<Record<string, unknown>> = [];
    const workers = fakeWorkers({
      id: 't1', workerId: 'srv', state: 'interrupted',
      error: 'FX reiniciado; confirme antes de retomar.', events: [],
    });
    const running = watchWorkerDelegation(workers, {
      workerId: 'srv', taskId: 't1', delegationId: 'dlg_h_restart', startedAt: Date.now() - 1000, priorAnswerCount: 0,
      update: (patch) => { patches.push(patch); },
    });
    await vi.advanceTimersByTimeAsync(800);
    await running;
    expect(patches.some((patch) => patch.status === 'failed')).toBe(false);
    expect(patches.at(-1)).toMatchObject({ stalledAt: expect.any(Number), stallReason: expect.stringContaining('reiniciado') });
  });

  it('resposta final sem FX_STATUS reconhecido fica stalled (não failed)', async () => {
    vi.useFakeTimers();
    const patches: Array<Record<string, unknown>> = [];
    const now = Date.now();
    const workers = fakeWorkers({
      id: 't2', workerId: 'srv', state: 'idle',
      events: [
        { at: now - 1000, kind: 'user', text: '[FX:dlg_h_unclear]\nExecute' },
        { at: now, kind: 'answer', text: Buffer.from('Resumo: sem status.').toString('base64') },
      ],
    });
    const running = watchWorkerDelegation(workers, {
      workerId: 'srv', taskId: 't2', delegationId: 'dlg_h_unclear', startedAt: now - 1500, priorAnswerCount: 0,
      update: (patch) => { patches.push(patch); },
    });
    await vi.advanceTimersByTimeAsync(800);
    await running;
    expect(patches.some((patch) => patch.status === 'failed')).toBe(false);
    expect(patches.at(-1)).toMatchObject({ stalledAt: expect.any(Number), stallReason: expect.any(String) });
  });

  it('resposta confirmada com CONCLUIDO conclui com resultStatus ok', async () => {
    vi.useFakeTimers();
    const patches: Array<Record<string, unknown>> = [];
    const now = Date.now();
    const workers = fakeWorkers({
      id: 't3', workerId: 'srv', state: 'idle', sessionId: 'ses-1',
      events: [
        { at: now - 1000, kind: 'user', text: '[FX:dlg_h_ok]\nExecute' },
        { at: now, kind: 'answer', text: Buffer.from('FX_STATUS=CONCLUIDO\nResumo: feito.').toString('base64') },
      ],
    });
    const running = watchWorkerDelegation(workers, {
      workerId: 'srv', taskId: 't3', delegationId: 'dlg_h_ok', startedAt: now - 1500, priorAnswerCount: 0,
      update: (patch) => { patches.push(patch); },
    });
    await vi.advanceTimersByTimeAsync(800);
    await running;
    expect(patches.at(-1)).toMatchObject({ status: 'done', resultStatus: 'ok', sessionId: 'ses-1' });
  });
});
