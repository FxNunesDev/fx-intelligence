import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startHandoffRunner, type HandoffDispatchInput } from './handoff-runner';
import { DirectorInbox } from './inbox';
import { applyInboxCommand, listInbox, repairDirectorInbox, DIRECTOR_SEND_TIMEOUT_MS } from './inbox-commands';
import { DirectorStore } from './store';
import { ProjectDocStore } from './docs';

const roots: string[] = [];
async function makeFile(name = 'directors.json') {
  const root = await mkdtemp(join(tmpdir(), 'fx-directors-'));
  roots.push(root);
  return join(root, name);
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const base = {
  pc: 'local',
  pcName: 'NOTEBOOK',
  name: 'Helena',
  engine: 'codex' as const,
  modelID: 'gpt-6.2-sol',
  effort: 'medium',
  mode: 'plan' as const,
  directory: 'C:\\Projetos\\App',
  ref: { kind: 'local-codex' as const, threadId: 'thread-1', directory: 'C:\\Projetos\\App' },
};

it('persiste diretor Claude em sessão de Worker (fx) sem rebaixar para Codex', async () => {
  const store = new DirectorStore(await makeFile());
  const created = store.create({
    pc: 'srv', pcName: 'SRV', name: 'ORION', engine: 'claude', modelID: 'sonnet', effort: 'medium', mode: 'plan',
    directory: 'C:\\Projetos\\App', ref: { kind: 'fx', workerId: 'srv', taskId: 'task-claude' },
  });
  if (!created.ok) throw new Error('diretor');
  expect(created.director.engine).toBe('claude');
  expect(created.director.ref).toEqual({ kind: 'fx', workerId: 'srv', taskId: 'task-claude' });
  const patched = store.update(created.director.id, { engine: 'claude', modelID: 'opus', effort: 'high' });
  expect(patched).toMatchObject({ engine: 'claude', modelID: 'opus', effort: 'high' });
});

it('persiste a marca de delegação isolada sem alterar o vínculo com o agente de origem', async () => {
  const file = await makeFile();
  const store = new DirectorStore(file);
  const created = store.create(base);
  if (!created.ok) throw new Error('diretor');
  const id = created.director.id;
  expect(store.addDelegation(id, { id: 'iso', targetKind: 'local-opencode', targetKey: 'local:agente', targetName: 'Agente',
    project: 'C:\\Projetos\\App', instruction: 'Conferir', auto: true }).ok).toBe(true);
  expect(store.updateDelegation(id, 'iso', { status: 'sent', isolated: true, sessionId: 'ses_isolada' })).toBeDefined();
  const reloaded = new DirectorStore(file).get(id)?.delegations.find((item) => item.id === 'iso');
  expect(reloaded).toMatchObject({ isolated: true, sessionId: 'ses_isolada', targetKey: 'local:agente' });
});

it('preserva o modo escolhido na fila e no encaminhamento entre diretores', async () => {
  const store = new DirectorStore(await makeFile());
  const a = store.create(base);
  const b = store.create({ ...base, pc: 'srv', pcName: 'SRV', name: 'ORION',
    ref: { kind: 'fx', workerId: 'srv', taskId: 'task' } });
  if (!a.ok || !b.ok) throw new Error('diretores indisponíveis');
  const inbox = new DirectorInbox(await makeFile('inbox.json'));
  const source = a.director.id, target = b.director.id;
  expect(applyInboxCommand(inbox, store, source, { action: 'enqueue', key: 'q', text: 'Corrigir', executionMode: 'build' })).toBe(true);
  expect(applyInboxCommand(inbox, store, source, { action: 'enqueue', key: 'q', text: 'Corrigir', executionMode: 'plan' })).toBe(false);
  expect(applyInboxCommand(inbox, store, source, { action: 'enqueue', key: 'bad', text: 'Corrigir', executionMode: 'invalid' })).toBe(false);
  expect(applyInboxCommand(inbox, store, source, { action: 'claim', key: 'q' })).toBe(true);
  expect(applyInboxCommand(inbox, store, source, { action: 'handoff', key: 'q', text: 'Corrigir', targetId: target })).toBe(true);
  expect(inbox.list(target)[0].executionMode).toBe('build');
});

it('envia ao executor o modo explícito mesmo quando o diretor sugere outro', async () => {
  const store = new DirectorStore(await makeFile());
  const created = store.create(base);
  if (!created.ok) throw new Error('diretor indisponível');
  const inbox = new DirectorInbox(await makeFile('inbox.json'));
  const id = created.director.id;
  expect(applyInboxCommand(inbox, store, id, { action: 'enqueue', key: 'q', text: 'Delegue a correção', executionMode: 'build' })).toBe(true);
  const dispatch = vi.fn(async (_input: HandoffDispatchInput) => ({ started: true }));
  const execute = vi.fn(async () => 'Encaminhando.\n\x60\x60\x60delegacao\n{"alvo":"Fábio","projeto":"App","instrucao":"Corrigir","modo":"plan"}\n\x60\x60\x60');
  vi.useFakeTimers();
  const stop = startHandoffRunner({ inbox, directors: store, execute, dispatch, warn: () => {},
    roster: () => [{ key: 'fabio', targetKind: 'fx', targetName: 'Fábio', project: 'App', projectName: 'App' }] });
  try {
    await vi.advanceTimersByTimeAsync(4000);
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toMatchObject({ mode: 'build' });
  } finally { stop(); vi.useRealTimers(); }
});

it('mostra as etapas reais da delegação na conversa sem repetir o mesmo estado', () => {
  const store = new DirectorStore();
  const created = store.create(base);
  if (!created.ok) throw new Error('diretor');
  const id = created.director.id;
  expect(store.addDelegation(id, { id: 'd', targetKind: 'fx', targetKey: 'fx:pc:a',
    targetName: 'Fábio', instruction: 'Conferir', auto: true }).ok).toBe(true);
  store.updateDelegation(id, 'd', { status: 'sent' });
  store.updateDelegation(id, 'd', { status: 'working' });
  store.updateDelegation(id, 'd', { status: 'working' });
  store.updateDelegation(id, 'd', { status: 'done', result: 'Conferido' });
  const messages = store.get(id)?.thread ?? [];
  expect(messages.filter(m => m.role === 'system' && m.text.includes('Fábio'))).toHaveLength(2);
  expect(messages.some(m => m.role === 'agent' && m.text === 'Conferido')).toBe(true);
});

describe('Diretoria', () => {
  it('persiste modelo e nível de cada diretor local/remoto sem alterar os demais', async () => {
    const file = await makeFile();
    const store = new DirectorStore(file);
    const pcs = ['local', 'SERVIDOR', 'PC-REMOTO', 'PC-ESCRITORIO'];
    for (const pc of pcs) {
      const created = store.create({
        ...base, pc, pcName: pc, name: pc,
        ref: pc === 'local' ? base.ref : { kind: 'fx', workerId: pc, taskId: `task-${pc}` },
      });
      expect(created.ok).toBe(true);
    }
    for (const pc of pcs) {
      expect(store.update(pc, { modelID: 'gpt-6-luna', effort: 'high' })).toMatchObject({
        modelID: 'gpt-6-luna', effort: 'high', engine: 'codex',
      });
    }
    const reloaded = new DirectorStore(file);
    for (const pc of pcs) {
      expect(reloaded.get(pc)).toMatchObject({
        modelID: 'gpt-6-luna', effort: 'high',
        ref: pc === 'local' ? base.ref : { kind: 'fx', workerId: pc, taskId: `task-${pc}` },
      });
    }
  });
  it('preserva o motor escolhido e recarrega sessões OpenCode', async () => {
    const file = await makeFile();
    const store = new DirectorStore(file);
    const created = store.create(base);
    if (!created.ok) throw new Error('não criou');
    const changed = store.update(created.director.id, {
      engine: 'opencode', modelID: 'muse', providerID: 'opencode', effort: 'high',
      ref: { kind: 'local-opencode', sessionId: 'ses-1' },
    });
    expect(changed).toMatchObject({ engine: 'opencode', modelID: 'muse', effort: 'high' });
    const reloaded = new DirectorStore(file);
    expect(reloaded.get(created.director.id)).toMatchObject({ engine: 'opencode', ref: { kind: 'local-opencode', sessionId: 'ses-1' } });
    expect(reloaded.update(created.director.id, { engine: 'codex', ref: base.ref })).toMatchObject({ engine: 'codex' });
  });
  it('DIR-01: cria no máximo um diretor por computador', async () => {
    const store = new DirectorStore(await makeFile());
    const first = store.create(base);
    expect(first.ok).toBe(true);
    expect(first.ok ? first.director.id : '').toBe('local');
    expect(first.ok ? first.director.modelID : '').toBe('gpt-6.2-sol');
    expect(first.ok ? first.director.effort : '').toBe('medium');
    expect(first.ok ? first.director.autonomy : '').toBe('auto');

    const duplicate = store.create({ ...base, name: 'Outro' });
    expect(duplicate.ok).toBe(false);
  });

  it('DIR-02: exige modelo e nível (não são opcionais)', async () => {
    const store = new DirectorStore(await makeFile());
    expect(store.create({ ...base, modelID: '' }).ok).toBe(false);
    expect(store.create({ ...base, effort: '' }).ok).toBe(false);
    expect(store.create({ ...base, name: '' }).ok).toBe(false);
    expect(store.create({ ...base, ref: { kind: 'fx', workerId: '', taskId: '' } }).ok).toBe(false);
  });

  it('DIR-03: guarda conversa, marca não lido e sobrevive a recarregar', async () => {
    const file = await makeFile();
    const store = new DirectorStore(file);
    const created = store.create(base);
    if (!created.ok) throw new Error('não criou');
    const id = created.director.id;

    store.append(id, { role: 'ceo', text: 'Monte um plano.' });
    const updated = store.append(id, { role: 'director', text: 'Objetivo: entregar.' });
    expect(updated?.thread).toHaveLength(2);
    expect(updated?.unread).toBe(1);
    expect(store.markRead(id)?.unread).toBe(0);

    const reloaded = new DirectorStore(file);
    const director = reloaded.get(id);
    expect(director?.thread.map((m) => m.role)).toEqual(['ceo', 'director']);
    expect(director?.name).toBe('Helena');
  });

  it('DIR-04: atualiza modelo/nível/motor e mantém histórico e delegações', async () => {
    const store = new DirectorStore(await makeFile());
    const created = store.create(base);
    if (!created.ok) throw new Error('não criou');
    const id = created.director.id;
    store.append(id, { role: 'ceo', text: 'oi' });
    const added = store.addDelegation(id, {
      targetKey: 'local:opencode:ses_x', targetKind: 'local-opencode', targetName: 'Júlia',
      project: 'C:\\Projetos\\App', projectName: 'App', instruction: 'Revisar o README',
      complexity: 'low', status: 'proposed',
    });
    if (!added.ok) throw new Error('não adicionou delegação');

    const patched = store.update(id, {
      engine: 'opencode', modelID: 'gpt-6-luna', effort: 'high',
      autonomy: 'auto-simple', economy: true, stateSummary: '[14/12] CEO pediu revisão; delegado a Júlia.',
      ref: { kind: 'local-codex', threadId: 'thread_new', directory: 'C:\\projeto' },
    });
    expect(patched?.engine).toBe('codex');
    expect(patched?.modelID).toBe('gpt-6-luna');
    expect(patched?.effort).toBe('high');
    expect(patched?.autonomy).toBe('auto-simple');
    expect(patched?.economy).toBe(true);
    expect(patched?.stateSummary).toContain('delegado a Júlia');
    expect(patched?.thread).toHaveLength(1);
    expect(patched?.delegations).toHaveLength(1);

    const done = store.updateDelegation(id, added.delegation.id, { status: 'done', result: 'Pronto', summary: 'Resumo: pronto', report: 'Feito.' });
    expect(done?.delegations[0]).toMatchObject({ status: 'done', result: 'Pronto', summary: 'Resumo: pronto', report: 'Feito.' });

    expect(store.remove(id)).toBe(true);
    expect(store.get(id)).toBeUndefined();
  });

  it('FASE 2: persiste aprovação do plano, contexto e classificação de falha', async () => {
    const file = await makeFile();
    const store = new DirectorStore(file);
    const created = store.create(base);
    if (!created.ok) throw new Error('não criou');
    const id = created.director.id;
    const added = store.addDelegation(id, {
      targetKey: 'local:codex:thread-1', targetKind: 'local-codex', targetName: 'Tomás',
      project: 'C:\\Projetos\\APP_MONITOR', projectName: 'APP Monitor',
      instruction: 'Corrigir alertas falsos', mode: 'build',
      originalRequest: 'Corrigir os avisos inconsistentes mantendo os 15 timeouts reais.',
      acceptanceCriteria: 'Alertas sem falso positivo e 15 timeouts preservados.',
      approval: { approvedBy: 'CEO', approvedAt: 1766400000000, plan: 'Ler governança, ajustar auditoria_projetos.py e validar.' },
      complexity: 'high', status: 'proposed',
    });
    if (!added.ok) throw new Error('não adicionou delegação');
    const failed = store.updateDelegation(id, added.delegation.id, {
      status: 'failed', error: 'Sem permissão de escrita na pasta do projeto.', failureKind: 'permission',
    });
    expect(failed?.delegations[0]).toMatchObject({
      status: 'failed', failureKind: 'permission',
      originalRequest: 'Corrigir os avisos inconsistentes mantendo os 15 timeouts reais.',
      acceptanceCriteria: 'Alertas sem falso positivo e 15 timeouts preservados.',
      approval: { approvedBy: 'CEO', approvedAt: 1766400000000 },
    });
    const reloaded = new DirectorStore(file).get(id)?.delegations[0];
    expect(reloaded?.approval?.plan).toContain('auditoria_projetos.py');
    expect(reloaded?.failureKind).toBe('permission');
  });

  it('FASE 2: descarta aprovação incompleta e failureKind inválido', async () => {
    const store = new DirectorStore(await makeFile());
    const created = store.create(base);
    if (!created.ok) throw new Error('não criou');
    const added = store.addDelegation(created.director.id, {
      targetKey: 'local:codex:thread-1', targetKind: 'local-codex', targetName: 'Tomás',
      project: 'C:\\Projetos\\App', instruction: 'Revisar', status: 'proposed',
      approval: { approvedBy: '', plan: 'Plano' }, failureKind: 'inventado',
    });
    if (!added.ok) throw new Error('não adicionou delegação');
    expect(added.delegation.approval).toBeUndefined();
    expect(added.delegation.failureKind).toBeUndefined();
    expect(store.addDelegation(created.director.id, {
      targetKey: 'local:codex:thread-2', targetKind: 'local-codex', targetName: 'Tomás',
      project: 'C:\\Projetos\\App', instruction: 'Outra', status: 'proposed',
      approval: { approvedBy: 'CEO', plan: '' },
    })).toMatchObject({ ok: true });
  });
});

describe('Documentação de projetos', () => {
  it('DOC-01: salva, acrescenta seção e recarrega', async () => {
    const file = await makeFile('project-docs.json');
    const store = new ProjectDocStore(file);
    const saved = store.save('C:\\Projetos\\App', '# Doc\nObjetivo: X', 'App');
    expect(saved?.text).toContain('Objetivo: X');

    const appended = store.append('C:\\Projetos\\App', 'Entrega 12/12', '- Feito');
    expect(appended?.text).toContain('## Entrega 12/12');
    expect(appended?.text).toContain('- Feito');

    const reloaded = new ProjectDocStore(file);
    expect(reloaded.get('C:\\Projetos\\App')?.text).toContain('## Entrega 12/12');
    expect(reloaded.get('C:\\Projetos\\App')).toBeTruthy();
  });
});

it('reserva por sessão entre abas, mantém FIFO e libera outras sessões', async () => {
  const file = await makeFile();
  const store = new DirectorStore(file);
  const created = store.create(base);
  if (!created.ok) throw new Error('diretor');
  const id = created.director.id;
  for (const [key, sessionId] of [['a', 's'], ['b', 's'], ['c', 'outro']]) {
    expect(store.addDelegation(id, { id: key, targetKind: 'local-opencode', targetKey: key,
      sessionId, instruction: key, mode: 'plan', auto: true }).ok).toBe(true);
  }
  const claim = (key: string) => store.updateDelegation(id, key, { status: 'sent' });
  expect(claim('b')).toBeUndefined();
  expect(claim('a')).toBeDefined();
  expect(claim('a')).toBeUndefined();
  expect(claim('b')).toBeUndefined();
  expect(claim('c')).toBeDefined();
  expect(store.updateDelegation(id, 'a', { status: 'done', result: '' })).toBeUndefined();
  expect(store.updateDelegation(id, 'a', { status: 'done', result: 'ok' })).toBeDefined();
  expect(store.updateDelegation(id, 'a', { status: 'done', result: 'outro' })).toBeUndefined();
  expect(claim('b')).toBeDefined();
  expect(new DirectorStore(file).get(id)?.delegations[1].mode).toBe('plan');
});

it('RESIDUAL 1: reserva atômica em dispatching, transições e trava de terminais', async () => {
  const file = await makeFile();
  const store = new DirectorStore(file);
  const created = store.create(base);
  if (!created.ok) throw new Error('diretor');
  const id = created.director.id;
  for (const [key, sessionId] of [['a', 's'], ['b', 's'], ['c', 'outro'], ['d', 'outro2']]) {
    expect(store.addDelegation(id, { id: key, targetKind: 'local-opencode', targetKey: key,
      sessionId, instruction: key, mode: 'plan', auto: true }).ok).toBe(true);
  }
  const reserve = (key: string) => store.updateDelegation(id, key, { status: 'dispatching', startedAt: 10 });
  expect(reserve('a')).toBeDefined();
  expect(store.get(id)?.delegations.find(d => d.id === 'a')?.status).toBe('dispatching');
  // Mesmo alvo/sessão fica bloqueado por reserva em dispatching; outra sessão libera.
  expect(reserve('b')).toBeUndefined();
  expect(reserve('c')).toBeDefined();
  // Nova reserva em dispatching não é reaplicada sobre si mesma.
  expect(store.updateDelegation(id, 'a', { status: 'dispatching' })).toBeUndefined();
  // Duplicidade de instrução ativa também considera dispatching.
  expect(store.addDelegation(id, { targetKind: 'local-opencode', targetKey: 'a',
    sessionId: 's', instruction: 'a', mode: 'plan', auto: true }).ok).toBe(false);
  // dispatching -> sent -> working -> done
  expect(store.updateDelegation(id, 'a', { status: 'sent', error: '' })).toBeDefined();
  expect(store.updateDelegation(id, 'a', { status: 'working' })).toBeDefined();
  expect(store.updateDelegation(id, 'a', { status: 'done', result: 'ok' })).toBeDefined();
  // Trava de terminal mantida.
  expect(store.updateDelegation(id, 'a', { status: 'failed', error: 'tarde' })).toBeUndefined();
  expect(store.updateDelegation(id, 'a', { status: 'dispatching' })).toBeUndefined();
  // dispatching -> proposed (rollback) -> dispatching -> failed
  expect(store.updateDelegation(id, 'c', { status: 'proposed' })).toBeDefined();
  expect(store.updateDelegation(id, 'c', { status: 'dispatching', startedAt: 20 })).toBeDefined();
  expect(store.updateDelegation(id, 'c', { status: 'failed', error: 'falha explícita', failureKind: 'transport' })).toBeDefined();
  // dispatching -> working direto
  expect(reserve('d')).toBeDefined();
  expect(store.updateDelegation(id, 'd', { status: 'working' })).toBeDefined();
  const reloaded = new DirectorStore(file).get(id);
  expect(reloaded?.delegations.find(d => d.id === 'c')).toMatchObject({ status: 'failed', failureKind: 'transport' });
  expect(reloaded?.delegations.find(d => d.id === 'd')?.status).toBe('working');
});

it('fila do CEO impede dupla reserva e não duplica o histórico após reinício', async () => {
  const store = new DirectorStore(await makeFile());
  const created = store.create(base);
  if (!created.ok) throw new Error('diretor');
  const id = created.director.id;
  const path = await makeFile('inbox.json');
  let inbox = new DirectorInbox(path);
  const act = (action: string, key = 'a') => applyInboxCommand(inbox, store, id, { action, key, text: key });
  expect(act('enqueue')).toBe(true);
  expect(act('enqueue', 'b')).toBe(true);
  expect(act('claim', 'b')).toBe(false);
  expect(act('claim')).toBe(true);
  expect(act('claim')).toBe(false);
  inbox = new DirectorInbox(path);
  expect(act('claim')).toBe(false);
  expect(act('retry')).toBe(true);
  expect(act('claim')).toBe(true);
  expect(store.get(id)?.thread.filter(m => m.role === 'ceo')).toHaveLength(1);
  expect(act('complete')).toBe(true);
  expect(act('enqueue')).toBe(false);
  expect(act('claim', 'b')).toBe(true);
  const head = inbox.list(id)[0];
  inbox.put(id, { ...head, startedAt: Date.now() - 31 * 60_000 });
  expect(listInbox(inbox, id)[0].status).toBe('failed');
  expect(act('discard', 'b')).toBe(true);
  expect(inbox.list(id)).toEqual([]);
});

it('evita delegar novamente a mesma instrução ativa ao mesmo agente', async () => {
  const store = new DirectorStore(await makeFile());
  const created = store.create(base);
  if (!created.ok) throw new Error('diretor indisponível');
  const id = created.director.id;
  const task = { targetKind: 'local-opencode', targetKey: 'agente', project: 'C:\\Projeto',
    instruction: 'Conferir baixa da nota', status: 'proposed', auto: true };
  expect(store.addDelegation(id, task).ok).toBe(true);
  expect(store.addDelegation(id, { ...task, instruction: '  CONFERIR  baixa da nota ' }).ok).toBe(false);
  expect(store.addDelegation(id, { ...task, instruction: 'Conferir outra nota' }).ok).toBe(true);
  expect(store.get(id)?.delegations).toHaveLength(2);
});

it('mantém a falha para revisão sem bloquear a mensagem seguinte', async () => {
  const store = new DirectorStore(await makeFile());
  const created = store.create(base);
  if (!created.ok) throw new Error('diretor indisponível');
  const id = created.director.id;
  const inbox = new DirectorInbox(await makeFile('inbox.json'));
  const act = (action: string, key: string) => applyInboxCommand(inbox, store, id, { action, key, text: key });
  expect(act('enqueue', 'a')).toBe(true);
  expect(act('enqueue', 'b')).toBe(true);
  expect(act('claim', 'a')).toBe(true);
  expect(act('fail', 'a')).toBe(true);
  expect(act('claim', 'b')).toBe(true);
  expect(act('retry', 'a')).toBe(false);
  expect(act('complete', 'b')).toBe(true);
  expect(inbox.list(id)[0].status).toBe('failed');
  expect(act('retry', 'a')).toBe(true);
});

it('recupera envio abandonado sem repetir trabalho de resultado desconhecido', async () => {
  const store = new DirectorStore(await makeFile());
  const created = store.create(base);
  if (!created.ok) throw new Error('diretor indisponível');
  const id = created.director.id;
  const inbox = new DirectorInbox(await makeFile('inbox.json'));
  inbox.put(id, { id: 'a', text: 'primeira', status: 'sending', recorded: true, createdAt: 1, startedAt: 2 });
  inbox.put(id, { id: 'b', text: 'segunda', status: 'pending', recorded: false, createdAt: 3 });
  expect(repairDirectorInbox(inbox, id, DIRECTOR_SEND_TIMEOUT_MS + 3)).toBe(1);
  expect(inbox.list(id)[0]).toMatchObject({ status: 'failed', dispatchStarted: true, error: 'timeout' });
  expect(applyInboxCommand(inbox, store, id, { action: 'retry', key: 'a' })).toBe(false);
  expect(applyInboxCommand(inbox, store, id, { action: 'claim', key: 'b' })).toBe(true);
  expect(repairDirectorInbox(inbox, id, DIRECTOR_SEND_TIMEOUT_MS + 3)).toBe(0);
});

it('encaminha entre diretores, devolve a resposta e bloqueia ciclos', async () => {
  const store = new DirectorStore(await makeFile());
  const a = store.create(base);
  const b = store.create({ ...base, pc: 'srv', pcName: 'SRV', name: 'ORION',
    ref: { kind: 'fx', workerId: 'srv', taskId: 'task' } });
  if (!a.ok || !b.ok) throw new Error('diretores indisponíveis');
  const inbox = new DirectorInbox(await makeFile('handoff.json'));
  const source = a.director.id, target = b.director.id;
  const act = (id: string, action: string, key: string, text = '', targetId?: string) =>
    applyInboxCommand(inbox, store, id, { action, key, text, targetId });
  expect(act(source, 'enqueue', 'q', 'Passe ao diretor')).toBe(true);
  expect(act(source, 'claim', 'q')).toBe(true);
  expect(act(source, 'handoff', 'q', 'Confira a solicitação', target)).toBe(true);
  expect(act(source, 'handoff', 'q', 'Confira a solicitação', target)).toBe(true);
  const child = inbox.list(target)[0];
  expect(child.text).toContain('Solicitação encaminhada por');
  expect(inbox.list(target)).toHaveLength(1);
  expect(act(target, 'claim', child.id)).toBe(true);
  expect(act(target, 'handoff', child.id, 'Voltar', source)).toBe(false);
  expect(act(target, 'complete', child.id, 'Conferência concluída')).toBe(true);
  expect(store.get(source)?.thread.at(-1)).toMatchObject({ role: 'director', author: 'ORION', text: 'Conferência concluída' });
  expect(act(source, 'complete', 'q')).toBe(true);
});

it('entrega encaminhamento pelo servidor sem aba aberta e devolve uma única resposta', async () => {
  const store = new DirectorStore(await makeFile());
  const a = store.create(base);
  const b = store.create({ ...base, pc: 'srv', pcName: 'SRV', name: 'ORION',
    ref: { kind: 'fx', workerId: 'srv', taskId: 'task' } });
  if (!a.ok || !b.ok) throw new Error('diretores indisponíveis');
  const inbox = new DirectorInbox(await makeFile('inbox.json'));
  const source = a.director.id, target = b.director.id;
  expect(inbox.put(target, { id: 'handoff_test', text: 'Confirme', status: 'pending', recorded: false,
    createdAt: Date.now(), handoff: { sourceId: source, targetId: target, chain: [source, target] } })).toBeTruthy();
  const execute = vi.fn(async () => 'Recebido');
  vi.useFakeTimers();
  const stop = startHandoffRunner({ inbox, directors: store, execute, warn: () => {} });
  try {
    await vi.advanceTimersByTimeAsync(4000);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(inbox.list(target)).toHaveLength(0);
    expect(store.get(source)?.thread.at(-1)).toMatchObject({ role: 'director', author: 'ORION', text: 'Recebido' });
  } finally { stop(); vi.useRealTimers(); }
});

it('preserva o retorno integral do agente no thread mesmo com resumo curto', async () => {
  const store = new DirectorStore(await makeFile());
  const created = store.create(base);
  if (!created.ok) throw new Error('diretor indisponível');
  const id = created.director.id;
  const added = store.addDelegation(id, {
    id: 'integral', targetKind: 'fx', targetKey: 'fx:srv:agente', targetName: 'João',
    project: 'C:\\LojaApp', projectName: 'LojaApp', instruction: 'Planejar reestruturação',
    status: 'proposed', auto: true, mode: 'plan',
  });
  if (!added.ok) throw new Error('delegação indisponível');
  const full = 'FX_STATUS=OK\nResumo: plano completo.\n' + 'Fase detalhada com evidências e critérios.\n'.repeat(120);
  const updated = store.updateDelegation(id, 'integral', {
    status: 'done', result: full, summary: 'Resumo: plano completo.', finishedAt: Date.now(),
  });
  const returned = updated?.thread.findLast((message) => message.role === 'agent' && message.delegationId === 'integral');
  expect(returned?.text).toContain('Fase detalhada com evidências e critérios.');
  expect(returned?.text.length).toBeGreaterThan(1_800);
  expect(updated?.delegations[0].summary).toBe('Resumo: plano completo.');
});

it('não reanexa retorno/relato de delegação antiga com data de hoje e limpa artefatos antigos ao carregar', async () => {
  const file = await makeFile();
  const old = Date.now() - 3 * 24 * 60 * 60_000;
  const now = Date.now();
  await writeFile(file, JSON.stringify({ version: 4, directors: [{
    ...base, thread: [
      { role: 'agent', kind: 'return', text: 'Antigo recuperado', delegationId: 'old', at: now },
      { role: 'director', kind: 'report', text: 'Relato antigo recuperado', delegationId: 'old', at: now },
      { role: 'agent', kind: 'return', text: 'Retorno legítimo', delegationId: 'new', at: old + 1_000 },
    ],
    delegations: [
      { id: 'old', targetKey: 'k', targetKind: 'fx', targetName: 'Agente', project: 'P', projectName: 'P', instruction: 'x', status: 'done', auto: true, round: 1, chainId: 'old', createdAt: old, finishedAt: old, result: 'Resultado' },
      { id: 'new', targetKey: 'k2', targetKind: 'fx', targetName: 'Agente', project: 'P', projectName: 'P', instruction: 'y', status: 'done', auto: true, round: 1, chainId: 'new', createdAt: old, finishedAt: old, result: 'Resultado 2' },
    ],
  }] }), 'utf8');
  const store = new DirectorStore(file);
  const thread = store.get(base.pc)?.thread ?? [];
  expect(thread.map(message => message.text)).toEqual(['Retorno legítimo']);
});

it('persiste diretor Claude local com sessão opcional e infere o motor pelo vínculo', async () => {
  const file = await makeFile();
  const store = new DirectorStore(file);
  const created = store.create({
    pc: 'srv', pcName: 'SRV', name: 'ORION', engine: 'claude', modelID: 'sonnet', effort: 'medium', mode: 'plan',
    directory: 'C:\\Users\\usuario\\Projetos', ref: { kind: 'local-claude', directory: 'C:\\Users\\usuario\\Projetos' },
  });
  if (!created.ok) throw new Error('diretor indisponível');
  expect(created.director.engine).toBe('claude');
  expect(created.director.ref).toEqual({ kind: 'local-claude', directory: 'C:\\Users\\usuario\\Projetos' });
  const updated = store.update(created.director.id, { ref: { kind: 'local-claude', threadId: 'abc-123', directory: 'C:\\Users\\usuario\\Projetos' } });
  expect(updated?.ref).toEqual({ kind: 'local-claude', threadId: 'abc-123', directory: 'C:\\Users\\usuario\\Projetos' });
  expect(new DirectorStore(file).get(created.director.id)?.engine).toBe('claude');
});

it('permite configurar o modo Planejar/Executar do próprio diretor', async () => {
  const store = new DirectorStore(await makeFile());
  const created = store.create({ ...base, mode: 'plan' });
  if (!created.ok) throw new Error('diretor indisponível');
  expect(store.update(created.director.id, { mode: 'build' })?.mode).toBe('build');
  expect(store.update(created.director.id, { mode: 'plan' })?.mode).toBe('plan');
});

it('registra relato/documentação em delegação já concluída sem reabrir o estado terminal', async () => {
  const file = await makeFile();
  const store = new DirectorStore(file);
  const created = store.create({ ...base, pc: 'srv', pcName: 'SRV', name: 'ORION', ref: base.ref });
  if (!created.ok) throw new Error('diretor indisponível');
  const id = created.director.id;
  expect(store.addDelegation(id, { id: 'd', targetKind: 'fx', targetKey: 'fx:srv:agente', targetName: 'Agente',
    project: 'C:\\P', projectName: 'P', instruction: 'Executar', auto: true, mode: 'build' }).ok).toBe(true);
  expect(store.updateDelegation(id, 'd', { status: 'dispatching' })).toBeDefined();
  expect(store.updateDelegation(id, 'd', { status: 'working' })).toBeDefined();
  expect(store.updateDelegation(id, 'd', { status: 'done', result: 'Resultado integral' })).toBeDefined();
  const patched = store.updateDelegation(id, 'd', { report: 'Relato final', docRecorded: true });
  expect(patched?.delegations[0]).toMatchObject({ status: 'done', report: 'Relato final', docRecorded: true });
  expect(store.updateDelegation(id, 'd', { status: 'failed', error: 'tarde' })).toBeUndefined();
  const reloaded = new DirectorStore(file).get(id)?.delegations[0];
  expect(reloaded).toMatchObject({ status: 'done', report: 'Relato final', docRecorded: true });
});

it('guarda a espera do agente ocupado na proposta e limpa ao iniciar o envio', async () => {
  const file = await makeFile();
  const store = new DirectorStore(file);
  const created = store.create(base);
  if (!created.ok) throw new Error('diretor indisponível');
  const id = created.director.id;
  expect(store.addDelegation(id, { id: 'fila', targetKind: 'fx', targetKey: 'fx:srv:task', targetName: 'João',
    project: 'C:\\LojaApp', projectName: 'LojaApp', instruction: 'Revisar', auto: false, mode: 'build' }).ok).toBe(true);
  const waiting = store.updateDelegation(id, 'fila', {
    status: 'proposed', auto: true, waitingFor: 'João está em execução. O pedido ficou na fila.', error: '',
  });
  expect(waiting?.delegations.find((item) => item.id === 'fila')).toMatchObject({
    status: 'proposed', auto: true, waitingFor: 'João está em execução. O pedido ficou na fila.',
  });
  expect(new DirectorStore(file).get(id)?.delegations.find((item) => item.id === 'fila')?.waitingFor).toBe('João está em execução. O pedido ficou na fila.');
  const dispatched = store.updateDelegation(id, 'fila', { status: 'dispatching', manualDispatch: true });
  expect(dispatched?.delegations.find((item) => item.id === 'fila')?.waitingFor).toBeUndefined();
});

it('permite reparar falha incorreta para concluída apenas com allowRepair', async () => {
  const store = new DirectorStore(await makeFile());
  const created = store.create(base);
  if (!created.ok) throw new Error('diretor indisponível');
  const id = created.director.id;
  expect(store.addDelegation(id, { id: 'rep', targetKind: 'fx', targetKey: 'fx:srv:t', targetName: 'João',
    project: 'C:\\LojaApp', projectName: 'LojaApp', instruction: 'Revisar', auto: true, mode: 'build' }).ok).toBe(true);
  expect(store.updateDelegation(id, 'rep', { status: 'dispatching' })).toBeDefined();
  expect(store.updateDelegation(id, 'rep', { status: 'working' })).toBeDefined();
  expect(store.updateDelegation(id, 'rep', { status: 'failed', error: 'O agente respondeu sem confirmar o resultado (FX_STATUS ausente): FX_STATUS=CONCLUIDO' })).toBeDefined();
  expect(store.updateDelegation(id, 'rep', { status: 'done', result: 'Resumo: feito' })).toBeUndefined();
  const repaired = store.updateDelegation(id, 'rep', { status: 'done', result: 'Resumo: feito', error: '', failureKind: '' }, { allowRepair: true });
  const fixed = repaired?.delegations.find((item) => item.id === 'rep');
  expect(fixed).toMatchObject({ status: 'done', result: 'Resumo: feito' });
  expect(fixed?.error).toBeUndefined();
});
