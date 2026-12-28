import { describe, expect, it } from 'vitest';
import type { WorkerManager } from './manager';
import { startWorkerCascade } from './cascade';

function fakeManager(input: { version: string; active?: boolean; updateResult?: Record<string, unknown> }) {
  const calls: string[] = [];
  const manager = {
    latestVersion: () => '1.1.50',
    list: () => [{
      id: 'w1', nodeId: 'n1', name: 'SRV', address: '100.64.0.1', os: 'Windows',
      version: input.version, status: 'online', lastSeen: Date.now(), currentTasks: [],
    }],
    tasksFor: () => input.active ? [{ id: 't1', workerId: 'w1', state: 'working' }] : [],
    update: async (workerId: string) => {
      calls.push(workerId);
      return input.updateResult ?? { ok: true, scheduled: true, version: '1.1.50' };
    },
  } as unknown as WorkerManager;
  return { manager, calls };
}

describe('atualização em cascata dos Workers', () => {
  it('atualiza Worker online com versão atrasada e ocioso', async () => {
    const { manager, calls } = fakeManager({ version: '1.1.48' });
    const cascade = startWorkerCascade({ manager, payload: () => ({ version: '1.1.50', files: {} }), initialDelayMs: 60_000, intervalMs: 60_000 });
    try {
      await cascade.tick();
      expect(calls).toEqual(['w1']);
    } finally {
      cascade.stop();
    }
  });

  it('tenta atualizar Worker ativo (o Worker adia se houver sessão real) e não repete quando já está na versão', async () => {
    const active = fakeManager({ version: '1.1.48', updateResult: { ok: false, error: 'Há uma sessão FX ativa; a atualização foi adiada.' } });
    const cascadeActive = startWorkerCascade({ manager: active.manager, payload: () => ({}), initialDelayMs: 60_000, intervalMs: 60_000 });
    try { await cascadeActive.tick(); } finally { cascadeActive.stop(); }
    expect(active.calls).toEqual(['w1']);

    const same = fakeManager({ version: '1.1.50' });
    const cascadeSame = startWorkerCascade({ manager: same.manager, payload: () => ({}), initialDelayMs: 60_000, intervalMs: 60_000 });
    try { await cascadeSame.tick(); } finally { cascadeSame.stop(); }
    expect(same.calls).toEqual([]);
  });
});
