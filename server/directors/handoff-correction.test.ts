import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startHandoffRunner, type HandoffTarget } from './handoff-runner';
import { DirectorInbox } from './inbox';
import { applyInboxCommand } from './inbox-commands';
import { DirectorStore } from './store';

const roots: string[] = [];
async function makeFile(name = 'directors.json') {
  const root = await mkdtemp(join(tmpdir(), 'fx-handoff-'));
  roots.push(root);
  return join(root, name);
}

afterEach(async () => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const base = {
  pc: 'local', pcName: 'NOTEBOOK', name: 'Helena', engine: 'codex' as const,
  modelID: 'gpt-test', effort: 'medium', mode: 'plan' as const,
  directory: 'C:\\Projetos\\App',
  ref: { kind: 'local-codex' as const, threadId: 'thread-1', directory: 'C:\\Projetos\\App' },
};

function createDirector(store: DirectorStore, id: string, name: string) {
  const result = store.create({
    ...base, pc: id, pcName: id.toUpperCase(), name,
    ref: { kind: 'fx' as const, workerId: id, taskId: 'task-' + id },
  });
  if (!result.ok) throw new Error(result.error);
  return result.director;
}

const target: HandoffTarget = {
  key: 'fx:srv:task-agente', targetKind: 'fx', targetName: 'Agente Relatório',
  project: 'C:\\Projetos\\Relatorio', projectName: 'Relatorio',
  workerId: 'srv', taskId: 'task-agente', engine: 'codex', status: 'idle',
};

function delegationReply(extra = '') {
  return [
    'Vou pedir ao agente responsável.' + (extra ? ' ' + extra : ''),
    '```delegacao',
    JSON.stringify({
      alvo: 'Agente Relatório', projeto: 'Relatorio',
      instrucao: 'Corrigir o bug do relatório mensal', complexidade: 'medium', modo: 'build',
    }),
    '```',
  ].join('\n');
}

function putHandoff(inbox: DirectorInbox, targetId: string, sourceId: string, chain: string[], text: string) {
  expect(inbox.put(targetId, {
    id: 'handoff_corr_' + targetId, text, createdAt: Date.now(), status: 'pending', recorded: false,
    handoff: { sourceId, targetId, chain },
  })).toBeTruthy();
}

describe('Handoff de correção entre PCs', () => {
  it('não dispara execução se o diretor sugerir delegação em consulta de status', async () => {
    const store = new DirectorStore(await makeFile());
    const director = createDirector(store, 'srv', 'ORION');
    const inbox = new DirectorInbox('');
    inbox.put(director.id, { id: 'status-only', text: 'Qual o status do relatório?',
      createdAt: Date.now(), status: 'pending', recorded: false });
    const dispatch = vi.fn(async () => ({ result: 'FX_STATUS=OK\nResumo: feito' }));
    vi.useFakeTimers();
    const stop = startHandoffRunner({ inbox, directors: store, roster: () => [target],
      execute: async () => delegationReply(), dispatch, warn: () => {} });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(dispatch).not.toHaveBeenCalled();
      expect(store.get(director.id)?.delegations).toHaveLength(0);
    } finally { stop(); }
  });
  it('pedido de estruturar/configurar força Executar mesmo se o diretor propuser modo plan', async () => {
    const store = new DirectorStore(await makeFile());
    const director = createDirector(store, 'srv', 'ORION');
    const inbox = new DirectorInbox('');
    inbox.put(director.id, { id: 'estruturar', text: 'VAMOS ESTRUTURAR AGORA NO PROGRAMA O FLUXO DE PRODUCAO. EU SOU O CRIADOR E NAO O CLIENTE, ENTAO EU CRIO A FERRAMENTA E A TORNO USUAL', createdAt: Date.now(), status: 'pending', recorded: false });
    const dispatch = vi.fn(async (_input: import('./handoff-runner').HandoffDispatchInput) => ({ result: 'FX_STATUS=OK\nResumo: estruturado.' }));
    vi.useFakeTimers();
    const stop = startHandoffRunner({ inbox, directors: store, roster: () => [target], dispatch,
      execute: async () => ['Vou pedir ao agente responsável.', '```delegacao',
        JSON.stringify({ alvo: 'Agente Relatório', projeto: 'Relatorio', instrucao: 'Estruturar fluxo', complexidade: 'high', modo: 'plan' }), '```'].join('\n'),
      warn: () => {} });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(dispatch).toHaveBeenCalledOnce();
      expect(dispatch.mock.calls[0][0].mode).toBe('build');
    } finally { stop(); }
  });

  it('não delega quando o pedido diz para primeiro desenvolver o processo e só depois delegar', async () => {
    const store = new DirectorStore(await makeFile());
    const director = createDirector(store, 'srv', 'ORION');
    const inbox = new DirectorInbox('');
    const text = 'ORION O JOAO JA ESTA RODANDO UMA ALTERACAO NO BANCO, AGORA PRECISO DE OUTRO AGENTE PRA TRATAR A TELA DE PRODUCAO.\nAQUI TEMOS PRIMEIRO EU E VOCE DESENVOLVER O PROCESSO E DEPOIS DELEGAR A ALGUM AGENTE OK?';
    inbox.put(director.id, { id: 'primeiro-processo', text, createdAt: Date.now(), status: 'pending', recorded: false });
    const dispatch = vi.fn(async () => ({ result: 'FX_STATUS=OK\nResumo: feito' }));
    vi.useFakeTimers();
    const stop = startHandoffRunner({ inbox, directors: store, roster: () => [target],
      execute: async () => delegationReply(), dispatch, warn: () => {} });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(dispatch).not.toHaveBeenCalled();
      expect(store.get(director.id)?.delegations).toHaveLength(0);
      expect(store.get(director.id)?.thread.some(m => m.text.includes('Nenhuma tarefa foi enviada'))).toBe(true);
    } finally { stop(); }
  });

  it('não delega a alvo ocupado: pede outro agente ocioso e conclui sem marcar falha', async () => {
    const store = new DirectorStore(await makeFile());
    const director = createDirector(store, 'srv', 'ORION');
    const inbox = new DirectorInbox('');
    inbox.put(director.id, { id: 'outro-agente', text: 'Ajuste a tela de produção do painel', createdAt: Date.now(), status: 'pending', recorded: false });
    const busyTarget: HandoffTarget = { ...target, key: 'fx:srv:task-busy', targetName: 'Agente Ocupado', taskId: 'task-busy', status: 'working' };
    const idleTarget: HandoffTarget = { ...target, key: 'fx:srv:task-idle', targetName: 'Agente Ocioso', taskId: 'task-idle', status: 'idle' };
    const roster = () => [busyTarget, idleTarget];
    const execute = vi.fn()
      .mockResolvedValueOnce([
        'Vou pedir ao agente responsável.',
        '```delegacao',
        JSON.stringify({ alvo: 'Agente Ocupado', projeto: 'Relatorio', instrucao: 'Ajustar painel', complexidade: 'medium', modo: 'build' }),
        '```',
      ].join('\n'))
      .mockResolvedValueOnce([
        'Vou pedir ao agente ocioso.',
        '```delegacao',
        JSON.stringify({ alvo: 'Agente Ocioso', projeto: 'Relatorio', instrucao: 'Ajustar painel', complexidade: 'medium', modo: 'build' }),
        '```',
      ].join('\n'));
    const dispatch = vi.fn(async (_input: import('./handoff-runner').HandoffDispatchInput) => ({ result: 'FX_STATUS=OK\nResumo: Ajustado.' }));
    vi.useFakeTimers();
    const stop = startHandoffRunner({ inbox, directors: store, roster, execute, dispatch, warn: () => {} });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(execute).toHaveBeenCalledTimes(2);
      expect(dispatch).toHaveBeenCalledOnce();
      expect(dispatch.mock.calls[0][0].target.key).toBe('fx:srv:task-idle');
    } finally { stop(); }
  });

  it('se o diretor insistir em alvo ocupado, responde aguardar sem falhar delegação', async () => {
    const store = new DirectorStore(await makeFile());
    const director = createDirector(store, 'srv', 'ORION');
    const inbox = new DirectorInbox('');
    inbox.put(director.id, { id: 'insiste-ocupado', text: 'Ajuste a tela de produção do painel', createdAt: Date.now(), status: 'pending', recorded: false });
    const busyTarget: HandoffTarget = { ...target, status: 'working' };
    const dispatch = vi.fn();
    vi.useFakeTimers();
    const stop = startHandoffRunner({ inbox, directors: store, roster: () => [busyTarget],
      execute: async () => delegationReply(), dispatch, warn: () => {} });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(dispatch).not.toHaveBeenCalled();
      expect(store.get(director.id)?.delegations).toHaveLength(0);
      const history = store.get(director.id)?.thread.map(m => m.text).join('\n') ?? '';
      expect(history).toContain('ocupado');
      expect(history).toContain('aguarde o turno atual');
    } finally { stop(); }
  });

  it('não aceita uma afirmação de encaminhamento sem delegação real', async () => {
    const store = new DirectorStore(await makeFile());
    const director = createDirector(store, 'srv', 'ORION');
    const inbox = new DirectorInbox('');
    inbox.put(director.id, { id: 'retry-block', text: 'Encaminhe ao agente a correção.',
      createdAt: Date.now(), status: 'pending', recorded: false });
    const execute = vi.fn().mockResolvedValueOnce('O agente já conferiu.')
      .mockResolvedValueOnce(delegationReply());
    const dispatch = vi.fn(async () => ({ result: 'FX_STATUS=OK\nResumo: Corrigido.' }));
    vi.useFakeTimers();
    const stop = startHandoffRunner({ inbox, directors: store, roster: () => [target],
      execute, dispatch, warn: () => {} });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(execute).toHaveBeenCalledTimes(2);
      expect(dispatch).toHaveBeenCalledOnce();
    } finally { stop(); }
  });
  it('encaminha pedido explícito, registra o ciclo e devolve o resultado à conversa', async () => {
    const store = new DirectorStore(await makeFile());
    const created = store.create({ ...base, pc: 'srv', pcName: 'SRV', name: 'ORION', autonomy: 'confirm',
      ref: { kind: 'fx', workerId: 'srv', taskId: 'director-task' } });
    if (!created.ok) throw new Error(created.error);
    const inbox = new DirectorInbox('');
    inbox.put(created.director.id, { id: 'trace-test', text: 'Encaminhe ao agente a correção do relatório.',
      createdAt: Date.now(), status: 'pending', recorded: false });
    const events: Array<{ kind: string; trace?: string }> = [];
    const dispatch = vi.fn(async () => ({ result: 'FX_STATUS=OK\nResumo: Relatório corrigido.' }));
    vi.useFakeTimers();
    const stop = startHandoffRunner({ inbox, directors: store, roster: () => [target],
      execute: async () => delegationReply(), dispatch, audit: event => events.push(event), warn: () => {} });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(dispatch).toHaveBeenCalledOnce();
      expect(events.map(e => e.kind)).toEqual(['accepted', 'started', 'forwarded', 'accepted']);
      expect(events.every(e => e.trace === 'trace-test')).toBe(true);
      expect(store.get(created.director.id)?.thread.some(m => m.role === 'agent' && m.kind === 'return' && m.text.includes('Relatório corrigido'))).toBe(true);
      expect(inbox.list(created.director.id)).toHaveLength(0);
    } finally { stop(); }
  });
  it('processa pedido direto do CEO sem depender da aba de Conversas', async () => {
    const store = new DirectorStore(await makeFile());
    const director = createDirector(store, 'srv', 'ORION');
    const inbox = new DirectorInbox('');
    inbox.put(director.id, { id: 'direct_1', text: 'Investigue a lentidão', createdAt: Date.now(), status: 'pending', recorded: false });
    const execute = vi.fn(async () => 'Vou verificar a lentidão.');
    vi.useFakeTimers();
    const stop = startHandoffRunner({ inbox, directors: store, execute, warn: () => {} });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(inbox.list(director.id)).toHaveLength(0);
      expect(store.get(director.id)?.thread.at(-1)).toMatchObject({ role: 'director', text: 'Vou verificar a lentidão.' });
    } finally { stop(); }
  });
  it('consulta não executa e devolve resposta textual ao remetente', async () => {
    const store = new DirectorStore(await makeFile());
    const a = createDirector(store, 'a', 'ATLAS');
    createDirector(store, 'srv', 'ORION');
    const inbox = new DirectorInbox('');
    putHandoff(inbox, 'srv', a.id, [a.id, 'srv'], 'Qual o status do relatório?');
    const execute = vi.fn(async (..._args: unknown[]) => 'Relatório em dia.');
    const dispatch = vi.fn();
    vi.useFakeTimers();
    const stop = startHandoffRunner({
      inbox, directors: store, roster: () => [target], execute, dispatch, warn: () => {},
    });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(execute).toHaveBeenCalledTimes(1);
      expect(execute.mock.calls[0][2]).toMatchObject({ intent: 'consulta' });
      expect(dispatch).not.toHaveBeenCalled();
      expect(inbox.list('srv')).toHaveLength(0);
      expect(store.get('srv')?.delegations).toHaveLength(0);
      const returns = store.get(a.id)?.thread.filter(m => m.kind === 'return') ?? [];
      expect(returns.at(-1)).toMatchObject({ role: 'director', author: 'ORION', text: 'Relatório em dia.' });
    } finally { stop(); }
  });

  it('correção com bloco delegacao registra delegação, dispara execução e entrega done aos ancestors', async () => {
    const store = new DirectorStore(await makeFile());
    const a = createDirector(store, 'a', 'ATLAS');
    const b = createDirector(store, 'b', 'ORION');
    createDirector(store, 'srv', 'VEGA');
    const inbox = new DirectorInbox('');
    putHandoff(inbox, 'srv', b.id, [a.id, b.id, 'srv'], 'Corrija o bug do relatório mensal');
    const execute = vi.fn(async (..._args: unknown[]) => delegationReply());
    const dispatch = vi.fn(async ({ update }: Parameters<NonNullable<Parameters<typeof startHandoffRunner>[0]['dispatch']>>[0]) => {
      update({ status: 'working' });
      return { result: 'FX_STATUS=OK\nResumo: Bug corrigido e testado.\nEntregas/arquivos: relatorio.ts' };
    });
    vi.useFakeTimers();
    const stop = startHandoffRunner({
      inbox, directors: store, roster: () => [target], execute, dispatch, warn: () => {},
    });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(execute.mock.calls[0][2]).toMatchObject({ intent: 'correcao' });
      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch.mock.calls[0][0]).toMatchObject({
        target: { key: target.key }, mode: 'build', instruction: 'Corrigir o bug do relatório mensal',
      });
      const delegation = store.get('srv')?.delegations[0];
      expect(delegation).toMatchObject({
        status: 'done', targetKey: target.key, mode: 'build', handoffAncestors: [a.id, b.id],
      });
      expect(delegation?.result).toContain('Bug corrigido e testado.');
      expect(inbox.list('srv')).toHaveLength(0);
      for (const ancestor of [a.id, b.id]) {
        const returns = store.get(ancestor)?.thread.filter(m => m.delegationId === 'handoff-result:' + delegation?.id) ?? [];
        expect(returns).toHaveLength(1);
        expect(returns[0].text).toContain('Bug corrigido e testado.');
      }
    } finally { stop(); }
  });

  it('falha de permissão/erro do agente marca failed e entrega a causa ao ancestor', async () => {
    const store = new DirectorStore(await makeFile());
    const a = createDirector(store, 'a', 'ATLAS');
    createDirector(store, 'srv', 'ORION');
    const inbox = new DirectorInbox('');
    putHandoff(inbox, 'srv', a.id, [a.id, 'srv'], 'Corrija o bug do relatório mensal');
    const execute = vi.fn(async (..._args: unknown[]) => delegationReply());
    const dispatch = vi.fn(async () => { throw new Error('Permissão negada: agente bloqueado pelo projeto.'); });
    vi.useFakeTimers();
    const stop = startHandoffRunner({
      inbox, directors: store, roster: () => [target], execute, dispatch, warn: () => {},
    });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      const delegation = store.get('srv')?.delegations[0];
      expect(delegation).toMatchObject({ status: 'failed' });
      expect(delegation?.error).toContain('Permissão negada');
      const failedItem = inbox.list('srv')[0];
      expect(failedItem).toMatchObject({ status: 'failed' });
      expect(failedItem.error).toContain('Permissão negada');
      expect(failedItem.dispatchStarted).toBe(true);
      expect(applyInboxCommand(inbox, store, 'srv', { action: 'retry', key: failedItem.id })).toBe(false);
      const returns = store.get(a.id)?.thread.filter(m => m.kind === 'return') ?? [];
      expect(returns.some(m => /Permissão negada/.test(m.text))).toBe(true);
    } finally { stop(); }
  });

  it('FX_STATUS=ERRO do agente também vira failed com causa no ancestor', async () => {
    const store = new DirectorStore(await makeFile());
    const a = createDirector(store, 'a', 'ATLAS');
    createDirector(store, 'srv', 'ORION');
    const inbox = new DirectorInbox('');
    putHandoff(inbox, 'srv', a.id, [a.id, 'srv'], 'Corrija o bug do relatório mensal');
    const execute = vi.fn(async (..._args: unknown[]) => delegationReply());
    const dispatch = vi.fn(async () => ({ result: 'FX_STATUS=ERRO\nResumo: Sem permissão para gravar.' }));
    vi.useFakeTimers();
    const stop = startHandoffRunner({
      inbox, directors: store, roster: () => [target], execute, dispatch, warn: () => {},
    });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(store.get('srv')?.delegations[0]).toMatchObject({ status: 'failed' });
      expect(store.get('srv')?.delegations[0].error).toContain('FX_STATUS=ERRO');
      const returns = store.get(a.id)?.thread.filter(m => m.kind === 'return') ?? [];
      expect(returns.some(m => /Sem permissão para gravar/.test(m.text))).toBe(true);
    } finally { stop(); }
  });

  it('respeita limite e anti-ciclo da cadeia de diretores', async () => {
    const store = new DirectorStore(await makeFile());
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    for (const id of ids) createDirector(store, id, id.toUpperCase());
    const inbox = new DirectorInbox('');
    // Cadeia com 5 diretores já está no limite: não pode encaminhar ao sexto.
    expect(inbox.put('e', {
      id: 'handoff_limit', text: 'Confira', createdAt: Date.now(), status: 'pending', recorded: false,
      handoff: { sourceId: 'd', targetId: 'e', chain: ['a', 'b', 'c', 'd', 'e'] },
    })).toBeTruthy();
    expect(applyInboxCommand(inbox, store, 'e', { action: 'claim', key: 'handoff_limit' })).toBe(true);
    expect(applyInboxCommand(inbox, store, 'e', { action: 'handoff', key: 'handoff_limit', text: 'Continue', targetId: 'f' })).toBe(false);
    // Anti-ciclo: destino já presente na cadeia é rejeitado.
    expect(applyInboxCommand(inbox, store, 'e', { action: 'handoff', key: 'handoff_limit', text: 'Volte', targetId: 'a' })).toBe(false);
    // Autoencaminhamento também é rejeitado.
    expect(applyInboxCommand(inbox, store, 'e', { action: 'handoff', key: 'handoff_limit', text: 'Volte', targetId: 'e' })).toBe(false);
  });
});

