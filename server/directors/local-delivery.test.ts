import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { observeOpenCodeSession, reconcileLocalDelegations, type LocalDelegationObserver } from './local-delivery';
import { DirectorStore } from './store';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function makeStore() {
  const root = await mkdtemp(join(tmpdir(), 'fx-local-dlv-'));
  roots.push(root);
  const store = new DirectorStore(join(root, 'directors.json'));
  const created = store.create({
    pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS', engine: 'codex', modelID: 'gpt-test', effort: 'medium', mode: 'plan',
    directory: 'C:\\Projetos', ref: { kind: 'local-codex', threadId: 'director-thread', directory: 'C:\\Projetos' },
  });
  if (!created.ok) throw new Error(created.error);
  return { store, directorId: created.director.id };
}

function addLocalDelegation(store: DirectorStore, directorId: string, id: string, targetKind: 'local-opencode' | 'local-codex') {
  const added = store.addDelegation(directorId, {
    id, targetKind, targetKey: `${targetKind}:agente`, targetName: 'Agente', project: 'C:\\Projetos', projectName: 'Projetos',
    instruction: 'Executar', auto: true, mode: 'build', ...(targetKind === 'local-opencode' ? { sessionId: 'ses-local' } : { threadId: 'thread-local' }),
  });
  if (!added.ok) throw new Error(added.error);
  store.updateDelegation(directorId, id, { status: 'dispatching', startedAt: 1_000 });
  store.updateDelegation(directorId, id, { status: 'working', startedAt: 1_000 });
}

describe('observação e reconciliação de delegações locais', () => {
  it('OpenCode concluído com status alternativo vira done com resultado canônico', async () => {
    const port = {
      messages: async () => [
        { type: 'assistant', time: { created: 2_000, completed: 2_100 }, content: [{ type: 'text', text: 'FX_STATUS=SUCESSO\nResumo: revisado.' }] },
      ],
      activeIds: async () => [],
    };
    const obs = await observeOpenCodeSession(port, 'ses-local', 1_000);
    expect(obs).toMatchObject({ state: 'done', result: 'Resumo: revisado.', summary: 'Resumo: revisado.' });
  });

  it('OpenCode ainda ativo fica working; ocioso sem texto fica stalled (nunca failed)', async () => {
    const rows = [{ type: 'assistant', time: { created: 500, completed: 600 }, content: [{ type: 'text', text: 'antiga' }] }];
    const active = await observeOpenCodeSession({ messages: async () => rows, activeIds: async () => ['ses-local'] }, 'ses-local', 1_000);
    expect(active).toEqual({ state: 'working', sessionId: 'ses-local' });
    const idle = await observeOpenCodeSession({ messages: async () => rows, activeIds: async () => [] }, 'ses-local', 1_000);
    expect(idle).toMatchObject({ state: 'stalled', error: expect.stringContaining('ociosa') });
  });

  it('OpenCode com erro explícito vira failed', async () => {
    const rows = [{ type: 'assistant', error: { message: 'modelo sem cota' }, time: { created: 2_000, completed: 2_000 } }];
    const obs = await observeOpenCodeSession({ messages: async () => rows as never[], activeIds: async () => [] }, 'ses-local', 1_000);
    expect(obs).toMatchObject({ state: 'failed', error: 'modelo sem cota' });
  });

  it('reconciliar sessão ociosa sem retorno mantém working+stalled e não marca failed', async () => {
    const { store, directorId } = await makeStore();
    addLocalDelegation(store, directorId, 'dlg_h_oc_idle', 'local-opencode');
    const local: LocalDelegationObserver = {
      opencode: async () => ({ state: 'stalled', error: 'Sessão do OpenCode ociosa sem retorno desta delegação.', sessionId: 'ses-local' }),
    };
    expect(await reconcileLocalDelegations({ directors: store, local, now: 5_000 })).toBeGreaterThan(0);
    const d = store.get(directorId)?.delegations.find((item) => item.id === 'dlg_h_oc_idle');
    expect(d).toMatchObject({ status: 'working', stalledAt: 5_000, stallReason: expect.stringContaining('ociosa') });
    expect(d?.resultStatus).toBeUndefined();
    expect(d?.error).toBeUndefined();
  });

  it('reconciliar OpenCode concluído grava done e resultado uma única vez', async () => {
    const { store, directorId } = await makeStore();
    addLocalDelegation(store, directorId, 'dlg_h_oc_done', 'local-opencode');
    const local: LocalDelegationObserver = {
      opencode: async () => ({
        state: 'done', result: 'Resumo: pronto.', summary: 'Resumo: pronto.', at: 4_000, sessionId: 'ses-local',
      }),
    };
    expect(await reconcileLocalDelegations({ directors: store, local, now: 5_000 })).toBeGreaterThan(0);
    expect(store.get(directorId)?.delegations.find((item) => item.id === 'dlg_h_oc_done')).toMatchObject({
      status: 'done', result: 'Resumo: pronto.', resultStatus: 'ok', resultAt: 4_000, finishedAt: 4_000,
    });
    expect(await reconcileLocalDelegations({ directors: store, local, now: 6_000 })).toBe(0);
  });

  it('reconciliar Codex vivo continua working; conclusão posterior fecha', async () => {
    const { store, directorId } = await makeStore();
    addLocalDelegation(store, directorId, 'dlg_h_codex', 'local-codex');
    let state: 'working' | 'done' = 'working';
    const local: LocalDelegationObserver = {
      codex: async () => state === 'working'
        ? { state: 'working', sessionId: 'thread-local' }
        : { state: 'done', result: 'Resumo: feito.', summary: 'Resumo: feito.', at: 8_000 },
    };
    await reconcileLocalDelegations({ directors: store, local, now: 5_000 });
    expect(store.get(directorId)?.delegations.find((item) => item.id === 'dlg_h_codex')).toMatchObject({ status: 'working' });
    state = 'done';
    await reconcileLocalDelegations({ directors: store, local, now: 9_000 });
    expect(store.get(directorId)?.delegations.find((item) => item.id === 'dlg_h_codex')).toMatchObject({
      status: 'done', result: 'Resumo: feito.', resultStatus: 'ok',
    });
  });

  it('delegação legada fora de dlg_h_ não é reconciliada pelo servidor', async () => {
    const { store, directorId } = await makeStore();
    addLocalDelegation(store, directorId, 'dlg_legado', 'local-opencode');
    const local: LocalDelegationObserver = {
      opencode: async () => ({ state: 'done', result: 'não deveria aplicar', summary: 'x', at: 1 }),
    };
    expect(await reconcileLocalDelegations({ directors: store, local, now: 2_000 })).toBe(0);
    expect(store.get(directorId)?.delegations.find((item) => item.id === 'dlg_legado')).toMatchObject({ status: 'working' });
  });
});
