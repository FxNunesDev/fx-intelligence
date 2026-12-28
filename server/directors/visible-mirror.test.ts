import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { WorkerManager } from '../workers/manager';
import { DirectorStore } from './store';
import { mirrorDelegationsToVisibleAgentTasks } from './visible-mirror';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'fx-visible-mirror-'));
  roots.push(root);
  const workers = new WorkerManager(join(root, 'workers.json'));
  const hidden = workers.addTask('w1', {
    project: 'C:\\AppLoja', prompt: '[DELEGAÇÃO DA DIRETORIA — ORION]\n[FX:dlg_h_1]\nExecute',
    title: 'Diretoria: notas', state: 'idle', engine: 'opencode', agentName: 'Fernanda',
    archived: true, delegationOnly: true, sessionId: 'ses_nova',
  });
  const visible = workers.addTask('w1', {
    project: 'C:\\AppLoja', prompt: 'Pedido antigo', title: 'Notas antigas', state: 'idle',
    engine: 'opencode', agentName: 'Fernanda', sessionId: 'ses_antiga',
  });
  const directors = new DirectorStore(join(root, 'directors.json'));
  const created = directors.create({
    pc: 'w1', pcName: 'PC-REMOTO', name: 'ORION', engine: 'opencode', modelID: 'gpt-test', effort: 'medium',
    mode: 'build', directory: 'C:\\AppLoja', ref: { kind: 'fx', workerId: 'w1', taskId: 'director-task' },
  });
  if (!created.ok) throw new Error(created.error);
  const added = directors.addDelegation(created.director.id, {
    id: 'dlg_h_1', targetKind: 'fx', targetKey: 'fx:w1:hidden', targetName: 'Fernanda',
    project: 'C:\\AppLoja', projectName: 'AppLoja', workerId: 'w1', taskId: hidden.id,
    instruction: 'Enviar as notas 7150 e 7151', auto: true, mode: 'build',
  });
  if (!added.ok) throw new Error(added.error);
  directors.updateDelegation(created.director.id, 'dlg_h_1', { status: 'dispatching', startedAt: 1_000 });
  directors.updateDelegation(created.director.id, 'dlg_h_1', { status: 'working', taskId: hidden.id });
  directors.updateDelegation(created.director.id, 'dlg_h_1', {
    status: 'done', result: 'Resumo: notas 7150 e 7151 enviadas.', summary: 'notas enviadas', finishedAt: 2_000,
  });
  return { workers, hidden, visible, directors, directorId: created.director.id };
}

it('espelha execução oculta concluída na conversa visível do agente e aponta para a sessão mais recente', async () => {
  const fx = await setup();
  expect(mirrorDelegationsToVisibleAgentTasks({ directors: fx.directors, workers: fx.workers, now: 3_000 })).toBe(1);
  const target = fx.workers.task(fx.visible.id)!;
  expect(target.sessionId).toBe('ses_nova');
  const history = fx.workers.taskHistory(fx.visible.id);
  const user = history.filter((event) => event.kind === 'user').at(-1);
  expect(user?.text).toContain('[FX:dlg_h_1]');
  expect(user?.text).toContain('Enviar as notas 7150 e 7151');
  const answer = history.filter((event) => event.kind === 'answer').at(-1);
  expect(Buffer.from(answer!.text, 'base64').toString('utf8')).toBe('Resumo: notas 7150 e 7151 enviadas.');
  expect(fx.directors.get(fx.directorId)?.delegations[0]).toMatchObject({ mirroredToTaskId: fx.visible.id });
  // Idempotente: não duplica o turno nem volta a copiar.
  expect(mirrorDelegationsToVisibleAgentTasks({ directors: fx.directors, workers: fx.workers, now: 4_000 })).toBe(0);
  expect(fx.workers.taskHistory(fx.visible.id).filter((event) => event.kind === 'answer')).toHaveLength(1);
});

it('não espelha em tarefa de agente fixo nem duplica quando o marcador já está na conversa', async () => {
  const fx = await setup();
  expect(mirrorDelegationsToVisibleAgentTasks({
    directors: fx.directors, workers: fx.workers, now: 3_000,
    fixed: [{ direct: { kind: 'fx', workerId: 'w1', taskId: fx.visible.id } }],
  })).toBe(0);
  expect(fx.workers.task(fx.visible.id)!.sessionId).toBe('ses_antiga');
  expect(fx.directors.get(fx.directorId)?.delegations[0]?.mirroredToTaskId).toBeUndefined();
});

it('não mexe em conversa visível ativa no meio de um turno', async () => {
  const fx = await setup();
  fx.workers.updateTask(fx.visible.id, { state: 'working' });
  expect(mirrorDelegationsToVisibleAgentTasks({ directors: fx.directors, workers: fx.workers, now: 3_000 })).toBe(0);
});
