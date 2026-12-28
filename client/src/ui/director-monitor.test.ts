import { afterEach, expect, it, vi } from 'vitest';
import { DirectorsPanel, DELEGATION_IDLE_TIMEOUT_MS, delegationIdleExpired, delegationMode } from './directors';

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function fixture() {
  vi.useFakeTimers();
  vi.stubGlobal('window', { setTimeout });
  const finish = vi.fn();
  const panel = Object.assign(Object.create(DirectorsPanel.prototype), {
    monitoring: new Set(['a', 'b']), finishDelegation: finish, localAgents: () => [],
  });
  const start = Date.now();
  const worker = (id: string) => panel.watchWorker('d', id, 'w', 't', start);
  const local = (id: string) => panel.watchLocal('d', id, 's', start);
  return { finish, worker, local, start };
}

for (const kind of ['local', 'worker'] as const) {
  it('não compartilha uma resposta entre dois monitores ' + kind, async () => {
    const setup = fixture();
    const at = setup.start + 1000;
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({
      tasks: [{ id: 't', state: 'idle', events: [{ kind: 'answer', at, text: 'Texto final.' }] }],
      messages: [{ type: 'assistant', time: { created: at }, content: [{ type: 'text', text: 'Texto final.' }] }],
    }) }));
    const pending = Promise.all([setup[kind]('a'), setup[kind]('b')]);
    await vi.advanceTimersByTimeAsync(21000);
    await pending;
    expect(setup.finish.mock.calls.filter(c => c[2] && !c[3])).toHaveLength(1);
    expect(setup.finish).toHaveBeenCalledWith('d', 'b', '', expect.any(String));
  });
}

it('não confirma silêncio do Worker', async () => {
  const { worker, finish, start } = fixture();
  vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({
    tasks: [{ id: 't', state: Date.now() - start < 5000 ? 'working' : 'idle', events: [] }],
  }) }));
  const pending = worker('a');
  await vi.advanceTimersByTimeAsync(21000);
  await pending;
  expect(finish).toHaveBeenCalledWith('d', 'a', '', expect.any(String));
});

it('recupera após queda sem repetir o envio e recusa retorno de outro pedido', async () => {
  const { worker, finish, start } = fixture();
  const fetcher = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({
    ok: true, json: async () => ({ tasks: [{ id: 't', state: 'idle', events: [
      { kind: 'user', at: start + 1, text: '[FX:b] outra ordem' },
      { kind: 'answer', at: start + 2, text: 'Outra resposta.' },
    ] }] }),
  });
  vi.stubGlobal('fetch', fetcher);
  const pending = worker('a');
  await vi.advanceTimersByTimeAsync(12000);
  await pending;
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(finish).toHaveBeenCalledWith('d', 'a', '', expect.any(String));
});

it('preserva a escolha explícita de modo e usa Executar como padrão', () => {
  expect(delegationMode('plan', 'build')).toBe('plan');
  expect(delegationMode('build', 'plan')).toBe('build');
  expect(delegationMode()).toBe('build');
  expect(delegationMode(undefined, 'build')).toBe('build');
  expect(delegationMode(undefined, 'plan')).toBe('plan');
});

it('separa confirmação de resposta, falha declarada e silêncio', async () => {
  const { delegationOutcome, delegationReturnedError } = await import('./directors');
  expect(delegationReturnedError('FX_STATUS=ERRO\r\nResumo: acesso negado')).toBe(true);
  expect(delegationReturnedError('FX_STATUS=OK\nResumo: concluído')).toBe(false);
  expect(delegationReturnedError('Resumo: acesso negado')).toBe(false);
  expect(delegationOutcome('FX_STATUS=OK\r\nResumo: prova lida', true)).toEqual({ ok: true, text: 'Resumo: prova lida' });
  const concluded = delegationOutcome('**Modelo usado:** DeepSeek\n\nFX_STATUS=CONCLUIDO\n\n**Resumo:** prova lida', true);
  expect(concluded.ok).toBe(true);
  expect(concluded.text).toContain('**Resumo:** prova lida');
  expect(concluded.text).not.toContain('FX_STATUS');
  for (const result of ['', 'FX_STATUS=OK', 'FX_STATUS=ERRO\nResumo: acesso negado', 'Resumo: em andamento', 'FX_STATUS=OK\nResumo: Não foi possível ler prova.txt']) {
    expect(delegationOutcome(result, true).ok).toBe(false);
  }
  expect(delegationOutcome('Resumo: Não foi possível ler prova.txt devido à falha do executor local.', false).ok).toBe(false);
});

