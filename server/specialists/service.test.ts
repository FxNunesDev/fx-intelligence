import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorStore } from '../directors/store';
import { tempDir } from '../test/fixtures';
import { parseSpecialistsConfig } from './config';
import { createSpecialistRuntime } from './runtime';
import { SpecialistService, type SpecialistCatalogModel, type SpecialistRuntime, type SpecialistRuntimeInput, type SpecialistRuntimeResult } from './service';
import { SpecialistError, SpecialistProfileDraft, SpecialistStore } from './store';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function setup() {
  const tmp = tempDir('fx-specialists-');
  cleanups.push(tmp.cleanup);
  const store = new SpecialistStore(join(tmp.dir, 'specialists.json'));
  const directors = new DirectorStore(join(tmp.dir, 'directors.json'));
  const created = directors.create({
    pc: 'local', pcName: 'NOTEBOOK', name: 'Diretor Teste', engine: 'codex', modelID: 'gpt-test',
    effort: 'medium', mode: 'plan', directory: 'C:\\Projetos\\A',
    ref: { kind: 'local-codex', threadId: 'thread-diretor', directory: 'C:\\Projetos\\A' },
  });
  if (!created.ok) throw new Error(created.error);
  const runtimeCalls: SpecialistRuntimeInput[] = [];
  const closed: string[] = [];
  const cancelled: string[] = [];
  let handler: (input: SpecialistRuntimeInput) => Promise<SpecialistRuntimeResult> = async (input) => ({
    answer: 'FX_STATUS=OK\nResumo: feito\nEntregas/arquivos: nenhum\nEvidências: teste\nRiscos e pendências: nenhum\nPróximo passo: nenhum',
    targetKind: input.invocation.pc === 'local' ? 'local-codex' : 'fx',
    targetKey: input.invocation.pc === 'local' ? 'local-codex:thread-1' : `fx:${input.invocation.pc}:task-1`,
    ...(input.invocation.pc === 'local' ? { threadId: 'thread-1' } : { workerId: input.invocation.pc, taskId: 'task-1' }),
  });
  let cancelHandler: (invocation: { id: string }, reason?: 'cancel' | 'timeout') => boolean | void | Promise<boolean | void> = () => true;
  let usageHandler: (invocation: { id: string }) => { cost?: number; tokensIn?: number; tokensOut?: number } = () => ({});
  const runtime: SpecialistRuntime = {
    execute(input) {
      runtimeCalls.push(input);
      return handler(input);
    },
    cancel(invocation, reason) {
      cancelled.push(invocation.id);
      return cancelHandler(invocation, reason);
    },
    close(invocation) { closed.push(invocation.id); },
    usage(invocation) { return usageHandler(invocation); },
  };
  let models: SpecialistCatalogModel[] = [
    { id: 'free-model', providerID: 'opencode', cost: { input: 0, output: 0 }, free: true },
    { id: 'paid-model', providerID: 'deepseek', cost: { input: 0.5, output: 1 }, free: false },
    { id: 'unknown-model', providerID: 'opencode' },
  ];
  const catalogCalls: Array<{ pc: string; project: string; engine: string }> = [];
  const catalog = {
    async models(pc: string, project: string, engine: 'opencode' | 'codex') {
      catalogCalls.push({ pc, project, engine });
      return models;
    },
  };
  let workers: Array<{ id: string; name: string; status: string }> | undefined;
  const makeService = (enabled = true, overrides: Partial<ConstructorParameters<typeof SpecialistService>[0]> = {}) => new SpecialistService({
    enabled,
    store,
    directors,
    workers: { list: () => workers ?? [] },
    catalog,
    runtime,
    now: () => 1_000_000,
    ...overrides,
  });
  const service = makeService();
  const profile = (patch: Partial<SpecialistProfileDraft> = {}) => store.createProfile({
    name: 'Revisor Teste', role: 'revisao', enabled: true, allowedPcs: ['local'], allowedProjects: ['C:\\Projetos\\A'],
    engine: 'opencode', modelID: 'free-model', providerID: 'opencode', costPolicy: 'free-only', ...patch,
  });
  return {
    tmp, store, directors, runtime, runtimeCalls, closed, cancelled, catalog, catalogCalls, profile, service,
    makeService, setHandler: (fn: typeof handler) => { handler = fn; }, setModels: (next: SpecialistCatalogModel[]) => { models = next; }, setWorkers: (next?: typeof workers) => { workers = next; },
    setCancelHandler: (fn: typeof cancelHandler) => { cancelHandler = fn; },
    setUsageHandler: (fn: typeof usageHandler) => { usageHandler = fn; },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((ok) => { resolve = ok; });
  return { promise, resolve };
}

interface FakeWorkerTask {
  id: string;
  workerId: string;
  project: string;
  state: string;
  sessionId?: string;
  error?: string;
  cost?: number;
  tokensIn?: number;
  tokensOut?: number;
  events: Array<{ kind: string; text?: string; at?: number }>;
}

function makeFakeWorkers() {
  const tasks = new Map<string, FakeWorkerTask>();
  const calls: Array<{ workerId: string; kind: string; payload: Record<string, unknown> }> = [];
  let nextTask = 0;
  let onStart: (task: FakeWorkerTask, payload: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>> = () => ({ ok: true, sessionId: 'sess-w' });
  let onPrompt: (task: FakeWorkerTask, payload: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>> = () => ({ ok: true });
  let onCancel: (task: FakeWorkerTask | undefined, payload: Record<string, unknown>) => Record<string, unknown> | Promise<Record<string, unknown>> = (task) => {
    if (task) task.state = 'interrupted';
    return { ok: true };
  };
  const manager = {
    addTask(workerId: string, value: Record<string, unknown>) {
      nextTask += 1;
      const task: FakeWorkerTask = { id: `task-${nextTask}`, workerId, project: String(value.project), state: 'starting', events: [] };
      tasks.set(task.id, task);
      return { id: task.id };
    },
    async enqueue(workerId: string, kind: string, payload: Record<string, unknown>) {
      calls.push({ workerId, kind, payload });
      const task = tasks.get(String(payload.taskId ?? ''));
      if (kind === 'start' && task) return await onStart(task, payload);
      if (kind === 'prompt' && task) return await onPrompt(task, payload);
      if (kind === 'cancel') return await onCancel(task, payload);
      return { ok: true };
    },
    updateTask(id: string, patch: Record<string, unknown>) {
      const task = tasks.get(id);
      if (task) Object.assign(task, patch);
    },
    task: (id: string) => tasks.get(id),
    archiveTask: (id: string) => tasks.delete(id),
  };
  return {
    manager, tasks, calls,
    setOnStart: (fn: typeof onStart) => { onStart = fn; },
    setOnPrompt: (fn: typeof onPrompt) => { onPrompt = fn; },
    setOnCancel: (fn: typeof onCancel) => { onCancel = fn; },
  };
}

function settle(ms = 25): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('serviço de especialistas sob demanda', () => {
  it('feature flag e perfis nascem desligados por padrão', async () => {
    expect(parseSpecialistsConfig({})).toEqual({ enabled: false });
    expect(parseSpecialistsConfig({ FX_SPECIALISTS_ENABLED: '1' })).toEqual({ enabled: true });
    const ctx = setup();
    const disabledProfile = ctx.store.createProfile({ name: 'Off', role: 'investigacao', allowedPcs: ['local'], allowedProjects: ['C:\\Projetos\\A'], engine: 'codex', modelID: 'gpt-test' });
    expect(disabledProfile.enabled).toBe(false);
    expect(disabledProfile.mode).toBe('plan');
    expect(disabledProfile.costPolicy).toBe('codex-plan');
    const off = ctx.makeService(false);
    await expect(off.invoke({ directorId: 'local', profileId: disabledProfile.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'x' })).rejects.toMatchObject({ status: 503 });
    const p = ctx.profile({ name: 'Disabled', enabled: false });
    await expect(ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'x' })).rejects.toMatchObject({ status: 403 });
  });

  it('autoriza somente PC e projeto permitidos, com PC offline bloqueado', async () => {
    const ctx = setup();
    const p = ctx.profile();
    await expect(ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\B', objective: 'x' })).rejects.toMatchObject({ status: 403 });
    const otherPc = ctx.profile({ name: 'Outro PC', allowedPcs: ['worker-1'], allowedProjects: ['C:\\Projetos\\A'] });
    ctx.setWorkers([{ id: 'worker-1', name: 'SRV', status: 'offline' }]);
    await expect(ctx.service.invoke({ directorId: 'local', profileId: otherPc.id, pc: 'worker-1', project: 'C:\\Projetos\\A', objective: 'x' })).rejects.toMatchObject({ status: 409 });
    expect(ctx.runtimeCalls).toHaveLength(0);
  });

  it('bloqueia preço desconhecido e modelo pago sem aprovação explícita por invocação', async () => {
    const ctx = setup();
    const freeOnlyPaid = ctx.profile({ name: 'Pago bloqueado', modelID: 'paid-model', providerID: 'deepseek' });
    await expect(ctx.service.invoke({ directorId: 'local', profileId: freeOnlyPaid.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'x' })).rejects.toMatchObject({ status: 403 });
    const unknown = ctx.profile({ name: 'Desconhecido', modelID: 'unknown-model' });
    await expect(ctx.service.invoke({ directorId: 'local', profileId: unknown.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'x' })).rejects.toMatchObject({ status: 403 });
    const paidProfile = ctx.profile({ name: 'Pago aprovado', modelID: 'paid-model', providerID: 'deepseek', costPolicy: 'paid-approval' });
    await expect(ctx.service.invoke({ directorId: 'local', profileId: paidProfile.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'x' })).rejects.toMatchObject({ status: 403 });
    expect(ctx.runtimeCalls).toHaveLength(0);
    const invoked = await ctx.service.invoke({ directorId: 'local', profileId: paidProfile.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'x', paidApproved: true, approvedBy: 'ceo' });
    const done = await ctx.service.waitFor(invoked.id);
    expect(done).toMatchObject({ status: 'done', costKind: 'paid', paidApproved: true, approvedBy: 'ceo' });
    expect(ctx.runtimeCalls).toHaveLength(1);
  });

  it('identifica Codex por assinatura separadamente e não usa fallback pago', async () => {
    const ctx = setup();
    const codex = ctx.profile({ name: 'Codex', engine: 'codex', modelID: 'gpt-test', providerID: undefined, costPolicy: 'codex-plan' });
    const inv = await ctx.service.invoke({ directorId: 'local', profileId: codex.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'revisar' });
    const done = await ctx.service.waitFor(inv.id);
    expect(done).toMatchObject({ status: 'done', costKind: 'codex-plan', paidApproved: false });
    expect(ctx.catalogCalls).toHaveLength(0);
    const free = ctx.profile({ name: 'Só grátis', modelID: 'free-model' });
    ctx.setHandler(async () => { throw new Error('provedor indisponível'); });
    const failed = await ctx.service.invoke({ directorId: 'local', profileId: free.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'x' });
    const result = await ctx.service.waitFor(failed.id);
    expect(result?.status).toBe('failed');
    expect(result?.costKind).toBe('free');
    expect(ctx.runtimeCalls.at(-1)?.invocation.modelID).toBe('free-model');
  });

  it('bloqueia execução concorrente no mesmo alvo e respeita maxParallel', async () => {
    const ctx = setup();
    const p = ctx.profile({ maxParallel: 2 });
    const gate = deferred<SpecialistRuntimeResult>();
    ctx.setHandler(async (input) => gate.promise.then(() => ({
      answer: 'FX_STATUS=OK\nResumo: ok\nEntregas/arquivos: nenhum\nEvidências: x\nRiscos e pendências: nenhum\nPróximo passo: nenhum',
      targetKind: input.invocation.pc === 'local' ? 'local-codex' : 'fx',
      targetKey: input.invocation.pc === 'local' ? 'local-codex:thread-1' : `fx:${input.invocation.pc}:task-1`,
      ...(input.invocation.pc === 'local' ? { threadId: 'thread-1' } : {}),
    })));
    const first = await ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: '1' });
    await expect(ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: '2' })).rejects.toMatchObject({ status: 409 });
    gate.resolve({ answer: 'FX_STATUS=OK\nResumo: ok', targetKind: 'local-codex', targetKey: 'local-codex:thread-1', threadId: 'thread-1' });
    await ctx.service.waitFor(first.id);

    const single = ctx.profile({ name: 'Paralelo 1', allowedProjects: ['C:\\Projetos\\A', 'C:\\Projetos\\B'], maxParallel: 1 });
    const p2 = ctx.profile({ name: 'Paralelo 1b', allowedProjects: ['C:\\Projetos\\A', 'C:\\Projetos\\B'], maxParallel: 1 });
    const gate2 = deferred<SpecialistRuntimeResult>();
    ctx.setHandler(async () => gate2.promise);
    const running = await ctx.service.invoke({ directorId: 'local', profileId: p2.id, pc: 'local', project: 'C:\\Projetos\\A', objective: '1' });
    await expect(ctx.service.invoke({ directorId: 'local', profileId: p2.id, pc: 'local', project: 'C:\\Projetos\\B', objective: '2' })).rejects.toMatchObject({ status: 409 });
    await ctx.service.cancelInvocation(running.id);
    gate2.resolve({ answer: 'FX_STATUS=OK\nResumo: ok', targetKind: 'local-codex', targetKey: 'local-codex:thread-2', threadId: 'thread-2' });
    await ctx.service.waitFor(running.id);
    void single;
  });

  it('retorno estruturado atualiza invocação, delegação e thread do diretor; fecha efêmero', async () => {
    const ctx = setup();
    const p = ctx.profile();
    const inv = await ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'investigar X' });
    const result = await ctx.service.waitFor(inv.id);
    expect(result).toMatchObject({
      status: 'done',
      summary: 'feito',
      deliveries: [],
      evidence: ['teste'],
      risks: [],
      nextStep: 'nenhum',
      closure: 'archived',
    });
    expect(result?.closedAt).toBeDefined();
    expect(ctx.closed).toContain(inv.id);
    const director = ctx.directors.get('local')!;
    const delegation = director.delegations.find((item) => item.invocationId === inv.id);
    expect(delegation).toMatchObject({ status: 'done', specialistId: p.id, specialistRole: 'revisao', costPolicy: 'free-only', costKind: 'free' });
    expect(director.thread.at(-1)).toMatchObject({ role: 'agent', author: p.name });
    expect(director.thread.at(-1)?.text).toContain('Entregas/arquivos');
  });

  it('falha do executor, cancelamento e limite de custo são registrados sem quebrar o serviço', async () => {
    const ctx = setup();
    const p = ctx.profile();
    ctx.setHandler(async () => { throw new Error('falha simulada'); });
    const failInv = await ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'x' });
    const failed = await ctx.service.waitFor(failInv.id);
    expect(failed).toMatchObject({ status: 'failed', error: 'falha simulada', closure: 'archived' });
    expect(ctx.directors.get('local')!.delegations.find((d) => d.invocationId === failInv.id)?.status).toBe('failed');

    const gate = deferred<SpecialistRuntimeResult>();
    ctx.setHandler(async () => gate.promise);
    const active = await ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'y' });
    const cancelled = await ctx.service.cancelInvocation(active.id);
    expect(cancelled.status).toBe('cancelling');
    expect(cancelled.executionPending).toBe(true);
    expect(ctx.cancelled).toContain(active.id);
    gate.resolve({ answer: 'FX_STATUS=OK\nResumo: tarde', targetKind: 'local-codex', targetKey: 'local-codex:thread-9', threadId: 'thread-9' });
    const after = await ctx.service.waitFor(active.id);
    expect(after?.status).toBe('cancelled');
    expect(after?.lateResultIgnored).toBe(true);

    const capped = ctx.profile({ name: 'Teto', maxCostUsd: 0.01 });
    ctx.setHandler(async () => ({ answer: 'FX_STATUS=OK\nResumo: custo alto', targetKind: 'local-codex', targetKey: 'local-codex:thread-c', threadId: 'thread-c', cost: 0.05 }));
    const over = await ctx.service.invoke({ directorId: 'local', profileId: capped.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'z' });
    const overResult = await ctx.service.waitFor(over.id);
    expect(overResult?.status).toBe('failed');
    expect(overResult?.cost).toBe(0.05);
    expect(overResult?.error).toContain('Custo');
  });

  it('reutiliza sessão existente quando permitido e bloqueia alvo ocupado', async () => {
    const ctx = setup();
    const p = ctx.profile({ name: 'Reutilizável', ephemeral: false, reuseWindowMs: 60_000, maxParallel: 2 });
    const first = await ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: '1' });
    const done = await ctx.service.waitFor(first.id);
    expect(done).toMatchObject({ status: 'done', closure: 'reused', threadId: 'thread-1' });
    const second = await ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: '2' });
    await ctx.service.waitFor(second.id);
    expect(ctx.runtimeCalls.at(-1)?.reuse?.id).toBe(first.id);
    // Uma delegação ativa no mesmo thread bloqueia a reutilização.
    const third = await ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: '3' });
    await ctx.service.waitFor(third.id);
    const inv = ctx.store.getInvocation(third.id)!;
    ctx.directors.addDelegation('local', { targetKey: inv.targetKey || 'x', targetKind: 'local-codex', targetName: 'agente', project: 'C:\\Projetos\\A', projectName: 'A', instruction: 'x', complexity: 'low', status: 'sent', auto: false, round: 1, chainId: 'c', threadId: 'thread-1' });
    await expect(ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: '4' })).rejects.toMatchObject({ status: 409 });
  });

  it('cancelamento antes de receber o ID mantém o alvo bloqueado até a execução terminar', async () => {
    const ctx = setup();
    const p = ctx.profile({ name: 'Cancelar cedo', maxParallel: 2 });
    const gate = deferred<SpecialistRuntimeResult>();
    let aborted = false;
    ctx.setHandler(async (input) => {
      input.signal?.addEventListener('abort', () => { aborted = true; });
      return gate.promise;
    });
    const inv = await ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'cedo' });
    expect(inv.workerId).toBeUndefined();
    expect(inv.taskId).toBeUndefined();
    expect(inv.sessionId).toBeUndefined();
    expect(inv.threadId).toBeUndefined();
    const cancelling = await ctx.service.cancelInvocation(inv.id);
    expect(cancelling).toMatchObject({ status: 'cancelling', executionPending: true, interruptSupported: true });
    expect(aborted).toBe(true);
    await expect(ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'concorrente' })).rejects.toMatchObject({ status: 409 });
    gate.resolve({
      answer: 'FX_STATUS=OK\nResumo: resposta atrasada',
      targetKind: 'local-codex', targetKey: 'local-codex:thread-late', threadId: 'thread-late',
      cost: 0.04, tokensIn: 5, tokensOut: 7,
    });
    const done = await ctx.service.waitFor(inv.id);
    expect(done).toMatchObject({
      status: 'cancelled', executionPending: false, terminationConfirmed: true, lateResultIgnored: true,
      targetKind: 'local-codex', threadId: 'thread-late', cost: 0.04, tokensIn: 5, tokensOut: 7,
    });
    expect(done?.summary).toBeUndefined();
    expect(done?.closedAt).toBeDefined();
    expect(ctx.directors.get('local')!.delegations.find((d) => d.invocationId === inv.id)?.status).toBe('cancelled');
    // Depois que a execução real terminou, o alvo pode ser usado de novo.
    ctx.setHandler(async () => ({ answer: 'FX_STATUS=OK\nResumo: novo', targetKind: 'local-codex', targetKey: 'local-codex:thread-2', threadId: 'thread-2' }));
    const next = await ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'depois' });
    expect((await ctx.service.waitFor(next.id))?.status).toBe('done');
  });

  it('cancelamento durante a execução preserva IDs e ignora resposta atrasada', async () => {
    const ctx = setup();
    const p = ctx.profile({ name: 'Cancelar no meio', maxParallel: 2 });
    const gate = deferred<SpecialistRuntimeResult>();
    ctx.setHandler(async (input) => {
      input.onTarget?.({ targetKind: 'local-codex', targetKey: 'local-codex:thread-live', threadId: 'thread-live' });
      return gate.promise;
    });
    const inv = await ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'executando' });
    expect(ctx.store.getInvocation(inv.id)).toMatchObject({ targetKind: 'local-codex', threadId: 'thread-live', lockKey: 'local-codex:thread-live' });
    const cancelling = await ctx.service.cancelInvocation(inv.id);
    expect(cancelling).toMatchObject({ status: 'cancelling', executionPending: true, threadId: 'thread-live' });
    await expect(ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'outro' })).rejects.toMatchObject({ status: 409 });
    gate.resolve({ answer: 'FX_STATUS=OK\nResumo: veio depois do cancelamento\nEntregas/arquivos: nao.md', targetKind: 'local-codex', targetKey: 'local-codex:thread-live', threadId: 'thread-live' });
    const done = await ctx.service.waitFor(inv.id);
    expect(done).toMatchObject({ status: 'cancelled', executionPending: false, terminationConfirmed: true, lateResultIgnored: true, threadId: 'thread-live' });
    expect(done?.summary).toBeUndefined();
    expect(done?.deliveries).toBeUndefined();
    const director = ctx.directors.get('local')!;
    expect(director.thread.at(-1)).toMatchObject({ role: 'system' });
    expect(director.thread.at(-1)?.text).toContain('cancelada');
  });

  it('falha de interrupção registra a situação e mantém o alvo bloqueado', async () => {
    const ctx = setup();
    const p = ctx.profile({ name: 'Falha ao cancelar', maxParallel: 2 });
    const gate = deferred<SpecialistRuntimeResult>();
    let aborted = false;
    ctx.setHandler(async (input) => {
      input.onTarget?.({ targetKind: 'local-codex', targetKey: 'local-codex:thread-fail', threadId: 'thread-fail' });
      input.signal?.addEventListener('abort', () => { aborted = true; });
      return gate.promise;
    });
    ctx.setCancelHandler(() => { throw new Error('cancel falhou'); });
    const inv = await ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'x' });
    const cancelling = await ctx.service.cancelInvocation(inv.id);
    expect(cancelling).toMatchObject({
      status: 'cancelling', executionPending: true, cancelFailed: true, interruptSupported: false,
    });
    expect(cancelling.cancelError).toContain('cancel falhou');
    expect(aborted).toBe(false);
    await expect(ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'y' })).rejects.toMatchObject({ status: 409 });
    gate.resolve({ answer: 'FX_STATUS=OK\nResumo: tardio', targetKind: 'local-codex', targetKey: 'local-codex:thread-fail', threadId: 'thread-fail' });
    const done = await ctx.service.waitFor(inv.id);
    expect(done).toMatchObject({
      status: 'cancelled', executionPending: false, terminationConfirmed: true, cancelFailed: true, lateResultIgnored: true,
    });
    expect(done?.cancelError).toContain('cancel falhou');
    expect(done?.summary).toBeUndefined();
  });

  it('timeout do Codex local usa abort real e encerra a invocação', async () => {
    const ctx = setup();
    let aborted = false;
    const runtime = createSpecialistRuntime({
      codex: {
        prompt(input) {
          return new Promise((_resolve, reject) => {
            input.signal?.addEventListener('abort', () => {
              aborted = true;
              reject(new Error('Codex interrompido.'));
            });
          });
        },
      },
    });
    const service = ctx.makeService(true, { runtime, catalog: { async models() { return []; } } });
    const p = ctx.profile({
      name: 'Codex timeout', engine: 'codex', modelID: 'gpt-test', providerID: undefined,
      costPolicy: 'codex-plan', timeoutMs: 1_000,
    });
    const inv = await service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'demorar' });
    const done = await service.waitFor(inv.id);
    expect(aborted).toBe(true);
    expect(done).toMatchObject({
      status: 'timed-out', executionPending: false, terminationConfirmed: true, interruptSupported: true,
    });
    expect(done?.timedOutAt).toBeTypeOf('number');
    expect(done?.error).toContain('Tempo esgotado');
    expect(ctx.directors.get('local')!.delegations.find((d) => d.invocationId === inv.id)?.status).toBe('failed');
  });

  it('timeout sem interrupção mantém o alvo bloqueado e registra custos disponíveis', async () => {
    const ctx = setup();
    const p = ctx.profile({ name: 'Timeout preso', maxParallel: 2, timeoutMs: 1_000 });
    const gate = deferred<SpecialistRuntimeResult>();
    ctx.setHandler(async () => gate.promise);
    ctx.setCancelHandler(() => false);
    ctx.setUsageHandler(() => ({ cost: 0.03, tokensIn: 10, tokensOut: 2 }));
    const inv = await ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'timeout' });
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    const during = ctx.store.getInvocation(inv.id)!;
    expect(during).toMatchObject({ status: 'timed-out', executionPending: true, cancelFailed: true, interruptSupported: false });
    expect(during.cancelError).toContain('não confirmou');
    await expect(ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'concorrente' })).rejects.toMatchObject({ status: 409 });
    gate.resolve({ answer: 'FX_STATUS=OK\nResumo: tarde', targetKind: 'local-codex', targetKey: 'local-codex:thread-t', threadId: 'thread-t' });
    const done = await ctx.service.waitFor(inv.id);
    expect(done).toMatchObject({
      status: 'timed-out', executionPending: false, terminationConfirmed: true, cancelFailed: true,
      lateResultIgnored: true, cost: 0.03, tokensIn: 10, tokensOut: 2,
    });
    expect(done?.summary).toBeUndefined();
    expect(done?.closedAt).toBeDefined();
  });

  it('bloqueia reutilização enquanto o alvo reutilizável estiver executando', async () => {
    const ctx = setup();
    const p = ctx.profile({ name: 'Reuso seguro', ephemeral: false, reuseWindowMs: 60_000, maxParallel: 3 });
    const first = await ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: '1' });
    const firstDone = await ctx.service.waitFor(first.id);
    expect(firstDone).toMatchObject({ status: 'done', closure: 'reused', threadId: 'thread-1' });
    const gate = deferred<SpecialistRuntimeResult>();
    ctx.setCancelHandler(() => false);
    ctx.setHandler(async (input) => {
      input.onTarget?.({ targetKind: 'local-codex', targetKey: 'local-codex:thread-1', threadId: 'thread-1' });
      return gate.promise;
    });
    const second = await ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: '2' });
    await expect(ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: '3' })).rejects.toMatchObject({ status: 409 });
    await ctx.service.cancelInvocation(second.id);
    // Mesmo com interrupção falha/cancelamento pedido, o alvo continua bloqueado enquanto executa.
    await expect(ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: '4' })).rejects.toMatchObject({ status: 409 });
    gate.resolve({ answer: 'FX_STATUS=OK\nResumo: tarde', targetKind: 'local-codex', targetKey: 'local-codex:thread-1', threadId: 'thread-1' });
    const secondDone = await ctx.service.waitFor(second.id);
    expect(secondDone).toMatchObject({ status: 'cancelled', executionPending: false, terminationConfirmed: true });
    ctx.setHandler(async (input) => ({
      answer: 'FX_STATUS=OK\nResumo: reuso', targetKind: 'local-codex', targetKey: 'local-codex:thread-1', threadId: 'thread-1',
      ...(input.reuse ? {} : {}),
    }));
    const third = await ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: '5' });
    expect((await ctx.service.waitFor(third.id))?.status).toBe('done');
    expect(ctx.runtimeCalls.at(-1)?.reuse?.id).toBe(first.id);
  });

  it('timeout no OpenCode local interrompe a sessão e registra custo/tokens', async () => {
    const ctx = setup();
    let interruptedSession = '';
    const runtime = createSpecialistRuntime({
      opencode: {
        async createSession() { return { id: 'ses-1' }; },
        async prompt() { /* fica pendente */ },
        async messages() {
          return [{ type: 'assistant', time: { created: 1_000_000 }, content: [{ type: 'text', text: 'parcial' }] }];
        },
        async interruptSession(sessionID) { interruptedSession = sessionID; return true; },
        async sessionInfo() { return { cost: 0.05, tokens: { input: 20, output: 5 } }; },
      },
      now: () => 1_000_000,
      sleep: async () => new Promise((resolve) => setTimeout(resolve, 10)),
    });
    const service = ctx.makeService(true, { runtime });
    const p = ctx.profile({
      name: 'OpenCode timeout', role: 'implementacao', engine: 'opencode', modelID: 'free-model',
      providerID: 'opencode', costPolicy: 'free-only', timeoutMs: 1_000,
    });
    const inv = await service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'parcial' });
    const done = await service.waitFor(inv.id);
    expect(interruptedSession).toBe('ses-1');
    expect(done).toMatchObject({
      status: 'timed-out', executionPending: false, terminationConfirmed: true, sessionId: 'ses-1',
      cost: 0.05, tokensIn: 20, tokensOut: 5,
    });
    expect(done?.summary).toBeUndefined();
  });

  it('timeout no Worker envia cancel real e registra custo/tokens do task', async () => {
    const ctx = setup();
    let cancelPayload: Record<string, unknown> | undefined;
    const tasks = new Map<string, { id: string; workerId: string; project: string; state: string; sessionId?: string; cost?: number; tokensIn?: number; tokensOut?: number; events: Array<{ kind: string; text?: string; at?: number }> }>();
    const manager = {
      addTask(workerId: string, value: Record<string, unknown>) {
        const task = { id: 'task-timeout', workerId, project: String(value.project), state: 'starting', events: [], sessionId: 'sess-w', cost: 0.07, tokensIn: 30, tokensOut: 6 };
        tasks.set(task.id, task);
        return { id: task.id };
      },
      async enqueue(_workerId: string, kind: string, payload: Record<string, unknown>) {
        if (kind === 'start') {
          const task = tasks.get(String(payload.taskId));
          if (task) task.state = 'working';
          return { ok: true, sessionId: 'sess-w', model: 'free-model', provider: 'opencode' };
        }
        if (kind === 'cancel') {
          cancelPayload = payload;
          const task = tasks.get(String(payload.taskId));
          if (task) task.state = 'interrupted';
          return { ok: true };
        }
        return { ok: true };
      },
      updateTask(id: string, patch: Record<string, unknown>) {
        const task = tasks.get(id);
        if (task) Object.assign(task, patch);
      },
      task: (id: string) => tasks.get(id),
      archiveTask: (id: string) => tasks.delete(id),
    };
    const runtime = createSpecialistRuntime({
      workers: manager,
      now: () => 1_000_000,
      sleep: async () => new Promise((resolve) => setTimeout(resolve, 10)),
    });
    const service = ctx.makeService(true, {
      runtime,
      workers: { list: () => [{ id: 'w1', name: 'SRV', status: 'online' }] },
    });
    const p = ctx.profile({ name: 'Worker timeout', allowedPcs: ['w1'], timeoutMs: 1_000 });
    const inv = await service.invoke({ directorId: 'local', profileId: p.id, pc: 'w1', project: 'C:\\Projetos\\A', objective: 'parcial' });
    const done = await service.waitFor(inv.id);
    expect(cancelPayload).toMatchObject({ taskId: 'task-timeout', sessionId: 'sess-w' });
    expect(done).toMatchObject({
      status: 'timed-out', executionPending: false, terminationConfirmed: true,
      workerId: 'w1', taskId: 'task-timeout', sessionId: 'sess-w', cost: 0.07, tokensIn: 30, tokensOut: 6,
    });
  });

  it('preserva filas, delegações e histórico existentes do diretor', async () => {
    const ctx = setup();
    const added = ctx.directors.addDelegation('local', {
      targetKey: 'existente:1', targetKind: 'local-codex', targetName: 'Agente Existente', project: 'C:\\Outro', projectName: 'Outro',
      instruction: 'tarefa existente', complexity: 'high', status: 'working', auto: false, round: 2, chainId: 'chain-existente',
    });
    expect(added.ok).toBe(true);
    ctx.directors.append('local', { role: 'ceo', text: 'mensagem antiga preservada' });
    const before = structuredClone(ctx.directors.get('local')!);
    const existing = before.delegations.find((d) => d.targetKey === 'existente:1')!;
    const oldMessages = before.thread.map((message) => `${message.role}:${message.text}`);
    const p = ctx.profile({ name: 'Sem interferir' });
    const inv = await ctx.service.invoke({ directorId: 'local', profileId: p.id, pc: 'local', project: 'C:\\Projetos\\A', objective: 'novo' });
    await ctx.service.waitFor(inv.id);
    const after = ctx.directors.get('local')!;
    expect(after.delegations.find((d) => d.targetKey === 'existente:1')).toMatchObject({
      status: 'working', instruction: 'tarefa existente', complexity: 'high', chainId: 'chain-existente', targetName: 'Agente Existente',
    });
    expect(after.delegations.length).toBe(before.delegations.length + 1);
    expect(after.thread.slice(0, oldMessages.length).map((message) => `${message.role}:${message.text}`)).toEqual(oldMessages);
    expect(after.thread.some((message) => message.kind === 'return' && message.author === 'Sem interferir')).toBe(true);
  });

  it('Worker: start recebido com resposta perdida mantém executionPending até confirmação terminal', async () => {
    const ctx = setup();
    const fake = makeFakeWorkers();
    let startCount = 0;
    fake.setOnStart((task) => {
      startCount += 1;
      task.state = 'working';
      return { ok: false, error: 'O Worker não respondeu a tempo.' };
    });
    // Aceita o cancelamento, mas o estado terminal ainda não chegou ao painel.
    fake.setOnCancel(() => ({ ok: true }));
    const runtime = createSpecialistRuntime({ workers: fake.manager, now: () => 1_000_000, sleep: async () => undefined });
    const service = ctx.makeService(true, { runtime, workers: { list: () => [{ id: 'w1', name: 'SRV', status: 'online' }] } });
    const p = ctx.profile({ name: 'Worker perdido', allowedPcs: ['w1'], timeoutMs: 60_000 });
    const inv = await service.invoke({ directorId: 'local', profileId: p.id, pc: 'w1', project: 'C:\\Projetos\\A', objective: 'perdido' });
    await settle();
    const pending = ctx.store.getInvocation(inv.id)!;
    expect(pending).toMatchObject({ executionPending: true, workerId: 'w1', taskId: 'task-1' });
    expect(pending.pendingReason).toBeTruthy();
    expect(pending.terminationConfirmed).not.toBe(true);
    expect(fake.calls.filter((call) => call.kind === 'start')).toHaveLength(1);
    expect(fake.calls.filter((call) => call.kind === 'cancel')[0]?.payload).toMatchObject({ taskId: 'task-1' });
    await expect(service.invoke({ directorId: 'local', profileId: p.id, pc: 'w1', project: 'C:\\Projetos\\A', objective: 'duplicado' })).rejects.toMatchObject({ status: 409 });
    expect(startCount).toBe(1);
    expect(fake.tasks.size).toBe(1);
    // Só a confirmação terminal posterior libera o alvo.
    fake.tasks.get('task-1')!.state = 'interrupted';
    const done = await service.waitFor(inv.id);
    expect(done).toMatchObject({ status: 'failed', executionPending: false, terminationConfirmed: true, workerId: 'w1', taskId: 'task-1' });
    expect(done?.error).toMatch(/interrompida|remota/i);
    expect(startCount).toBe(1);
    expect(ctx.store.activeInvocations()).toHaveLength(0);
  });

  it('Worker: enqueue ok:false por timeout e cancelamento offline mantêm bloqueio até confirmação terminal', async () => {
    const ctx = setup();
    const fake = makeFakeWorkers();
    fake.setOnStart(() => ({ ok: false, error: 'O Worker não respondeu a tempo.' }));
    fake.setOnCancel(() => ({ ok: false, error: 'FX Worker está desconectado.' }));
    const runtime = createSpecialistRuntime({ workers: fake.manager, now: () => 1_000_000, sleep: async () => undefined });
    const service = ctx.makeService(true, { runtime, workers: { list: () => [{ id: 'w1', name: 'SRV', status: 'online' }] } });
    const p = ctx.profile({ name: 'Worker offline', allowedPcs: ['w1'], timeoutMs: 60_000 });
    const inv = await service.invoke({ directorId: 'local', profileId: p.id, pc: 'w1', project: 'C:\\Projetos\\A', objective: 'offline' });
    await settle(30);
    const pending = ctx.store.getInvocation(inv.id)!;
    expect(pending).toMatchObject({
      executionPending: true, cancelFailed: true, interruptSupported: false, workerId: 'w1', taskId: 'task-1',
    });
    expect(pending.cancelError).toContain('desconectado');
    expect(pending.pendingReason).toBeTruthy();
    await expect(service.invoke({ directorId: 'local', profileId: p.id, pc: 'w1', project: 'C:\\Projetos\\A', objective: 'outro' })).rejects.toMatchObject({ status: 409 });
    expect(fake.tasks.size).toBe(1);
    expect(fake.calls.filter((call) => call.kind === 'start')).toHaveLength(1);
    // Worker volta/confirma estado terminal: então o alvo é liberado e pode ser usado de novo.
    const task = fake.tasks.get('task-1')!;
    task.state = 'failed';
    task.error = 'cancelado com falha';
    const done = await service.waitFor(inv.id);
    expect(done).toMatchObject({ status: 'failed', executionPending: false, terminationConfirmed: true });
    expect(done?.error).toBe('cancelado com falha');
    expect(ctx.store.activeInvocations()).toHaveLength(0);
    fake.setOnStart((next) => {
      next.state = 'working';
      setTimeout(() => {
        next.state = 'idle';
        // Resposta real usa quebras de linha; o retorno estruturado exige FX_STATUS=OK em linha própria.
        next.events.push({ kind: 'answer', text: ['FX_STATUS=OK', 'Resumo: liberado'].join(String.fromCharCode(10)), at: 1_000_001 });
      }, 5);
      return { ok: true, sessionId: 'sess-w' };
    });
    const next = await service.invoke({ directorId: 'local', profileId: p.id, pc: 'w1', project: 'C:\\Projetos\\A', objective: 'depois' });
    const nextDone = await service.waitFor(next.id);
    expect(nextDone?.status).toBe('done');
    expect(ctx.store.activeInvocations()).toHaveLength(0);
  });

  it('resposta atrasada do Worker após cancelamento não sobrescreve o resultado cancelado', async () => {
    const ctx = setup();
    const fake = makeFakeWorkers();
    fake.setOnStart((task) => {
      task.state = 'working';
      return { ok: false, error: 'O Worker não respondeu a tempo.' };
    });
    fake.setOnCancel(() => ({ ok: true }));
    const runtime = createSpecialistRuntime({ workers: fake.manager, now: () => 1_000_000, sleep: async () => undefined });
    const service = ctx.makeService(true, { runtime, workers: { list: () => [{ id: 'w1', name: 'SRV', status: 'online' }] } });
    const p = ctx.profile({ name: 'Worker tardio', allowedPcs: ['w1'], timeoutMs: 60_000 });
    const inv = await service.invoke({ directorId: 'local', profileId: p.id, pc: 'w1', project: 'C:\\Projetos\\A', objective: 'cancelar' });
    await settle();
    const cancelling = await service.cancelInvocation(inv.id);
    expect(cancelling).toMatchObject({ status: 'cancelling', executionPending: true });
    expect(cancelling.cancelRequestedAt).toBeTypeOf('number');
    // O Worker só reporta depois uma resposta de sucesso atrasada; ela não pode virar resultado.
    const task = fake.tasks.get('task-1')!;
    task.events.push({ kind: 'answer', text: 'FX_STATUS=OK\\nResumo: atrasado\\nEntregas/arquivos: atrasado.md', at: 1_000_050 });
    task.state = 'idle';
    const done = await service.waitFor(inv.id);
    expect(done).toMatchObject({
      status: 'cancelled', executionPending: false, terminationConfirmed: true, lateResultIgnored: true,
    });
    expect(done?.summary).toBeUndefined();
    expect(done?.deliveries).toBeUndefined();
    expect(done?.result).toBeUndefined();
    expect(ctx.directors.get('local')!.delegations.find((delegation) => delegation.invocationId === inv.id)?.status).toBe('cancelled');
    expect(ctx.store.activeInvocations()).toHaveLength(0);
  });

  it('Worker reutilizado: prompt com resposta perdida e idle antigo mantém bloqueio até confirmação do novo turno', async () => {
    const ctx = setup();
    const fake = makeFakeWorkers();
    let startCalls = 0;
    let promptCalls = 0;
    let promptPayload: Record<string, unknown> | undefined;
    fake.setOnStart((task) => {
      startCalls += 1;
      task.state = 'working';
      setTimeout(() => {
        task.state = 'idle';
        task.events.push({
          kind: 'answer',
          text: ['FX_STATUS=OK', 'Resumo: antigo', 'Entregas/arquivos: antigo.md'].join(String.fromCharCode(10)),
          at: 1_000_001,
        });
      }, 5);
      return { ok: true, sessionId: 'sess-reuse', model: 'free-model', provider: 'opencode' };
    });
    const runtime = createSpecialistRuntime({ workers: fake.manager, now: () => 1_000_000, sleep: async () => undefined });
    const service = ctx.makeService(true, { runtime, workers: { list: () => [{ id: 'w1', name: 'SRV', status: 'online' }] } });
    const p = ctx.profile({
      name: 'Worker reutilizável', allowedPcs: ['w1'], ephemeral: false, reuseWindowMs: 60_000, maxParallel: 2, timeoutMs: 60_000,
    });
    const first = await service.invoke({ directorId: 'local', profileId: p.id, pc: 'w1', project: 'C:\\Projetos\\A', objective: 'primeiro' });
    const firstDone = await service.waitFor(first.id);
    expect(firstDone).toMatchObject({ status: 'done', closure: 'reused', workerId: 'w1', taskId: 'task-1', sessionId: 'sess-reuse' });
    expect(firstDone?.summary).toBe('antigo');
    const task = fake.tasks.get('task-1')!;
    expect(task.state).toBe('idle');
    const oldEvents = task.events.length;
    // Segundo turno: o Worker recebe o prompt, mas a resposta se perde e o estado antigo permanece idle.
    fake.setOnPrompt((_task, payload) => {
      promptCalls += 1;
      promptPayload = payload;
      return { ok: false, error: 'O Worker não respondeu a tempo.' };
    });
    fake.setOnCancel(() => ({ ok: false, error: 'FX Worker está desconectado.' }));
    const second = await service.invoke({ directorId: 'local', profileId: p.id, pc: 'w1', project: 'C:\\Projetos\\A', objective: 'segundo' });
    expect(second).toMatchObject({ reuseFromInvocationId: first.id, workerId: 'w1', taskId: 'task-1', sessionId: 'sess-reuse' });
    await settle(30);
    const pending = ctx.store.getInvocation(second.id)!;
    expect(pending).toMatchObject({
      executionPending: true, cancelFailed: true, interruptSupported: false, workerId: 'w1', taskId: 'task-1',
    });
    expect(pending.pendingReason).toBeTruthy();
    expect(pending.cancelError).toContain('desconectado');
    expect(pending.summary).toBeUndefined();
    expect(pending.result).toBeUndefined();
    expect(promptCalls).toBe(1);
    expect(promptPayload).toMatchObject({ taskId: 'task-1', sessionId: 'sess-reuse' });
    expect(startCalls).toBe(1);
    expect(task.state).toBe('idle');
    expect(task.events.length).toBe(oldEvents);
    await expect(service.invoke({ directorId: 'local', profileId: p.id, pc: 'w1', project: 'C:\\Projetos\\A', objective: 'bloqueado' })).rejects.toMatchObject({ status: 409 });
    expect(ctx.store.activeInvocations()).toHaveLength(1);
    // Confirmação terminal do novo turno (interrupção reportada) libera o alvo.
    task.state = 'interrupted';
    const secondDone = await service.waitFor(second.id);
    expect(secondDone).toMatchObject({ status: 'failed', executionPending: false, terminationConfirmed: true });
    expect(secondDone?.summary).toBeUndefined();
    expect(secondDone?.result).toBeUndefined();
    expect(secondDone?.deliveries).toBeUndefined();
    expect(ctx.store.activeInvocations()).toHaveLength(0);
    // Nova invocação é permitida e recebe apenas a resposta do novo turno.
    fake.setOnPrompt((live) => {
      promptCalls += 1;
      live.state = 'working';
      setTimeout(() => {
        live.state = 'idle';
        live.events.push({
          kind: 'answer',
          text: ['FX_STATUS=OK', 'Resumo: novo', 'Entregas/arquivos: novo.md'].join(String.fromCharCode(10)),
          at: 1_000_100,
        });
      }, 5);
      return { ok: true, sessionId: 'sess-reuse' };
    });
    const third = await service.invoke({ directorId: 'local', profileId: p.id, pc: 'w1', project: 'C:\\Projetos\\A', objective: 'terceiro' });
    const thirdDone = await service.waitFor(third.id);
    expect(thirdDone?.status).toBe('done');
    expect(thirdDone?.summary).toBe('novo');
    expect(thirdDone?.summary).not.toBe('antigo');
    expect(promptCalls).toBe(2);
    expect(startCalls).toBe(1);
  });
});
