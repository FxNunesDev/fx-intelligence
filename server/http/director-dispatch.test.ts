import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountsService } from '../accounts/service';
import { DirectorStore } from '../directors/store';
import { setQuiet } from '../log';
import { NameStore } from '../model/names';
import { Office } from '../model/office';
import { tempDir } from '../test/fixtures';
import { WorkerManager, type WorkerTask } from '../workers/manager';
import { DirectAwareness, directConversationContext } from '../directors/direct-awareness';
import { DirectorInbox } from '../directors/inbox';
import { startHandoffRunner, type HandoffTarget } from '../directors/handoff-runner';
import { AuditJournal } from '../audit/journal';
import { createApiHandler, type ApiDeps } from './app';
import { Hub } from './sse';

setQuiet(true);

const JSON_HEADERS = { 'Content-Type': 'application/json' };
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function start(extra: Partial<ApiDeps> = {}) {
  const tmp = tempDir();
  const dir = join(tmp.dir, '.claude');
  mkdirSync(join(dir, 'sessions'), { recursive: true });
  const accounts = new AccountsService({ dirs: [dir], home: tmp.dir, env: {}, onChange: () => undefined });
  const office = new Office({
    names: new NameStore(null), version: '9.9.9', startedAt: Date.now(),
    accounts: (s) => accounts.list(s), sources: () => [], accountName: () => undefined,
  });
  const hub = new Hub(office, { throttleMs: 10 });
  hub.start();
  const api = createApiHandler({ office, hub, accounts, sources: () => [], version: '9.9.9', inDocker: false, ...extra });
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!api(req, res, url)) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  cleanups.push(tmp.cleanup);
  cleanups.push(() => new Promise<void>((ok) => { hub.stop(); server.closeAllConnections(); server.close(() => ok()); }));
  return { base: `http://127.0.0.1:${port}`, tmp };
}

it('conversa direta via HTTP informa o diretor após o retorno do Worker', async () => {
  const tmp = tempDir(); cleanups.push(tmp.cleanup);
  const directors = new DirectorStore(join(tmp.dir, 'directors.json'));
  const created = directors.create({ pc: 'w1', pcName: 'SRV', name: 'Orion', engine: 'codex',
    modelID: 'gpt-test', effort: 'medium', mode: 'plan', directory: tmp.dir,
    ref: { kind: 'fx', workerId: 'w1', taskId: 'director-task' } });
  if (!created.ok) throw new Error(created.error);
  const awareness = new DirectAwareness(directors, pc => pc === 'w1' ? created.director.id : undefined);
  const workers = new WorkerManager(join(tmp.dir, 'workers.json'), { directNotice: (task, phase, text) =>
    !!task.directDirectorId && !!task.auditTrace && awareness.notice({ directorId: task.directDirectorId,
      trace: task.auditTrace, project: task.project, agent: task.agentName || 'Agente', phase, text }) });
  vi.spyOn(workers, 'enqueue').mockResolvedValue({ ok: true, sessionId: 'ses-test' });
  const env = await start({ directors, workers, directAwareness: awareness });
  const response = await fetch(env.base + '/api/fx-workers/w1/start', { method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ project: tmp.dir, prompt: 'Conferir relatório', engine: 'codex', mode: 'plan' }) });
  expect(response.status).toBe(200);
  const body = await response.json() as { taskId: string };
  expect(directors.get(created.director.id)?.thread.at(-1)?.text).toContain('Conferir relatório');
  workers.event('w1', { taskId: body.taskId, kind: 'answer', text: 'Relatório conferido' });
  workers.event('w1', { taskId: body.taskId, kind: 'state', text: 'idle' });
  expect(directors.get(created.director.id)?.thread.at(-1)?.text).toContain('Relatório conferido');
  expect(directConversationContext(directors.get(created.director.id)!)).toContain('Relatório conferido');
  expect(directors.get(created.director.id)?.delegations).toHaveLength(0);
});