it('encerra delegação órfã apenas depois do timeout ocioso comum', () => {
  const start = 1_000;
  expect(delegationIdleExpired(start, start + DELEGATION_IDLE_TIMEOUT_MS)).toBe(false);
  expect(delegationIdleExpired(start, start + DELEGATION_IDLE_TIMEOUT_MS + 1)).toBe(true);
});

function sendFixture() {
  const director = {
    id: 'd', pc: 'local', pcName: 'NOTEBOOK', name: 'Diretor', delegations: [],
  };
  const delegation = {
    id: 'dlg', targetKey: 'local:ag', targetKind: 'local-opencode', targetName: 'Agente',
    project: 'C:\\Projetos\\A', projectName: 'A', instruction: 'Verifique o fluxo', complexity: 'low',
    status: 'proposed', auto: true, round: 1, chainId: 'c', createdAt: 1, mode: 'plan',
  };
  const target = {
    key: 'local:ag', kind: 'local-opencode', name: 'Agente', project: 'C:\\Projetos\\A', projectName: 'A',
    status: 'idle', sessionId: 'sess-1', agentId: 'ag', mode: 'plan',
  };
  return { director, delegation, target };
}

it('persiste dispatching antes do aceite HTTP; confirma sent e depois working', async () => {
  const { director, delegation, target } = sendFixture();
  const patch = vi.fn(async (...args: unknown[]) => ({ ...delegation, ...(args[2] as object) }));
  const watchLocal = vi.fn();
  const panel = Object.assign(Object.create(DirectorsPanel.prototype), {
    dispatching: new Set(), monitoring: new Set(), workers: [],
    rosterTargets: () => [target], patchDelegation: patch, refresh: vi.fn(), renderChat: vi.fn(),
    finishDelegation: vi.fn(), watchLocal, watchWorker: vi.fn(), watchLocalCodex: vi.fn(), watchUncertainWorker: vi.fn(),
  });
  let release!: (value: unknown) => void;
  const pending = new Promise((resolve) => { release = resolve; });
  vi.stubGlobal('fetch', () => pending);
  const running = panel.sendReserved(director, delegation, false);
  await Promise.resolve();
  await Promise.resolve();
  expect(patch).toHaveBeenCalledTimes(1);
  expect(patch.mock.calls[0][2]).toMatchObject({ status: 'dispatching', startedAt: expect.any(Number) });
  expect(patch.mock.calls.some(c => (c[2] as { status?: string })?.status === 'sent')).toBe(false);
  expect(panel.monitoring.has('dlg')).toBe(true);
  release({ ok: true, status: 200, json: async () => ({ sessionId: 'sess-hidden' }) });
  await running;
  expect(patch.mock.calls[1][2]).toMatchObject({ status: 'sent', sessionId: 'sess-hidden', isolated: true });
  expect(patch.mock.calls[2][2]).toMatchObject({ status: 'working', sessionId: 'sess-hidden', isolated: true });
  expect(watchLocal).toHaveBeenCalledWith('d', 'dlg', 'sess-hidden', expect.any(Number));
});

it('em TypeError volta a proposta com aviso de envio incerto sem acompanhar a conversa direta', async () => {
  const { director, delegation, target } = sendFixture();
  const patch = vi.fn(async (...args: unknown[]) => ({ ...delegation, ...(args[2] as object) }));
  const watchLocal = vi.fn();
  const panel = Object.assign(Object.create(DirectorsPanel.prototype), {
    dispatching: new Set(), monitoring: new Set(), workers: [],
    rosterTargets: () => [target], patchDelegation: patch, refresh: vi.fn(), renderChat: vi.fn(),
    finishDelegation: vi.fn(), watchLocal, watchWorker: vi.fn(), watchLocalCodex: vi.fn(), watchUncertainWorker: vi.fn(),
  });
  vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });
  await panel.sendReserved(director, delegation, false);
  expect(panel.monitoring.has('dlg')).toBe(false);
  expect(patch.mock.calls[0][2]).toMatchObject({ status: 'dispatching' });
  expect(patch).toHaveBeenCalledWith('d', 'dlg', { status: 'proposed', error: expect.stringContaining('Não foi possível confirmar') });
  expect(watchLocal).not.toHaveBeenCalled();
});

