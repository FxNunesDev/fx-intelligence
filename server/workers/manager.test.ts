import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkerManager } from './manager';

const roots: string[] = [];

it('confirma entrega direta somente após resposta e encerramento persistidos', async () => {
  const events: import('../audit/journal').AuditInput[] = [];
  const manager = new WorkerManager(await makeFile(), { audit: event => events.push(event) });
  const task = manager.addTask('w1', { project: 'P', prompt: 'x', title: 'Teste', state: 'working', auditDirect: true, auditTrace: 'turn' });
  manager.event('w1', { taskId: task.id, kind: 'answer', text: 'Resultado' });
  expect(events.some(e => e.kind === 'delivered')).toBe(false);
  manager.event('w1', { taskId: task.id, kind: 'state', text: 'idle' });
  expect(events).toContainEqual(expect.objectContaining({ kind: 'delivered', trace: 'turn', target: 'CEO' }));
  expect(events.filter(e => e.kind === 'delivered')).toHaveLength(1);
});
async function makeFile() {
  const root = await mkdtemp(join(tmpdir(), 'fx-workers-'));
  roots.push(root);
  return join(root, 'fx-workers.json');
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it('avisa apenas depois da resposta e do encerramento do turno do Worker', async () => {
  const completed: string[] = [];
  const manager = new WorkerManager(await makeFile(), { complete: key => completed.push(key) });
  const task = manager.addTask('w1', { project: 'C:\\Projetos\\App', prompt: 'x', title: 'Teste',
    state: 'working', engine: 'opencode', mode: 'build' });
  manager.event('w1', { taskId: task.id, kind: 'answer', text: 'Resultado' });
  expect(completed).toEqual([]);
  manager.event('w1', { taskId: task.id, kind: 'state', text: 'idle' });
  manager.event('w1', { taskId: task.id, kind: 'state', text: 'idle' });
  expect(completed).toEqual(['worker:' + task.id]);
  manager.event('w1', { taskId: task.id, kind: 'state', text: 'working' });
  manager.event('w1', { taskId: task.id, kind: 'error', text: 'Falhou' });
  manager.event('w1', { taskId: task.id, kind: 'state', text: 'idle' });
  expect(completed).toHaveLength(1);
});

it('confirma o reenvio do resultado de um comando sem executar duas vezes', async () => {
  const manager = new WorkerManager(await makeFile());
  manager.setGateway({ available: true, url: 'https://fx.ts.net' });
  const pair = manager.createPair({ id: 'node-1', name: 'PC Teste', address: '100.100.1.2', dnsName: 'fx.ts.net' });
  const created = manager.pair({ code: pair.code, nodeId: 'node-1', name: 'PC Teste', os: 'Windows', version: '1.1.90' }, '100.100.1.2');
  expect(created).toBeTruthy();
  const worker = manager.authenticate(created!.workerId, created!.token, '100.100.1.2')!;
  manager.heartbeat(worker, { version: '1.1.90', opencode: '2.6.4' });
  const reply = manager.enqueue(created!.workerId, 'models', {}, 5_000);
  const [command] = await manager.poll(created!.workerId, 0);
  expect(command?.kind).toBe('models');
  expect(manager.respond(command!.id, { ok: true, models: [] })).toBe(true);
  expect(manager.respond(command!.id, { ok: true, models: [] })).toBe(true);
  await expect(reply).resolves.toEqual({ ok: true, models: [] });
  expect(manager.respond('comando-desconhecido', { ok: true })).toBe(false);
});

it('RESIDUAL 2: preserva e sanitiza failureKind do Worker em eventos e resultados de comando', async () => {
  const manager = new WorkerManager(await makeFile());
  const task = manager.addTask('w1', { project: 'C:\\Projetos\\App', prompt: 'x', title: 'Teste',
    state: 'working', engine: 'codex', mode: 'build' });
  manager.event('w1', { taskId: task.id, kind: 'provider_error', errorType: 'codex.sandbox', errorMessage: 'negado', failureKind: 'permission' });
  expect(manager.task(task.id)).toMatchObject({
    state: 'failed', failureKind: 'permission', providerError: { failureKind: 'permission' },
  });
  manager.event('w1', { taskId: task.id, kind: 'provider_error', errorMessage: 'outro', failureKind: 'inventado' });
  expect(manager.task(task.id)?.failureKind).toBeUndefined();
  expect(manager.task(task.id)?.providerError?.failureKind).toBeUndefined();
  manager.event('w1', { taskId: task.id, kind: 'state', text: 'failed', failureKind: 'validation' });
  expect(manager.task(task.id)?.failureKind).toBe('validation');
  manager.event('w1', { taskId: task.id, kind: 'answer', text: 'ok' });
  expect(manager.task(task.id)?.failureKind).toBeUndefined();
  manager.updateTask(task.id, { failureKind: 'timeout' });
  expect(manager.task(task.id)?.failureKind).toBe('timeout');
  manager.updateTask(task.id, { failureKind: 'invalido' as never });
  expect(manager.task(task.id)?.failureKind).toBeUndefined();
  manager.setGateway({ available: true, url: 'https://fx.ts.net' });
  const pair = manager.createPair({ id: 'node-1', name: 'PC Teste', address: '100.100.1.2', dnsName: 'fx.ts.net' });
  const created = manager.pair({ code: pair.code, nodeId: 'node-1', name: 'PC Teste', os: 'Windows', version: '1.1.93' }, '100.100.1.2');
  const worker = manager.authenticate(created!.workerId, created!.token, '100.100.1.2')!;
  manager.heartbeat(worker, { version: '1.1.93', opencode: '2.6.4' });
  const reply = manager.enqueue(created!.workerId, 'prompt', { taskId: task.id }, 5_000);
  const [command] = await manager.poll(created!.workerId, 0);
  expect(manager.respond(command!.id, { ok: false, error: 'falhou', failureKind: 'executor' })).toBe(true);
  expect(await reply).toMatchObject({ ok: false, error: 'falhou', failureKind: 'executor' });
  const invalid = manager.enqueue(created!.workerId, 'prompt', { taskId: task.id }, 5_000);
  const [command2] = await manager.poll(created!.workerId, 0);
  expect(manager.respond(command2!.id, { ok: false, error: 'falhou', failureKind: 'inventado' })).toBe(true);
  expect(await invalid).not.toHaveProperty('failureKind');
});

it('confirma reenvios sem duplicar a resposta e preserva o encerramento após reinício', async () => {
  const file = await makeFile();
  const manager = new WorkerManager(file);
  const task = manager.addTask('w1', { project: 'C:\\Projetos\\App', prompt: 'x', title: 'Teste',
    state: 'working', engine: 'codex', mode: 'build' });
  const answer = { taskId: task.id, kind: 'answer', text: Buffer.from('ação '.repeat(6000)).toString('base64'), reportId: 'a'.repeat(32) };
  expect(manager.event('w1', answer)).toBe(true);
  const completed: string[] = [];
  const recovered = new WorkerManager(file, { complete: key => completed.push(key) });
  expect(recovered.event('w1', answer)).toBe(true);
  expect(recovered.task(task.id)?.events.filter(e => e.kind === 'answer')).toHaveLength(1);
  expect(recovered.task(task.id)?.events.find(e => e.kind === 'answer')?.text).toBe(answer.text);
  const end = { taskId: task.id, kind: 'state', text: 'idle', reportId: 'b'.repeat(32) };
  expect(recovered.event('w1', end)).toBe(true);
  expect(recovered.event('w1', end)).toBe(true);
  expect(completed).toEqual(['worker:' + task.id]);
});

describe('nomes humanos das tarefas de Worker', () => {
  it('WORK-01: toda tarefa nasce com nome humano único, sem usar a pasta como nome', async () => {
    const manager = new WorkerManager(await makeFile());
    const project = 'C:\\Projetos\\PROJETOS';
    const names = Array.from({ length: 8 }, (_, index) => manager.addTask('w1', {
      project, prompt: `Tarefa ${index}`, title: `Tarefa ${index}`, state: 'idle', engine: 'opencode', mode: 'build',
    }).agentName);
    expect(names.every((name) => typeof name === 'string' && name.trim().length > 0)).toBe(true);
    expect(new Set(names).size).toBe(names.length);
    expect(names.some((name) => (name ?? '').toLowerCase().includes('python'))).toBe(false);
  });

  it('tarefas criadas no mesmo milissegundo mantêm o nome de quem chegou primeiro', async () => {
    const manager = new WorkerManager(await makeFile(), { now: () => 1_000 });
    const base = { project: 'C:\\Projetos\\App', prompt: 'x', title: 'x', state: 'idle' as const, engine: 'opencode' as const, mode: 'build' as const };
    for (let i = 0; i < 12; i++) {
      const name = `Agente ${i}`;
      const first = manager.addTask('w1', { ...base, agentName: name });
      expect(manager.addTask('w1', { ...base, agentName: name }).agentName).not.toBe(name);
      expect(manager.task(first.id)?.agentName).toBe(name);
    }
  });

  it('WORK-02: nome explícito é preservado quando único e desempatado quando colide', async () => {
    const manager = new WorkerManager(await makeFile());
    const base = { project: 'C:\\Projetos\\App', prompt: 'x', title: 'x', state: 'idle' as const, engine: 'opencode' as const, mode: 'build' as const };
    expect(manager.addTask('w1', { ...base, agentName: 'Beatriz' }).agentName).toBe('Beatriz');
    expect(manager.addTask('w1', { ...base, agentName: 'beatriz' }).agentName).toBe('beatriz 2');
  });

  it('WORK-04: nomes locais também são evitados e uma colisão existente é desempatada', async () => {
    const manager = new WorkerManager(await makeFile());
    const base = { project: 'C:\\Projetos\\App', prompt: 'x', title: 'x', state: 'idle' as const, engine: 'opencode' as const, mode: 'build' as const };
    const first = manager.addTask('w1', { ...base, agentName: 'Ana' });
    expect(first.agentName).toBe('Ana');
    manager.setUsedNames(() => ['Ana']);
    expect(manager.task(first.id)?.agentName).toBe('Ana 2');
    expect(manager.renameTaskAgent('w1', first.id, 'Ana').ok).toBe(false);
  });

  it('WORK-05: renomear título da tarefa valida, persiste e mantém o nome após recarregar', async () => {
    const file = await makeFile();
    const manager = new WorkerManager(file);
    const task = manager.addTask('w1', { project: 'C:\\Projetos\\App', prompt: 'x', title: 'Título antigo', state: 'idle', engine: 'opencode', mode: 'build' });
    expect(manager.renameTaskTitle('w1', task.id, '  Novo   título  ')).toEqual({ ok: true, title: 'Novo título' });
    expect(manager.renameTaskTitle('w1', task.id, '   ').ok).toBe(false);
    expect(manager.renameTaskTitle('w1', task.id, 'x'.repeat(121)).ok).toBe(false);
    expect(manager.renameTaskTitle('w2', task.id, 'Outro').ok).toBe(false);
    const reloaded = new WorkerManager(file);
    expect(reloaded.task(task.id)?.title).toBe('Novo título');
  });

  it('WORK-06: atividade do Worker revive tarefa interrompida apenas por reinício do painel', async () => {
    const manager = new WorkerManager(await makeFile());
    const task = manager.addTask('w1', { project: 'C:\\Projetos\\App', prompt: 'x', title: 'Rodando', state: 'working', engine: 'opencode', mode: 'build' });
    manager.event('w1', { taskId: task.id, kind: 'state', text: 'failed' });
    expect(manager.task(task.id)?.state).toBe('failed');
    const restarted = new WorkerManager(await makeFile());
    restarted.addTask('w1', { project: 'C:\\Projetos\\App', prompt: 'x', title: 'Outra', state: 'working', engine: 'opencode', mode: 'build' });
    const running = restarted.addTask('w2', { project: 'C:\\Projetos\\App', prompt: 'x', title: 'Reiniciada', state: 'working', engine: 'opencode', mode: 'build' });
    // Simula o estado que fica no arquivo após um reinício do painel.
    restarted.updateTask(running.id, { state: 'interrupted', error: 'FX reiniciado; confirme antes de retomar para evitar duplicar chamadas.' });
    expect(restarted.task(running.id)?.state).toBe('interrupted');
    restarted.event('w2', { taskId: running.id, kind: 'activity', text: 'Ferramenta: shell', sessionId: 'ses_1' });
    expect(restarted.task(running.id)?.state).toBe('working');
    expect(restarted.task(running.id)?.error).toBeUndefined();
  });

  it('WORK-07: permissão do Worker vira "waiting" (precisa de você) e a resposta volta a "working"', async () => {
    const manager = new WorkerManager(await makeFile());
    const task = manager.addTask('w1', { project: 'C:\\Projetos\\App', prompt: 'x', title: 'Rodando', state: 'working', engine: 'opencode', mode: 'build' });
    manager.event('w1', { taskId: task.id, kind: 'permission', text: 'O agente aguarda sua aprovação.', sessionId: 'ses_1', permission: { requestId: 'req_1', sessionId: 'ses_1', permission: 'bash', title: 'Rodar comando', tool: 'bash' } });
    expect(manager.task(task.id)?.state).toBe('waiting');
    manager.event('w1', { taskId: task.id, kind: 'permission-result', text: 'Permissão aprovada uma vez.', sessionId: 'ses_1' });
    expect(manager.task(task.id)?.state).toBe('working');
  });

  it('WORK-08: tarefa nova não herda respostas nem eventos da tarefa anterior', async () => {
    const manager = new WorkerManager(await makeFile());
    const base = { project: 'C:\\Projetos\\App', prompt: 'Tarefa antiga', title: 'Antiga', state: 'idle' as const, engine: 'opencode' as const, mode: 'build' as const };
    const oldTask = manager.addTask('w1', base);
    manager.event('w1', { taskId: oldTask.id, kind: 'answer', text: 'RESPOSTA ANTIGA', sessionId: 'ses_old' });
    const newTask = manager.addTask('w1', { ...base, prompt: 'Tarefa nova', title: 'Nova', state: 'starting' });
    expect(newTask.id).not.toBe(oldTask.id);
    expect(newTask.events).toEqual([]);
    expect(newTask.sessionId).toBeUndefined();
    // Evento com taskId antigo continua apenas na tarefa antiga e não contamina a nova.
    manager.event('w1', { taskId: oldTask.id, kind: 'answer', text: 'OUTRA ANTIGA' });
    expect(manager.task(oldTask.id)?.events.map((e) => e.text)).toEqual(['RESPOSTA ANTIGA', 'OUTRA ANTIGA']);
    expect(manager.task(newTask.id)?.events).toEqual([]);
    // Resposta da tarefa nova fica vinculada só a ela.
    manager.event('w1', { taskId: newTask.id, kind: 'answer', text: 'RESPOSTA NOVA', sessionId: 'ses_new' });
    expect(manager.task(newTask.id)?.events.map((e) => e.text)).toEqual(['RESPOSTA NOVA']);
    expect(manager.task(oldTask.id)?.events.map((e) => e.text)).not.toContain('RESPOSTA NOVA');
    // Evento de outro worker/tarefa inexistente é ignorado.
    expect(manager.event('w2', { taskId: newTask.id, kind: 'answer', text: 'INTRUSA' })).toBe(false);
    expect(manager.event('w1', { taskId: 'nao-existe', kind: 'answer', text: 'INTRUSA' })).toBe(false);
  });

  it('WORK-09: continuidade na mesma tarefa preserva histórico e acrescenta a nova resposta no fim', async () => {
    const manager = new WorkerManager(await makeFile());
    const task = manager.addTask('w1', { project: 'C:\\Projetos\\App', prompt: 'Primeira etapa', title: 'Primeira', state: 'idle', engine: 'opencode', mode: 'build', sessionId: 'ses_continuada' });
    manager.event('w1', { taskId: task.id, kind: 'answer', text: 'RESPOSTA 1', sessionId: 'ses_continuada' });
    manager.event('w1', { taskId: task.id, kind: 'state', text: 'working' });
    manager.event('w1', { taskId: task.id, kind: 'user', text: 'Continue', sessionId: 'ses_continuada' });
    manager.event('w1', { taskId: task.id, kind: 'answer', text: 'RESPOSTA 2', sessionId: 'ses_continuada' });
    manager.event('w1', { taskId: task.id, kind: 'state', text: 'idle' });
    const after = manager.task(task.id);
    expect(after?.sessionId).toBe('ses_continuada');
    expect(after?.state).toBe('idle');
    expect(after?.events.map((e) => `${e.kind}:${e.text}`)).toEqual([
      'answer:RESPOSTA 1', 'user:Continue', 'answer:RESPOSTA 2',
    ]);
  });

  it('WORK-17: consumo da sessão soma os turnos e sobrevive ao recarregar', async () => {
    const file = await makeFile();
    const manager = new WorkerManager(file);
    const task = manager.addTask('w1', { project: 'C:\\Projetos\\App', prompt: 'x', title: 'x', state: 'working', engine: 'opencode', mode: 'build' });
    manager.event('w1', { taskId: task.id, kind: 'usage', text: 'Consumo do turno: US$ 0,1000 - 1000 tokens de entrada / 200 de saída', cost: 0.1, tokensIn: 1000, tokensOut: 200 });
    manager.event('w1', { taskId: task.id, kind: 'usage', text: 'Consumo do turno: US$ 0,0500 - 500 tokens de entrada / 100 de saída', cost: 0.05, tokensIn: 500, tokensOut: 100 });
    expect(manager.task(task.id)).toMatchObject({ cost: 0.05, sessionCost: 0.15, sessionTokensIn: 1500, sessionTokensOut: 300 });
    const reloaded = new WorkerManager(file).task(task.id);
    expect(reloaded).toMatchObject({ sessionCost: 0.15, sessionTokensIn: 1500, sessionTokensOut: 300 });
  });

  it('WORK-03: renomear persiste, recusa duplicado e mantém o nome após recarregar', async () => {
    const file = await makeFile();
    const manager = new WorkerManager(file);
    const base = { project: 'C:\\Projetos\\App', prompt: 'x', title: 'x', state: 'idle' as const, engine: 'opencode' as const, mode: 'build' as const };
    const first = manager.addTask('w1', base);
    const second = manager.addTask('w1', base);
    // O nome automático é sorteado pelo id; evita colisão quando o id já sorteou "Natália".
    const chosen = first.agentName === 'Natália' ? 'Natália Dois' : 'Natália';
    expect(manager.renameTaskAgent('w1', first.id, chosen)).toEqual({ ok: true, name: chosen });
    expect(manager.renameTaskAgent('w1', second.id, chosen).ok).toBe(false);
    expect(manager.renameTaskAgent('w1', second.id, 'x'.repeat(30)).ok).toBe(false);
    expect(manager.renameTaskAgent('w2', second.id, 'Vicente').ok).toBe(false);

    const reloaded = new WorkerManager(file);
    expect(reloaded.task(first.id)?.agentName).toBe(chosen);
    expect(reloaded.task(second.id)?.agentName).toBe(second.agentName);
  });
});

describe('troca de motor e histórico do Worker', () => {
  it('ignora estados e erros atrasados do motor anterior', async () => {
    const manager = new WorkerManager(await makeFile());
    const task = manager.addTask('w1', { project: 'C:\\Projetos\\App', prompt: 'x', title: 'x', state: 'idle', engine: 'codex', mode: 'build', sessionId: 'thread-new' });
    for (const report of [
      { kind: 'state', text: 'working' },
      { kind: 'state', text: 'failed' },
      { kind: 'error', text: 'Falha antiga' },
      { kind: 'permission', text: 'Permissão antiga' },
    ]) manager.event('w1', { ...report, taskId: task.id, engine: 'opencode', sessionId: 'ses_old' });
    expect(manager.task(task.id)?.state).toBe('idle');
    expect(manager.task(task.id)?.events).toHaveLength(0);
  });

  it('não reabre uma tarefa concluída antes da confirmação de início', async () => {
    const manager = new WorkerManager(await makeFile());
    const task = manager.addTask('w1', { project: 'C:\\Projetos\\App', prompt: 'x', title: 'x', state: 'starting', engine: 'codex', mode: 'build' });
    manager.event('w1', { taskId: task.id, kind: 'answer', text: 'Resultado' });
    manager.event('w1', { taskId: task.id, kind: 'state', text: 'idle' });
    manager.acknowledgeStart(task.id, { state: 'working', model: 'modelo' });
    expect(manager.task(task.id)?.state).toBe('idle');
    expect(manager.task(task.id)?.model).toBe('modelo');
  });
  it('WORK-10: evento atrasado do OpenCode não sobrescreve sessão/modelo após trocar para Codex', async () => {
    const manager = new WorkerManager(await makeFile());
    const task = manager.addTask('w1', { project: 'C:\\Projetos\\App', prompt: 'x', title: 'x', state: 'idle', engine: 'codex', mode: 'build', sessionId: '01a2-thread-codex', model: 'gpt-6-astra', provider: 'codex' });
    manager.event('w1', { taskId: task.id, kind: 'activity', text: 'O turno do OpenCode foi concluído.', sessionId: 'ses_atrasada', model: 'deepseek-flash' });
    const after = manager.task(task.id);
    expect(after?.engine).toBe('codex');
    expect(after?.sessionId).toBe('01a2-thread-codex');
    expect(after?.model).toBe('gpt-6-astra');
    expect(after?.provider).toBe('codex');
  });

  it('WORK-11: carregar metadados legados codex + sessão ses_ corrige para OpenCode', async () => {
    const file = await makeFile();
    const manager = new WorkerManager(file);
    const task = manager.addTask('w1', { project: 'C:\\Projetos\\App', prompt: 'x', title: 'x', state: 'idle', engine: 'codex', mode: 'build', sessionId: 'ses_d7a8', model: 'deepseek-flash', provider: 'codex' });
    const reloaded = new WorkerManager(file);
    const fixed = reloaded.task(task.id);
    expect(fixed?.engine).toBe('opencode');
    expect(fixed?.provider).toBe('deepseek');
    expect(fixed?.free).toBe(false);
    expect(fixed?.sessionId).toBe('ses_d7a8');
  });

  it('WORK-12: eventos acima de 300 são arquivados em data/history sem sumir do histórico completo', async () => {
    const file = await makeFile();
    const manager = new WorkerManager(file);
    const task = manager.addTask('w1', { project: 'C:\\Projetos\\App', prompt: 'x', title: 'x', state: 'idle', engine: 'opencode', mode: 'build' });
    for (let index = 0; index < 310; index += 1) manager.event('w1', { taskId: task.id, kind: 'activity', text: `evento ${index}` });
    expect(manager.task(task.id)?.events).toHaveLength(300);
    const history = manager.taskHistory(task.id);
    expect(history).toHaveLength(310);
    expect(history[0]?.text).toBe('evento 0');
    expect(history[309]?.text).toBe('evento 309');
  });

  it('WORK-13: heartbeat guarda o catálogo real com horário e preço classificado', async () => {
    const file = await makeFile();
    const manager = new WorkerManager(file, { now: () => 1_000 });
    manager.setGateway({ available: true, url: 'https://fx.ts.net' });
    const pair = manager.createPair({ id: 'node-1', name: 'PC Teste', address: '100.100.1.2', dnsName: 'fx.ts.net' });
    const created = manager.pair({ code: pair.code, nodeId: 'node-1', name: 'PC Teste', os: 'Windows', version: '1.1.80' }, '100.100.1.2');
    expect(created).toBeTruthy();
    const worker = manager.authenticate(created!.workerId, created!.token, '100.100.1.2')!;
    manager.heartbeat(worker, {
      version: '1.1.80',
      opencode: '2.6.4',
      models: [
        { id: 'free-model', providerID: 'openrouter', name: 'Free', free: true, cost: { input: 0, output: 0 } },
        { id: 'paid-model', providerID: 'deepseek', name: 'Paid', free: false, cost: { input: 0.15, output: 0.6 }, variants: ['low', 'high', 'max'] },
        { id: 'cache-paid', providerID: 'opencode', name: 'Cache paid', free: true, cost: { input: 0, output: 0, cache: { read: 0.1 } } },
      ],
    });
    const listed = manager.list().find((item) => item.id === created!.workerId)!;
    expect(listed.modelsAt).toBe(1_000);
    expect(listed.models).toEqual([
      { id: 'free-model', providerID: 'openrouter', name: 'Free', cost: { input: 0, output: 0 }, free: true, price: 'free' },
      { id: 'paid-model', providerID: 'deepseek', name: 'Paid', cost: { input: 0.15, output: 0.6 }, variants: ['low', 'high', 'max'], free: false, price: 'paid' },
      { id: 'cache-paid', providerID: 'opencode', name: 'Cache paid', cost: { input: 0, output: 0, cache: { read: 0.1 } }, free: false, price: 'paid' },
    ]);
  });

  it('heartbeat não regrava o JSON inteiro a cada batida; persiste metadados e lastSeen no máximo a cada 30 s', async () => {
    const file = await makeFile();
    let now = 1_000;
    const manager = new WorkerManager(file, { now: () => now });
    manager.setGateway({ available: true, url: 'https://fx.ts.net' });
    const pair = manager.createPair({ id: 'node-1', name: 'PC Teste', address: '100.100.1.2', dnsName: 'fx.ts.net' });
    const created = manager.pair({ code: pair.code, nodeId: 'node-1', name: 'PC Teste', os: 'Windows', version: '1.1.80' }, '100.100.1.2');
    expect(created).toBeTruthy();
    const worker = manager.authenticate(created!.workerId, created!.token, '100.100.1.2')!;
    const saved = async () => JSON.parse(await readFile(file, 'utf8')).workers[0] as { version: string; lastSeen: number };
    manager.heartbeat(worker, { version: '1.1.80', opencode: '2.6.4' });
    expect(await saved()).toMatchObject({ version: '1.1.80', lastSeen: 1_000 });
    now = 1_100;
    manager.heartbeat(worker, { version: '1.1.81', opencode: '2.6.4' });
    expect(await saved()).toMatchObject({ version: '1.1.81', lastSeen: 1_100 });
    now = 1_200;
    manager.heartbeat(worker, { version: '1.1.81', opencode: '2.6.4' });
    expect(await saved()).toMatchObject({ version: '1.1.81', lastSeen: 1_100 });
    now = 32_000;
    manager.heartbeat(worker, { version: '1.1.81', opencode: '2.6.4' });
    expect(await saved()).toMatchObject({ version: '1.1.81', lastSeen: 32_000 });
  });

  it('gravação adiada é antecipada por confirmação crítica (reportId)', async () => {
    const file = await makeFile();
    const manager = new WorkerManager(file, { saveDelayMs: 5_000 });
    const task = manager.addTask('w1', { project: 'C:\\P', prompt: 'x', title: 'Teste', state: 'working', engine: 'opencode', mode: 'build' });
    expect(existsSync(file)).toBe(false);
    manager.event('w1', { taskId: task.id, kind: 'answer', text: 'Resultado', reportId: 'a'.repeat(32) });
    expect(existsSync(file)).toBe(true);
  });
});

async function commandFixture(now: () => number) {
  const file = await makeFile();
  const manager = new WorkerManager(file, { now });
  manager.setGateway({ available: true, url: 'https://fx.ts.net' });
  const pair = manager.createPair({ id: 'node-1', name: 'PC Teste', address: '100.100.1.2', dnsName: 'fx.ts.net' });
  const created = manager.pair({ code: pair.code, nodeId: 'node-1', name: 'PC Teste', os: 'Windows', version: '1.1.99' }, '100.100.1.2');
  const worker = manager.authenticate(created!.workerId, created!.token, '100.100.1.2')!;
  manager.heartbeat(worker, { version: '1.1.99', opencode: '2.6.4' });
  return { file, manager, workerId: created!.workerId };
}

it('WORK-14: comando enfileirado sobrevive ao reinício e não é reenviado depois do poll', async () => {
  const now = 10_000;
  const { file, manager, workerId } = await commandFixture(() => now);
  const pending = manager.enqueue(workerId, 'models', {}, 5_000);
  pending.catch(() => undefined);
  const commandsFile = join(dirname(file), 'fx-worker-commands.json');
  expect(JSON.parse(await readFile(commandsFile, 'utf8')).queued).toHaveLength(1);
  const restarted = new WorkerManager(file, { now: () => now });
  const [command] = await restarted.poll(workerId, 0);
  expect(command).toMatchObject({ kind: 'models' });
  expect(JSON.parse(await readFile(commandsFile, 'utf8')).queued).toHaveLength(0);
  const afterPoll = new WorkerManager(file, { now: () => now });
  expect(await afterPoll.poll(workerId, 0)).toEqual([]);
  expect(afterPoll.respond(command!.id, { ok: true, models: [] })).toBe(true);
  const afterResponse = new WorkerManager(file, { now: () => now });
  expect(afterResponse.respond(command!.id, { ok: true, models: [] })).toBe(true);
});

it('WORK-15: comando expirado antes do poll não é reentregue após reinício', async () => {
  let now = 1_000;
  const { file, manager, workerId } = await commandFixture(() => now);
  const pending = manager.enqueue(workerId, 'models', {}, 1_000);
  pending.catch(() => undefined);
  now = 3_000;
  const restarted = new WorkerManager(file, { now: () => now });
  expect(await restarted.poll(workerId, 0)).toEqual([]);
});

it('WORK-16: ACK de comando entregue após reinício é aceito sem executar de novo', async () => {
  const now = 20_000;
  const { file, manager, workerId } = await commandFixture(() => now);
  const pending = manager.enqueue(workerId, 'models', {}, 5_000);
  pending.catch(() => undefined);
  const [command] = await manager.poll(workerId, 0);
  const restarted = new WorkerManager(file, { now: () => now });
  expect(restarted.respond(command!.id, { ok: true, models: [] })).toBe(true);
  expect(restarted.respond(command!.id, { ok: true, models: [] })).toBe(true);
});