it('conversa local Codex registra pedido e resposta para o diretor sem delegar', async () => {
  const tmp = tempDir(); cleanups.push(tmp.cleanup);
  const directors = new DirectorStore(join(tmp.dir, 'directors.json'));
  const created = directors.create({ pc: 'local', pcName: 'NOTEBOOK', name: 'Atlas', engine: 'codex',
    modelID: 'gpt-test', effort: 'medium', mode: 'plan', directory: tmp.dir,
    ref: { kind: 'local-codex', threadId: 'director-thread', directory: tmp.dir } });
  if (!created.ok) throw new Error(created.error);
  const directAwareness = new DirectAwareness(directors, pc => pc === 'local' ? created.director.id : undefined);
  const codexLocal = { models: async () => [], prompt: async () => ({ answer: 'Análise concluída.', threadId: 'agent-thread' }) };
  const env = await start({ directors, directAwareness, codexLocal });
  const response = await fetch(env.base + '/api/codex/prompt', { method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ directory: tmp.dir, threadId: 'agent-thread', prompt: 'Analise o projeto', mode: 'plan' }) });
  expect(response.status).toBe(200);
  const thread = directors.get(created.director.id)!.thread;
  expect(thread.some(m => m.text.includes('Analise o projeto'))).toBe(true);
  expect(thread.at(-1)?.text).toContain('Análise concluída.');
  expect(directors.get(created.director.id)?.delegations).toHaveLength(0);
});

it('pedido HTTP percorre a fila, o diretor e o retorno do agente sem duplicar a execução', async () => {
  const tmp = tempDir(); cleanups.push(tmp.cleanup);
  const audit = new AuditJournal(join(tmp.dir, 'audit'));
  const directors = new DirectorStore(join(tmp.dir, 'directors.json'), audit.record);
  const created = directors.create({ pc: 'w1', pcName: 'SRV', name: 'Orion', engine: 'codex',
    modelID: 'gpt-test', effort: 'medium', mode: 'plan', directory: tmp.dir, autonomy: 'auto',
    ref: { kind: 'fx', workerId: 'w1', taskId: 'director-task' } });
  if (!created.ok) throw new Error(created.error);
  const inbox = new DirectorInbox('');
  const target: HandoffTarget = { key: 'fx:w1:agent', targetKind: 'fx', targetName: 'Fábio',
    project: tmp.dir, projectName: 'Relatorio', workerId: 'w1', taskId: 'agent' };
  const dispatch = vi.fn(async ({ update }: Parameters<NonNullable<Parameters<typeof startHandoffRunner>[0]['dispatch']>>[0]) => {
    update({ status: 'working' });
    return { result: 'FX_STATUS=OK\nResumo: Relatório conferido.' };
  });
  const stop = startHandoffRunner({ inbox, directors, audit: audit.record, roster: () => [target], dispatch,
    execute: async () => 'Vou encaminhar.\n\x60\x60\x60delegacao\n'
      + JSON.stringify({ alvo: 'Fábio', projeto: 'Relatorio', instrucao: 'Conferir relatório', complexidade: 'low', modo: 'plan' })
      + '\n\x60\x60\x60', warn: () => {} });
  cleanups.push(stop);
  const env = await start({ directors, directorInbox: inbox, audit });
  const response = await fetch(env.base + '/api/directors/' + created.director.id + '/inbox', {
    method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ action: 'enqueue', key: 'e2e-director',
      text: 'Encaminhe ao Fábio a conferência do relatório.' }),
  });
  expect(response.status).toBe(200);
  await vi.waitFor(() => expect(directors.get(created.director.id)?.delegations[0]?.status).toBe('done'), { timeout: 6000 });
  expect(dispatch).toHaveBeenCalledOnce();
  expect(directors.get(created.director.id)?.thread.some(m => m.role === 'agent' && m.text.includes('Relatório conferido'))).toBe(true);
  const events = audit.query().filter(e => e.trace === 'e2e-director');
  expect(events.map(e => e.kind)).toEqual(expect.arrayContaining(['requested', 'accepted', 'forwarded', 'started', 'reported', 'delivered']));
  expect(events.some(e => e.kind === 'delivered' && e.target === 'CEO')).toBe(true);
});

