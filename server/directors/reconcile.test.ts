import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { reconcileDelegations, type ReconcileTask, type ReconcileWorkers } from './reconcile';
import { DirectorStore } from './store';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function makeStore() {
  const root = await mkdtemp(join(tmpdir(), 'fx-reconcile-'));
  roots.push(root);
  const store = new DirectorStore(join(root, 'directors.json'));
  const created = store.create({
    pc: 'srv', pcName: 'SRV', name: 'ORION', engine: 'claude', modelID: 'sonnet', effort: 'medium', mode: 'plan',
    directory: 'C:\\Projetos', ref: { kind: 'fx', workerId: 'srv', taskId: 'director-task' },
  });
  if (!created.ok) throw new Error(created.error);
  return { store, directorId: created.director.id };
}

function addActiveDelegation(store: DirectorStore, directorId: string, id: string, taskId?: string) {
  const added = store.addDelegation(directorId, {
    id, targetKind: 'fx', targetKey: 'fx:srv:task', targetName: 'Agente', project: 'C:\\Projetos', projectName: 'Projetos',
    workerId: 'srv', instruction: 'Executar', auto: true, mode: 'build', ...(taskId ? { taskId } : {}),
  });
  if (!added.ok) throw new Error(added.error);
  store.updateDelegation(directorId, id, { status: 'dispatching', startedAt: Date.now() - 1000 });
}

function fakeWorkers(tasks: ReconcileTask[]): ReconcileWorkers {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return {
    task: (id) => byId.get(id),
    allTasksFor: (workerId) => tasks.filter((task) => task.workerId === workerId),
  };
}

const answer = (text: string, at = Date.now()) => Buffer.from(text, 'utf8').toString('base64');

