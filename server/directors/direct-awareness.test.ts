import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { DirectorStore } from './store';
import { DirectAwareness, directConversationContext } from './direct-awareness';
import { WorkerManager } from '../workers/manager';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

it('informa o diretor correto após conclusão direta, sem executar outra tarefa ou duplicar o retorno', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fx-awareness-')); roots.push(root);
  const file = join(root, 'directors.json');
  const directors = new DirectorStore(file);
  const created = directors.create({ pc: 'srv', pcName: 'SRV', name: 'Orion', engine: 'codex',
    modelID: 'gpt-test', effort: 'medium', mode: 'plan', directory: 'C:\\Projetos',
    ref: { kind: 'fx', workerId: 'srv', taskId: 'director-task' } });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error(created.error);
  const awareness = new DirectAwareness(directors, pc => pc === 'srv' ? created.director.id : undefined);
  expect(awareness.owner('other', 'P')).toBeUndefined();
  const id = awareness.owner('srv', 'P')!;
  const request = { directorId: id, trace: 'turn-1', project: 'P', agent: 'Fábio' };
  expect(awareness.notice({ ...request, phase: 'requested', text: 'Conferir o projeto' })).toBe(true);
  const workers = new WorkerManager(join(root, 'workers.json'), { directNotice: (task, phase, text) =>
    awareness.notice({ ...request, trace: task.auditTrace!, phase, text }) });
  const task = workers.addTask('srv', { project: 'P', prompt: 'Conferir', title: 'Conferência',
    state: 'working', auditDirect: true, auditTrace: 'turn-1', directDirectorId: id });
  workers.event('srv', { taskId: task.id, kind: 'answer', text: 'Resultado conferido' });
  expect(directors.get(id)?.thread.some(m => m.text.includes('Resultado conferido'))).toBe(false);
  workers.event('srv', { taskId: task.id, kind: 'state', text: 'idle' });
  awareness.notice({ ...request, phase: 'delivered', text: 'Resultado conferido' });
  const restored = new DirectorStore(file).get(id)!;
  expect(restored.thread.filter(m => m.delegationId?.startsWith('direct-awareness:'))).toHaveLength(2);
  expect(directConversationContext(restored)).toContain('Resultado conferido');
  expect(restored.delegations).toHaveLength(0);
});

it('registra falha como falha e não inventa resultado', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fx-awareness-')); roots.push(root);
  const directors = new DirectorStore(join(root, 'directors.json'));
  const created = directors.create({ pc: 'local', pcName: 'NOTEBOOK', name: 'Atlas', engine: 'codex',
    modelID: 'gpt-test', effort: 'medium', mode: 'plan', directory: 'C:\\Projetos',
    ref: { kind: 'local-codex', threadId: 'thread', directory: 'C:\\Projetos' } });
  if (!created.ok) throw new Error(created.error);
  const awareness = new DirectAwareness(directors, () => created.director.id);
  awareness.notice({ directorId: created.director.id, trace: 't', project: 'P', agent: 'Ana',
    phase: 'failed', text: 'Sem acesso' });
  expect(directors.get(created.director.id)?.thread.at(-1)).toMatchObject({ role: 'system', kind: 'note' });
  expect(directors.get(created.director.id)?.thread.at(-1)?.text).toContain('Sem acesso');
});

it('recupera aviso não salvo sem reenviar a tarefa', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fx-awareness-')); roots.push(root);
  let available = false;
  let deliveries = 0;
  const workers = new WorkerManager(join(root, 'workers.json'), { directNotice: () => {
    deliveries++; return available;
  } });
  const task = workers.addTask('srv', { project: 'P', prompt: 'Conferir', title: 'Teste',
    state: 'working', auditDirect: true, auditTrace: 't', directDirectorId: 'srv' });
  workers.event('srv', { taskId: task.id, kind: 'answer', text: 'Resultado' });
  workers.event('srv', { taskId: task.id, kind: 'state', text: 'idle' });
  expect(deliveries).toBe(1);
  available = true;
  workers.recoverDirectNotices();
  workers.recoverDirectNotices();
  expect(deliveries).toBe(2);
  expect(workers.task(task.id)?.state).toBe('idle');
});
