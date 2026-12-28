import { describe, expect, it } from 'vitest';
import { directorExecutionKey } from '../../shared/director-cooperation';
import { completeCooperation, requestCooperation, validateCooperation, type CooperationDeps } from './cooperation';
import { DirectorInbox } from './inbox';
import { applyInboxCommand } from './inbox-commands';
import { DirectorStore } from './store';

function setup() {
  const directors = new DirectorStore();
  const base = { engine: 'codex', modelID: 'gpt-test', effort: 'medium', mode: 'plan', directory: 'C:\\Projetos\\A' };
  for (const pc of ['a', 'b']) {
    const result = directors.create({ ...base, pc, pcName: pc, name: pc.toUpperCase(),
      ref: { kind: 'fx', workerId: pc, taskId: 'task-' + pc } });
    if (!result.ok) throw new Error(result.error);
  }
  const inbox = new DirectorInbox('');
  const deps: CooperationDeps = {
    directors, inbox,
    resolveProject: () => ({ status: 'resolved', matchedBy: 'projectId', integrationMode: 'catalog',
      projectId: 'prj_a', projectName: 'Projeto A', directorId: 'a', computerId: 'b', computerOnline: true,
      locationId: 'loc_a', path: 'C:\\Projetos\\A',
      location: { locationId: 'loc_a', computerId: 'b', path: 'C:\\Projetos\\A', role: 'primary', authorized: true, confirmed: true, forwardable: true },
      project: { projectId: 'prj_a', projectName: 'Projeto A', kind: 'project', status: 'active', confirmed: true, originComputerId: 'b', locations: [], authorizedLocations: [], unauthorizedLocations: [], automationCount: 0 },
    }),
    modelCost: async () => 'codex-plan',
  };
  const body = { key: 'coop_test_12345678', sourceId: 'a', targetId: 'b', projectId: 'prj_a',
    text: 'Confira o planejamento', actor: 'Fábio', authorized: true, costApproved: true,
    modelKey: directorExecutionKey(directors.get('b')!),
  };
  return { deps, directors, inbox, body };
}

describe('Cooperação de diretores', () => {
  it('exige autorização de custo, projeto e modelo, e não duplica a fila', async () => {
    const { deps, inbox, body } = setup();
    expect((await requestCooperation(deps, { ...body, costApproved: false })).ok).toBe(false);
    expect((await requestCooperation(deps, { ...body, targetId: 'a' })).ok).toBe(false);
    expect((await requestCooperation(deps, body)).ok).toBe(true);
    expect((await requestCooperation(deps, body)).ok).toBe(true);
    expect(inbox.list('b')).toHaveLength(1);
    expect(await validateCooperation(deps, 'b', inbox.list('b')[0])).toBe(true);
  });

  it('bloqueia mudança de modelo e preço desconhecido', async () => {
    const { deps, directors, inbox, body } = setup();
    expect((await requestCooperation({ ...deps, modelCost: async () => 'unknown' }, body)).ok).toBe(false);
    await requestCooperation(deps, body);
    directors.update('b', { modelID: 'outro' });
    expect(await validateCooperation(deps, 'b', inbox.list('b')[0])).toBe(false);
  });

  it('registra o retorno nas duas threads sem autorizar reenvio após despacho', async () => {
    const { deps, directors, inbox, body } = setup();
    await requestCooperation(deps, body);
    expect(applyInboxCommand(inbox, directors, 'b', { action: 'claim', key: body.key })).toBe(true);
    const item = inbox.list('b')[0];
    inbox.put('b', { ...item, dispatchStarted: true });
    expect(completeCooperation(deps, 'b', body.key, 'Resultado revisado')).toBe(true);
    expect(inbox.list('b')).toHaveLength(0);
    expect(directors.get('a')!.thread.at(-1)).toMatchObject({ kind: 'return', author: 'B' });
    expect(directors.get('b')!.thread.at(-1)).toMatchObject({ kind: 'return', author: 'B' });
    expect((await requestCooperation(deps, body)).ok).toBe(false);
  });
});