it('falha explícita antes do aceite vira failed usando failureKind do Worker', async () => {
  const { director, delegation, target } = sendFixture();
  const patch = vi.fn(async (...args: unknown[]) => ({ ...delegation, ...(args[2] as object) }));
  const finishDelegation = vi.fn();
  const panel = Object.assign(Object.create(DirectorsPanel.prototype), {
    dispatching: new Set(), monitoring: new Set(), workers: [],
    rosterTargets: () => [target], patchDelegation: patch, refresh: vi.fn(), renderChat: vi.fn(),
    finishDelegation, watchLocal: vi.fn(), watchWorker: vi.fn(), watchLocalCodex: vi.fn(), watchUncertainWorker: vi.fn(),
  });
  vi.stubGlobal('fetch', async () => ({ ok: false, status: 409, json: async () => ({ error: 'Sem permissão na pasta.', failureKind: 'permission' }) }));
  await panel.sendReserved(director, delegation, false);
  expect(finishDelegation).toHaveBeenCalledWith('d', 'dlg', '', 'Sem permissão na pasta.', 'permission');
});

it('monitor do cliente não acompanha nem despacha delegações: estado é do servidor', async () => {
  const now = Date.now();
  const watchLocalCodex = vi.fn();
  const watchWorker = vi.fn();
  const watchUncertainWorker = vi.fn();
  const patchDelegation = vi.fn(async () => undefined);
  const dispatchDelegation = vi.fn();
  const reportAgentResponses = vi.fn();
  const resumePendingReports = vi.fn();
  const panel = Object.assign(Object.create(DirectorsPanel.prototype), {
    directors: [{
      id: 'd',
      delegations: [
        { id: 'codex', status: 'dispatching', targetKind: 'local-codex', targetKey: 'local-codex:t', threadId: 't1', instruction: 'x', startedAt: now, createdAt: now },
        { id: 'fxtask', status: 'dispatching', targetKind: 'fx', targetKey: 'fx:a', workerId: 'w', taskId: 'task-1', instruction: 'x', startedAt: now, createdAt: now },
        { id: 'fxunc', status: 'dispatching', targetKind: 'fx', targetKey: 'fx:b', workerId: 'w2', instruction: 'x', startedAt: now, createdAt: now },
        { id: 'local', status: 'dispatching', targetKind: 'local-opencode', targetKey: 'local:ag', sessionId: 's1', instruction: 'x', startedAt: now, createdAt: now },
        { id: 'auto', status: 'proposed', targetKind: 'local-opencode', targetKey: 'local:ag', auto: true, mode: 'build', instruction: 'x', startedAt: now, createdAt: now },
      ],
    }],
    dispatching: new Set(), monitoring: new Set(), reportAgentResponses, resumePendingReports, dispatchDelegation,
    finishDelegation: vi.fn(), patchDelegation, watchLocalCodex, watchLocal: vi.fn(), watchWorker, watchUncertainWorker,
  });
  await panel.monitorDelegations();
  expect(reportAgentResponses).toHaveBeenCalled();
  expect(resumePendingReports).toHaveBeenCalled();
  expect(dispatchDelegation).not.toHaveBeenCalled();
  expect(watchLocalCodex).not.toHaveBeenCalled();
  expect(watchWorker).not.toHaveBeenCalled();
  expect(watchUncertainWorker).not.toHaveBeenCalled();
  expect(panel.monitoring.size).toBe(0);
  expect(patchDelegation).not.toHaveBeenCalled();
});

it('monitor do cliente não encerra dispatching órfão por timeout local', async () => {
  const now = Date.now();
  const finishDelegation = vi.fn();
  const dispatchDelegation = vi.fn();
  const panel = Object.assign(Object.create(DirectorsPanel.prototype), {
    directors: [{
      id: 'd',
      delegations: [
        { id: 'old', status: 'dispatching', targetKind: 'local-opencode', targetKey: 'local:ag', sessionId: 's1', instruction: 'x',
          startedAt: now - DELEGATION_IDLE_TIMEOUT_MS - 1, createdAt: now - DELEGATION_IDLE_TIMEOUT_MS - 1 },
      ],
    }],
    dispatching: new Set(), monitoring: new Set(), reportAgentResponses: vi.fn(), resumePendingReports: vi.fn(), dispatchDelegation,
    finishDelegation, patchDelegation: vi.fn(), watchLocalCodex: vi.fn(), watchLocal: vi.fn(), watchWorker: vi.fn(), watchUncertainWorker: vi.fn(),
  });
  await panel.monitorDelegations();
  expect(dispatchDelegation).not.toHaveBeenCalled();
  expect(finishDelegation).not.toHaveBeenCalled();
});

for (const [label, task] of [
  ['task.failureKind', { id: 't', state: 'failed', error: 'Falha no Codex: sandbox negou a execução.', failureKind: 'permission' }],
  ['providerError.failureKind', { id: 't', state: 'failed', error: 'Falha no Codex: sandbox negou a execução.', providerError: { type: 'codex.sandbox', message: 'sandbox', failureKind: 'path' } }],
] as const) {
  it('pollWorker usa ' + label + ' explícito antes da inferência por texto', async () => {
    const setup = fixture();
    const kind = label === 'task.failureKind' ? 'permission' : 'path';
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({ tasks: [task] }) }));
    const pending = setup.worker('a');
    await vi.advanceTimersByTimeAsync(6000);
    await pending;
    expect(setup.finish).toHaveBeenCalledWith('d', 'a', '', expect.any(String), kind);
  });
}

