import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { startHandoffRunner, type HandoffTarget } from './handoff-runner';
import { DirectorInbox } from './inbox';
import { DirectorStore } from './store';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

it('dispatchNow reserva e despacha uma proposta pelo servidor, sem reenviar nem duplicar', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fx-handoff-command-'));
  roots.push(root);
  const store = new DirectorStore(join(root, 'directors.json'));
  const created = store.create({
    pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS', engine: 'codex', modelID: 'gpt-test', effort: 'medium', mode: 'plan',
    directory: root, ref: { kind: 'local-codex', threadId: 'director-thread', directory: root },
  });
  if (!created.ok) throw new Error(created.error);
  const added = store.addDelegation('local', {
    id: 'dlg_h_cmd', targetKind: 'local-codex', targetKey: 'local-codex:agent', targetName: 'Agente',
    project: root, projectName: 'Projeto', instruction: 'Execute', auto: true, mode: 'build',
  });
  if (!added.ok) throw new Error(added.error);
  const target: HandoffTarget = {
    key: 'local-codex:agent', targetKind: 'local-codex', targetName: 'Agente', project: root, projectName: 'Projeto', status: 'idle',
  };
  const dispatch = vi.fn(async ({ update }: { update: (patch: Record<string, unknown>) => void }) => {
    update({ status: 'working' });
    return { result: 'FX_STATUS=OK\nResumo: feito.' };
  });
  const stop = startHandoffRunner({
    inbox: new DirectorInbox(''), directors: store, roster: () => [target], dispatch,
    execute: async () => 'ok', warn: () => {},
  });
  try {
    expect(await stop.dispatchNow('local', 'dlg_h_cmd')).toEqual({ ok: true });
    await vi.waitFor(() => expect(store.get('local')?.delegations[0]?.status).toBe('done'), { timeout: 4_000 });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(await stop.dispatchNow('local', 'dlg_h_cmd')).toEqual({ ok: false, error: 'A delegação não está aguardando envio.' });
    expect(dispatch).toHaveBeenCalledTimes(1);
  } finally { stop(); }
});

it('dispatchNow recusa alvo ocupado sem alterar a proposta', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fx-handoff-command-'));
  roots.push(root);
  const store = new DirectorStore(join(root, 'directors.json'));
  const created = store.create({
    pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS', engine: 'codex', modelID: 'gpt-test', effort: 'medium', mode: 'plan',
    directory: root, ref: { kind: 'local-codex', threadId: 'director-thread', directory: root },
  });
  if (!created.ok) throw new Error(created.error);
  store.addDelegation('local', {
    id: 'dlg_h_busy', targetKind: 'local-codex', targetKey: 'local-codex:agent', targetName: 'Agente',
    project: root, projectName: 'Projeto', instruction: 'Execute', auto: true, mode: 'build',
  });
  const target: HandoffTarget = {
    key: 'local-codex:agent', targetKind: 'local-codex', targetName: 'Agente', project: root, projectName: 'Projeto', status: 'working',
  };
  const dispatch = vi.fn();
  const stop = startHandoffRunner({ inbox: new DirectorInbox(''), directors: store, roster: () => [target], dispatch, execute: async () => '', warn: () => {} });
  try {
    expect(await stop.dispatchNow('local', 'dlg_h_busy')).toEqual({ ok: false, error: 'O agente de destino está ocupado neste momento.' });
    expect(dispatch).not.toHaveBeenCalled();
    expect(store.get('local')?.delegations[0]?.status).toBe('proposed');
  } finally { stop(); }
});