describe('Busca e execução no painel', () => {
  it.each([
    ['PODE FAZER A BAIXA', 'build'],
    ['Dar baixa', 'build'],
    ['Procure as planilhas e me diga onde estão', 'build'],
    ['Precisamos dos documentos de ontem', 'build'],
    ['Não faça a baixa. Confira as planilhas', 'build'],
    ['Qual o status do relatório?', 'blocked'],
    ['Não delegue. Responda aqui.', 'blocked'],
  ])('%s', async (text, mode) => {
    const store = new DirectorStore(await makeFile());
    const director = createDirector(store, 'srv', 'ORION');
    store.update(director.id, { autonomy: 'auto' });
    const inbox = new DirectorInbox('');
    inbox.put(director.id, { id: 'case1', text, createdAt: Date.now(), status: 'pending', recorded: false });
    const dispatch = vi.fn(async (_input: import('./handoff-runner').HandoffDispatchInput) => ({ result: 'FX_STATUS=OK\nResumo: evidência de teste.' }));
    vi.useFakeTimers();
    const stop = startHandoffRunner({ inbox, directors: store, roster: () => [target], dispatch,
      execute: async () => delegationReply(), warn: () => {} });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(dispatch).toHaveBeenCalledTimes(mode === 'blocked' ? 0 : 1);
      if (mode !== 'blocked') expect(dispatch.mock.calls[0][0].mode).toBe(mode);
      const history = store.get(director.id)!.thread.map(m => m.text).join('\n');
      expect(history).not.toContain('Vou pedir ao agente');
      if (mode === 'blocked') expect(history).toContain('Nenhuma tarefa foi enviada');
    } finally { stop(); }
  });
  it('modo Planejar só é usado quando o CEO escolhe Planejar no diretor (executionMode plan)', async () => {
    const store = new DirectorStore(await makeFile());
    const director = createDirector(store, 'srv', 'ORION');
    const inbox = new DirectorInbox('');
    inbox.put(director.id, { id: 'plan-explicito', text: 'Verifique os logs', executionMode: 'plan', createdAt: Date.now(), status: 'pending', recorded: false });
    const dispatch = vi.fn(async (_input: import('./handoff-runner').HandoffDispatchInput) => ({ result: 'FX_STATUS=OK\nResumo: lido.' }));
    vi.useFakeTimers();
    const stop = startHandoffRunner({ inbox, directors: store, roster: () => [target], dispatch,
      execute: async () => delegationReply(), warn: () => {} });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(dispatch).toHaveBeenCalledOnce();
      expect(dispatch.mock.calls[0][0].mode).toBe('plan');
    } finally { stop(); }
  });

  it('pedido direto do CEO executa automaticamente mesmo com autonomia antiga de confirmação', async () => {
    const store = new DirectorStore(await makeFile());
    const director = createDirector(store, 'srv', 'ORION');
    store.update(director.id, { autonomy: 'confirm' });
    expect(store.get(director.id)?.autonomy).toBe('auto');
    const inbox = new DirectorInbox('');
    inbox.put(director.id, { id: 'pendente', text: 'Pode fazer a baixa', createdAt: Date.now(), status: 'pending', recorded: false });
    vi.useFakeTimers();
    const dispatch = vi.fn(async () => ({ result: 'FX_STATUS=OK\nResumo: baixa feita.' }));
    const stop = startHandoffRunner({ inbox, directors: store, roster: () => [target], dispatch,
      execute: async () => delegationReply(), warn: () => {} });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(dispatch).toHaveBeenCalledOnce();
      expect(store.get(director.id)?.delegations[0]).toMatchObject({ status: 'done', mode: 'build', auto: true });
    } finally { stop(); }
  });

  it('não encaminha pedido direto do CEO para outro diretor; delega direto ao agente executor', async () => {
    const store = new DirectorStore(await makeFile());
    const orion = createDirector(store, 'srv', 'ORION');
    const atlas = createDirector(store, 'local', 'ATLAS');
    const inbox = new DirectorInbox('');
    inbox.put(orion.id, { id: 'sem_intermediario', text: 'Passe a demanda ao Atlas', createdAt: Date.now(), status: 'pending', recorded: false });
    vi.useFakeTimers();
    const dispatch = vi.fn(async (_input: import('./handoff-runner').HandoffDispatchInput) => ({ result: 'FX_STATUS=OK\nResumo: executado direto.' }));
    const stop = startHandoffRunner({ inbox, directors: store, roster: () => [target], dispatch,
      execute: async () => delegationReply(), warn: () => {} });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(dispatch).toHaveBeenCalledOnce();
      expect(dispatch.mock.calls[0][0]).toMatchObject({ target: { key: target.key } });
      expect(inbox.list(atlas.id)).toHaveLength(0);
      expect(store.get(orion.id)?.delegations[0]).toMatchObject({ status: 'done', targetKey: target.key });
    } finally { stop(); }
  });

  it('cobrança de andamento responde o estado real sem chamar o diretor nem criar outra proposta', async () => {
    const store = new DirectorStore(await makeFile());
    const director = createDirector(store, 'srv', 'ORION');
    const active = store.addDelegation(director.id, {
      id: 'ativa', targetKey: target.key, targetKind: 'fx', targetName: 'João',
      project: 'C:\\LojaApp', projectName: 'LojaApp', instruction: 'Avaliar o projeto',
      complexity: 'medium', status: 'proposed', auto: false, mode: 'plan', createdAt: Date.now() - 60_000,
    });
    if (!active.ok) throw new Error(active.error);
    const inbox = new DirectorInbox('');
    inbox.put(director.id, { id: 'cobranca', text: 'CADE AS RESPOSTAS? DEMORANDO', createdAt: Date.now(), status: 'pending', recorded: false });
    vi.useFakeTimers();
    const execute = vi.fn(async () => delegationReply());
    const dispatch = vi.fn();
    const stop = startHandoffRunner({ inbox, directors: store, roster: () => [target], execute, dispatch, warn: () => {} });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(execute).not.toHaveBeenCalled();
      expect(dispatch).not.toHaveBeenCalled();
      expect(store.get(director.id)?.delegations).toHaveLength(1);
      expect(store.get(director.id)?.thread.at(-1)?.text).toContain('aguardando confirmação');
      expect(inbox.list(director.id)).toHaveLength(0);
    } finally { stop(); }
  });

  it('não cria delegação duplicada para o mesmo alvo e projeto enquanto uma está ativa', async () => {
    const store = new DirectorStore(await makeFile());
    const director = createDirector(store, 'srv', 'ORION');
    const active = store.addDelegation(director.id, {
      id: 'ativa', targetKey: target.key, targetKind: 'fx', targetName: 'Agente Relatório',
      project: target.project, projectName: target.projectName, instruction: 'Tarefa anterior',
      complexity: 'medium', status: 'working', auto: true, mode: 'build', createdAt: Date.now() - 60_000,
    });
    if (!active.ok) throw new Error(active.error);
    const inbox = new DirectorInbox('');
    inbox.put(director.id, { id: 'outra', text: 'Corrija outro detalhe do relatório', createdAt: Date.now(), status: 'pending', recorded: false });
    vi.useFakeTimers();
    const dispatch = vi.fn();
    const stop = startHandoffRunner({ inbox, directors: store, roster: () => [target], dispatch,
      execute: async () => delegationReply(), warn: () => {} });
    try {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(dispatch).not.toHaveBeenCalled();
      expect(store.get(director.id)?.delegations).toHaveLength(1);
      expect(store.get(director.id)?.thread.at(-1)?.text).toContain('Já existe uma delegação ativa');
      expect(inbox.list(director.id)).toHaveLength(0);
    } finally { stop(); }
  });
});

it('investiga uma fonte alternativa antes de pedir dados e nunca repete a operação', async () => {
  const store = new DirectorStore(await makeFile());
  const director = createDirector(store, 'srv', 'ORION');
  const inbox = new DirectorInbox('');
  inbox.put(director.id, { id: 'localizar', text: 'Procure a origem do relatório', createdAt: Date.now(), status: 'pending', recorded: false });
  const execute = vi.fn().mockResolvedValueOnce('Não encontrei. Envie a planilha.')
    .mockResolvedValueOnce('Documento localizado em docs/indice.md');
  const dispatch = vi.fn();
  vi.useFakeTimers();
  const stop = startHandoffRunner({ inbox, directors: store, roster: () => [target], execute, dispatch, warn: () => {} });
  try {
    await vi.advanceTimersByTimeAsync(6000);
    expect(execute).toHaveBeenCalledTimes(2);
    expect(execute.mock.calls[1][1].executionMode).toBe('plan');
    expect(dispatch).not.toHaveBeenCalled();
    expect(store.get(director.id)?.thread.at(-1)?.text).toContain('docs/indice.md');
  } finally { stop(); }
});