it('delegação isolada no Worker cria tarefa oculta da Diretoria fora da conversa direta', async () => {
  const tmp = tempDir(); cleanups.push(tmp.cleanup);
  const workers = new WorkerManager(join(tmp.dir, 'workers.json'));
  vi.spyOn(workers, 'enqueue').mockResolvedValue({ ok: true, sessionId: 'ses_oculta' });
  const env = await start({ workers });
  const res = await fetch(env.base + '/api/fx-workers/w1/start', { method: 'POST', headers: JSON_HEADERS,
    body: JSON.stringify({ project: tmp.dir, prompt: 'Conferir', engine: 'opencode', mode: 'build',
      directorId: 'd', delegationId: 'dlg', isolatedDelegation: true, agentName: 'João' }) });
  expect(res.status).toBe(200);
  const body = await res.json() as { taskId: string };
  const visible = await (await fetch(env.base + '/api/fx-workers/w1/tasks')).json() as { tasks: WorkerTask[] };
  const all = await (await fetch(env.base + '/api/fx-workers/w1/tasks?all=1')).json() as { tasks: WorkerTask[] };
  expect(visible.tasks.some((task) => task.id === body.taskId)).toBe(false);
  expect(all.tasks.find((task) => task.id === body.taskId)).toMatchObject({
    archived: true, delegationOnly: true, auditDirect: false, agentName: 'João',
  });
});

describe('RESIDUAL 1: persistência de dispatching', () => {
  it('/api/codex/prompt persiste o resultado quando a delegação está dispatching', async () => {
    const tmp = tempDir();
    cleanups.push(tmp.cleanup);
    const store = new DirectorStore(join(tmp.dir, 'directors.json'));
    const created = store.create({
      pc: 'local', pcName: 'NOTEBOOK', name: 'Helena', engine: 'codex',
      modelID: 'gpt-test', effort: 'medium', mode: 'plan', directory: tmp.dir,
      ref: { kind: 'local-codex', threadId: 'thread-1', directory: tmp.dir },
    });
    if (!created.ok) throw new Error('diretor');
    const added = store.addDelegation('local', {
      id: 'dlg', targetKey: 'local-codex:thread-1', targetKind: 'local-codex', targetName: 'Codex',
      project: tmp.dir, projectName: 'Projeto', instruction: 'Revisar', mode: 'plan', auto: true,
      threadId: 'thread-1', status: 'proposed',
    });
    if (!added.ok) throw new Error('delegação');
    expect(store.updateDelegation('local', 'dlg', { status: 'dispatching', startedAt: Date.now(), threadId: 'thread-1' })).toBeDefined();
    const env = await start({
      directors: store,
      codexLocal: {
        models: async () => [],
        prompt: async ({ threadId }) => ({ answer: 'Resultado persistido.', threadId }),
      },
    });
    const res = await fetch(`${env.base}/api/codex/prompt`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({ directory: tmp.dir, threadId: 'thread-1', prompt: '[FX:dlg] Revisar', mode: 'plan', directorId: 'local', delegationId: 'dlg' }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, answer: 'Resultado persistido.' });
    expect(store.get('local')?.delegations.find((d) => d.id === 'dlg')).toMatchObject({
      status: 'working', result: 'Resultado persistido.',
    });
  });
});