it('após recarga não retoma watcher nem envia proposta incerta pelo cliente', async () => {
  const now = Date.now();
  const watchLocalCodex = vi.fn();
  const dispatchDelegation = vi.fn();
  const panel = Object.assign(Object.create(DirectorsPanel.prototype), {
    directors: [{
      id: 'd',
      delegations: [
        { id: 'coder', status: 'working', targetKind: 'local-codex', targetKey: 'local-codex:t', threadId: 't1', instruction: 'x', startedAt: now, createdAt: now },
        { id: 'unc', status: 'proposed', targetKind: 'local-opencode', targetKey: 'local:ag', auto: true, mode: 'plan', error: 'envio incerto', instruction: 'x', startedAt: now, createdAt: now },
      ],
    }],
    dispatching: new Set(), monitoring: new Set(), reportAgentResponses: vi.fn(), resumePendingReports: vi.fn(), dispatchDelegation,
    finishDelegation: vi.fn(), watchLocalCodex, watchLocal: vi.fn(), watchWorker: vi.fn(),
  });
  await panel.monitorDelegations();
  expect(watchLocalCodex).not.toHaveBeenCalled();
  expect(panel.monitoring.size).toBe(0);
  expect(dispatchDelegation).not.toHaveBeenCalled();
});

it('envio manual vira comando POST ao servidor e devolve o erro dele', async () => {
  const { director, delegation } = sendFixture();
  const fetchMock = vi.fn(async () => ({ ok: false, status: 409, json: async () => ({
    ok: false, error: 'O agente de destino está ocupado neste momento.',
  }) }));
  vi.stubGlobal('fetch', fetchMock);
  const panel = Object.assign(Object.create(DirectorsPanel.prototype), {
    dispatching: new Set(), monitoring: new Set(), replaceDirector: vi.fn(),
  });
  const result = await panel.dispatchDelegation(director, delegation, true);
  expect(result.ok).toBe(false);
  if (!result.ok) expect(result.error).toContain('ocupado');
  expect(fetchMock).toHaveBeenCalledWith(
    expect.stringContaining('/api/directors/d/delegations/dlg/dispatch'),
    expect.objectContaining({ method: 'POST' }),
  );
  expect(panel.monitoring.has('dlg')).toBe(false);
});

it('cancelamento vira comando POST ao servidor e atualiza o diretor devolvido', async () => {
  const { director, delegation } = sendFixture();
  const updated = { ...director, delegations: [{ ...delegation, status: 'cancelled' }] };
  const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, director: updated }) }));
  vi.stubGlobal('fetch', fetchMock);
  const panel = Object.assign(Object.create(DirectorsPanel.prototype), {
    monitoring: new Set(), selected: '', replaceDirector: vi.fn(), renderChat: vi.fn(), ctx: { announce: vi.fn() },
  });
  await panel.cancelDelegation(director, delegation);
  expect(fetchMock).toHaveBeenCalledWith(
    expect.stringContaining('/api/directors/d/delegations/dlg/cancel'),
    expect.objectContaining({ method: 'POST' }),
  );
  expect(panel.replaceDirector).toHaveBeenCalledWith(updated);
});

it('não repete a gravação da espera enquanto o agente continua ocupado', async () => {
  const { director, delegation, target } = sendFixture();
  target.status = 'working';
  const waiting = {
    ...delegation, auto: true,
    waitingFor: 'Agente está em execução. O pedido ficou na fila e será enviado automaticamente quando ele ficar livre.',
  };
  const freshDirector = { ...director, delegations: [waiting] };
  const patch = vi.fn(async () => ({ ...waiting }));
  const panel = Object.assign(Object.create(DirectorsPanel.prototype), {
    dispatching: new Set(), monitoring: new Set(), workers: [], directors: [freshDirector],
    rosterTargets: () => [target], patchDelegation: patch, refresh: vi.fn(), renderChat: vi.fn(),
    finishDelegation: vi.fn(), watchLocal: vi.fn(), watchWorker: vi.fn(), watchLocalCodex: vi.fn(), watchUncertainWorker: vi.fn(),
  });
  const result = await panel.sendReserved(freshDirector, waiting, false);
  expect(result.ok).toBe(false);
  expect(patch).not.toHaveBeenCalled();
});
