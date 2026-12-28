import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { FixedAgentStore } from './fixed-agents';

const roots: string[] = [];
async function makeFile() {
  const root = await mkdtemp(join(tmpdir(), 'fx-fixed-'));
  roots.push(root);
  return join(root, 'fixed-agents.json');
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('agentes fixos', () => {
  it('persiste identidade, sessão atual e totais acumulados entre renovações', async () => {
    const file = await makeFile();
    const store = new FixedAgentStore(file);
    const created = store.create({
      id: 'joao.lojaapp', name: 'João', look: 'm', pc: 'w1', project: 'C:\\LojaApp', directorId: 'd1',
      direct: { kind: 'fx', workerId: 'w1', taskId: 'task-1', sessionId: 'ses_1' },
    });
    expect(created).toMatchObject({ id: 'joao.lojaapp', name: 'João', direct: { kind: 'fx', taskId: 'task-1' } });
    const updated = store.update('joao.lojaapp', {
      direct: { kind: 'fx', workerId: 'w1', taskId: 'task-2', sessionId: 'ses_2' },
      carriedCost: 1.25, carriedTokensIn: 1000, carriedTokensOut: 200,
      lastRenewal: { at: 123, oldRef: { kind: 'fx', workerId: 'w1', taskId: 'task-1' },
        newRef: { kind: 'fx', workerId: 'w1', taskId: 'task-2' }, summary: 'Resumo', oldCost: 1.25, oldTokensIn: 1000, oldTokensOut: 200 },
    });
    expect(updated).toMatchObject({ direct: { taskId: 'task-2' }, carriedCost: 1.25, lastRenewal: { oldCost: 1.25 } });
    const reloaded = new FixedAgentStore(file).get('joao.lojaapp');
    expect(reloaded).toMatchObject({ direct: { taskId: 'task-2', sessionId: 'ses_2' }, carriedTokensIn: 1000, carriedTokensOut: 200 });
  });
});