describe('delegação controlada pelo servidor (comandos HTTP)', () => {
  async function setup() {
    const tmp = tempDir(); cleanups.push(tmp.cleanup);
    const directors = new DirectorStore(join(tmp.dir, 'directors.json'));
    const created = directors.create({
      pc: 'local', pcName: 'NOTEBOOK', name: 'Atlas', engine: 'codex', modelID: 'gpt-test', effort: 'medium', mode: 'plan',
      directory: tmp.dir, ref: { kind: 'local-codex', threadId: 'director-thread', directory: tmp.dir },
    });
    if (!created.ok) throw new Error(created.error);
    return { directors, tmp };
  }

  it('POST cria delegação já com id do servidor, sem vínculo antecipado nem status do cliente', async () => {
    const { directors, tmp } = await setup();
    const env = await start({ directors });
    const res = await fetch(env.base + '/api/directors/local/delegations', {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({
        targetKey: 'fx:w1:agent', targetKind: 'fx', targetName: 'Agente', project: 'C:\\Projetos', projectName: 'Projetos',
        instruction: 'Fazer algo', taskId: 'tarefa-antiga', sessionId: 'ses-antiga', agentId: 'ag', status: 'failed', error: 'x', auto: false,
      }),
    });
    expect(res.status).toBe(200);
    const body = await res.json() as { ok: boolean; delegation?: Record<string, unknown> };
    expect(body.delegation).toMatchObject({ status: 'proposed', auto: true });
    expect(String(body.delegation?.id)).toMatch(/^dlg_h_[0-9a-f]+$/);
    expect(body.delegation?.taskId).toBeUndefined();
    expect(body.delegation?.sessionId).toBeUndefined();
    expect(body.delegation?.error).toBeUndefined();
    expect(body.delegation?.targetName).toBe('Agente');
    expect(tmp.dir).toBeTruthy();
  });

  it('PATCH não altera estado/resultado/vínculo; cancelamento vira comando do servidor', async () => {
    const { directors } = await setup();
    const added = directors.addDelegation('local', {
      id: 'dlg_h_guard', targetKind: 'local-codex', targetKey: 'local-codex:x', targetName: 'Agente',
      project: 'C:\\Projetos', projectName: 'Projetos', instruction: 'Fazer', auto: true, mode: 'build',
    });
    expect(added.ok).toBe(true);
    const cancel = vi.fn(async () => ({ ok: true }));
    const env = await start({ directors, cancelDirectorDelegation: cancel });
    const blocked = await fetch(env.base + '/api/directors/local/delegations/dlg_h_guard', {
      method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ status: 'failed', error: 'aba antiga' }),
    });
    expect(blocked.status).toBe(409);
    expect(directors.get('local')?.delegations.find((d) => d.id === 'dlg_h_guard')).toMatchObject({ status: 'proposed' });
    const cancelling = await fetch(env.base + '/api/directors/local/delegations/dlg_h_guard/cancel', { method: 'POST' });
    expect(cancelling.status).toBe(200);
    expect(cancel).toHaveBeenCalledWith('local', 'dlg_h_guard');
    const legacyCancel = await fetch(env.base + '/api/directors/local/delegations/dlg_h_guard', {
      method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify({ status: 'cancelled' }),
    });
    expect(legacyCancel.status).toBe(200);
    expect(cancel).toHaveBeenCalledTimes(2);
  });

  it('POST /dispatch delega ao callback do servidor e devolve o diretor atualizado', async () => {
    const { directors } = await setup();
    directors.addDelegation('local', {
      id: 'dlg_h_dispatch', targetKind: 'local-codex', targetKey: 'local-codex:x', targetName: 'Agente',
      project: 'C:\\Projetos', projectName: 'Projetos', instruction: 'Fazer', auto: true, mode: 'build',
    });
    const dispatch = vi.fn(async () => ({ ok: true }));
    const env = await start({ directors, dispatchDirectorDelegation: dispatch });
    const res = await fetch(env.base + '/api/directors/local/delegations/dlg_h_dispatch/dispatch', { method: 'POST' });
    expect(res.status).toBe(200);
    expect(dispatch).toHaveBeenCalledWith('local', 'dlg_h_dispatch');
    const body = await res.json() as { ok?: boolean; director?: { id: string } };
    expect(body.ok).toBe(true);
    expect(body.director?.id).toBe('local');
  });
});

describe('RESIDUAL 2: respostas de Worker propagam failureKind', () => {
  it('/start devolve failureKind do Worker e grava no estado da tarefa', async () => {
    const tasks = new Map<string, WorkerTask & { agentName?: string }>();
    const update = (id: string, patch: Partial<WorkerTask>) => {
      const current = tasks.get(id);
      if (current) Object.assign(current, patch);
    };
    const workers = {
      addTask: (workerId: string, value: Record<string, unknown>) => {
        const task = { ...value, id: 'task-1', workerId, createdAt: 1, updatedAt: 1, events: [], agentName: 'Ana' } as unknown as WorkerTask & { agentName?: string };
        tasks.set(task.id, task);
        return task;
      },
      enqueue: async () => ({ ok: false, error: 'Sem permissão na pasta do projeto.', failureKind: 'permission' }),
      acknowledgeStart: update,
      updateTask: update,
      task: (id: string) => tasks.get(id),
    } as unknown as WorkerManager;
    const env = await start({ workers });
    const tmp = tempDir();
    cleanups.push(tmp.cleanup);
    const res = await fetch(`${env.base}/api/fx-workers/w1/start`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({ project: tmp.dir, prompt: 'Fazer algo', engine: 'opencode', mode: 'plan' }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ ok: false, failureKind: 'permission', taskId: 'task-1' });
    expect(workers.task('task-1')).toMatchObject({ state: 'failed', failureKind: 'permission' });
  });
});