describe('reconciliador de delegações do servidor', () => {
  it('marca como concluída com status alternativo (CONCLUIDO) e marcador [FX:id]', async () => {
    const { store, directorId } = await makeStore();
    addActiveDelegation(store, directorId, 'dlg_h_ok', 't1');
    const now = Date.now();
    const task: ReconcileTask = {
      id: 't1', workerId: 'srv', state: 'idle', updatedAt: now, delegationOnly: true,
      events: [
        { at: now - 500, kind: 'user', text: '[FX:dlg_h_ok]\nExecute' },
        { at: now, kind: 'answer', text: answer('**Modelo usado:** DeepSeek\n\nFX_STATUS=CONCLUIDO\n\n**Resumo:** feito') },
      ],
    };
    expect(reconcileDelegations({ directors: store, workers: fakeWorkers([task]), now })).toBeGreaterThan(0);
    expect(store.get(directorId)?.delegations.find((d) => d.id === 'dlg_h_ok')).toMatchObject({
      status: 'done', result: expect.stringContaining('**Resumo:** feito'),
    });
  });

  it('não falha tarefa ociosa sem retorno: fica stalled (não terminal)', async () => {
    const { store, directorId } = await makeStore();
    addActiveDelegation(store, directorId, 'dlg_h_idle', 't2');
    const now = Date.now();
    const task: ReconcileTask = { id: 't2', workerId: 'srv', state: 'idle', updatedAt: now, events: [] };
    reconcileDelegations({ directors: store, workers: fakeWorkers([task]), now });
    const d = store.get(directorId)?.delegations.find((item) => item.id === 'dlg_h_idle');
    expect(d).toMatchObject({ status: 'working' });
    expect(d?.stalledAt).toBe(now);
    expect(d?.error).toBeUndefined();
  });

  it('painel reiniciado no meio do turno não vira falha', async () => {
    const { store, directorId } = await makeStore();
    addActiveDelegation(store, directorId, 'dlg_h_restart', 't3');
    const now = Date.now();
    const task: ReconcileTask = {
      id: 't3', workerId: 'srv', state: 'interrupted', error: 'FX reiniciado; confirme antes de retomar.', updatedAt: now, events: [],
    };
    reconcileDelegations({ directors: store, workers: fakeWorkers([task]), now });
    expect(store.get(directorId)?.delegations.find((item) => item.id === 'dlg_h_restart')).toMatchObject({ status: 'working' });
  });

  it('repara falha antiga por timeout local quando a tarefa terminou com resposta válida', async () => {
    const { store, directorId } = await makeStore();
    addActiveDelegation(store, directorId, 'dlg_h_repair', 't4');
    store.updateDelegation(directorId, 'dlg_h_repair', { status: 'sent' });
    store.updateDelegation(directorId, 'dlg_h_repair', { status: 'working' });
    store.updateDelegation(directorId, 'dlg_h_repair', {
      status: 'failed', error: 'Ferramenta: shell - Wait-Process -Timeout 570', failureKind: 'timeout', finishedAt: Date.now() - 2000,
    });
    const now = Date.now();
    const task: ReconcileTask = {
      id: 't4', workerId: 'srv', state: 'idle', updatedAt: now, delegationOnly: true,
      events: [{ at: now, kind: 'answer', text: answer('FX_STATUS=OK\nResumo: notas enviadas.') }],
    };
    reconcileDelegations({ directors: store, workers: fakeWorkers([task]), now });
    expect(store.get(directorId)?.delegations.find((item) => item.id === 'dlg_h_repair')).toMatchObject({
      status: 'done', result: expect.stringContaining('notas enviadas'),
    });
  });

  it('vincula pelo marcador [FX:id] quando o taskId persistido está errado e conclui pelo answer', async () => {
    const { store, directorId } = await makeStore();
    addActiveDelegation(store, directorId, 'dlg_h_marker', 'old-task');
    const now = Date.now();
    const task: ReconcileTask = {
      id: 'new-task', workerId: 'srv', state: 'working', updatedAt: now, delegationOnly: true,
      events: [{ at: now - 1000, kind: 'user', text: '[FX:dlg_h_marker]\nExecute' }],
    };
    reconcileDelegations({ directors: store, workers: fakeWorkers([task]), now });
    expect(store.get(directorId)?.delegations.find((item) => item.id === 'dlg_h_marker')).toMatchObject({
      status: 'working', taskId: 'new-task',
    });
    task.state = 'idle';
    task.events.push({ at: now, kind: 'answer', text: answer('FX_STATUS=OK\nResumo: concluído.') });
    reconcileDelegations({ directors: store, workers: fakeWorkers([task]), now: now + 10 });
    expect(store.get(directorId)?.delegations.find((item) => item.id === 'dlg_h_marker')).toMatchObject({
      status: 'done', result: expect.stringContaining('concluído'),
    });
  });

  it('delegação já working recebe stalledAt quando a tarefa é interrompida por reinício', async () => {
    const { store, directorId } = await makeStore();
    addActiveDelegation(store, directorId, 'dlg_h_already_working', 't5b');
    store.updateDelegation(directorId, 'dlg_h_already_working', { status: 'sent' });
    store.updateDelegation(directorId, 'dlg_h_already_working', { status: 'working' });
    const now = Date.now();
    const task: ReconcileTask = {
      id: 't5b', workerId: 'srv', state: 'interrupted', error: 'FX reiniciado; confirme antes de retomar.', updatedAt: now, events: [],
    };
    expect(reconcileDelegations({ directors: store, workers: fakeWorkers([task]), now })).toBeGreaterThan(0);
    expect(store.get(directorId)?.delegations.find((item) => item.id === 'dlg_h_already_working')).toMatchObject({
      status: 'working', stalledAt: now, stallReason: expect.stringContaining('reiniciado'),
    });
  });

  it('repara falha por reinício do painel mesmo depois do watcher ter marcado failed', async () => {
    const { store, directorId } = await makeStore();
    addActiveDelegation(store, directorId, 'dlg_h_restart_failed', 't5');
    store.updateDelegation(directorId, 'dlg_h_restart_failed', { status: 'sent' });
    store.updateDelegation(directorId, 'dlg_h_restart_failed', { status: 'working' });
    store.updateDelegation(directorId, 'dlg_h_restart_failed', {
      status: 'failed', error: 'FX reiniciado; confirme antes de retomar para evitar duplicar chamadas.', finishedAt: Date.now() - 1000,
    });
    const now = Date.now();
    const task: ReconcileTask = {
      id: 't5', workerId: 'srv', state: 'interrupted', error: 'FX reiniciado; confirme antes de retomar.', updatedAt: now, events: [],
    };
    reconcileDelegations({ directors: store, workers: fakeWorkers([task]), now });
    expect(store.get(directorId)?.delegations.find((item) => item.id === 'dlg_h_restart_failed')).toMatchObject({
      status: 'working', stalledAt: expect.any(Number), stallReason: expect.stringContaining('reiniciado'),
    });
  });

  it('não atribui answer posterior a outro marcador [FX:outra] à delegação antiga', async () => {
    const { store, directorId } = await makeStore();
    addActiveDelegation(store, directorId, 'dlg_h_old', 't6');
    const now = Date.now();
    const task: ReconcileTask = {
      id: 't6', workerId: 'srv', state: 'idle', updatedAt: now, delegationOnly: true,
      events: [
        { at: now - 3000, kind: 'user', text: '[FX:dlg_h_old]\nPrimeira' },
        { at: now - 2000, kind: 'user', text: '[FX:dlg_h_other]\nOutra delegação' },
        { at: now - 1000, kind: 'answer', text: answer('FX_STATUS=OK\nResumo: resposta da outra.') },
      ],
    };
    reconcileDelegations({ directors: store, workers: fakeWorkers([task]), now });
    const d = store.get(directorId)?.delegations.find((item) => item.id === 'dlg_h_old');
    expect(d).toMatchObject({ status: 'working', stalledAt: now });
    expect(d?.result).toBeUndefined();
  });

  it('retorno sem status reconhecido fica stalled (não failed) e sucesso persiste resultStatus/resultAt', async () => {
    const { store, directorId } = await makeStore();
    addActiveDelegation(store, directorId, 'dlg_h_unclear', 't7');
    const now = Date.now();
    const task: ReconcileTask = {
      id: 't7', workerId: 'srv', state: 'idle', updatedAt: now, delegationOnly: true,
      events: [
        { at: now - 1000, kind: 'user', text: '[FX:dlg_h_unclear]\nExecute' },
        { at: now, kind: 'answer', text: answer('Resumo: terminei sem a linha de status.') },
      ],
    };
    reconcileDelegations({ directors: store, workers: fakeWorkers([task]), now });
    expect(store.get(directorId)?.delegations.find((item) => item.id === 'dlg_h_unclear')).toMatchObject({
      status: 'working', stalledAt: now, stallReason: expect.any(String),
    });
    task.events[1] = { at: now + 10, kind: 'answer', text: answer('FX_STATUS=OK\nResumo: agora confirmado.') };
    reconcileDelegations({ directors: store, workers: fakeWorkers([task]), now: now + 20 });
    expect(store.get(directorId)?.delegations.find((item) => item.id === 'dlg_h_unclear')).toMatchObject({
      status: 'done', resultStatus: 'ok', resultAt: now + 10,
    });
  });
});
