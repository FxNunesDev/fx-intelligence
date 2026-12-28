// Execução real dos especialistas usando os canais já existentes:
// Codex local (thread), OpenCode local (sessão) e Worker (tarefa/fila). Sem novo protocolo de Worker.
// Cancelamento/timeout usam interrupção real (abort do Codex, interrupt do OpenCode, cancel do Worker)
// e o runtime só termina quando a execução real termina.
import type { SpecialistInvocation } from '../../shared/specialists';
import { tr } from '../../shared/i18n';
import type { SpecialistRuntime, SpecialistRuntimeInput, SpecialistRuntimePending, SpecialistRuntimeResult, SpecialistRuntimeUsage } from './service';

export interface SpecialistWorkerTaskLike {
  id: string;
  workerId: string;
  project: string;
  state: string;
  error?: string;
  sessionId?: string;
  model?: string;
  provider?: string;
  events: Array<{ kind: string; text?: string; at?: number }>;
  cost?: number;
  tokensIn?: number;
  tokensOut?: number;
}

export interface SpecialistWorkerManagerLike {
  addTask(workerId: string, value: Record<string, unknown>): { id: string };
  enqueue(workerId: string, kind: string, payload: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>;
  updateTask(id: string, patch: Record<string, unknown>): void;
  task(id: string): SpecialistWorkerTaskLike | undefined;
  event?(workerId: string, event: Record<string, unknown>): boolean;
  archiveTask?(id: string): boolean;
}

export interface SpecialistCodexLike {
  prompt(input: {
    threadId?: string;
    directory: string;
    prompt: string;
    model?: string;
    effort?: string;
    mode?: 'plan' | 'build';
    timeoutMs?: number;
    signal?: AbortSignal;
    onThreadId?: (threadId: string) => void;
  }): Promise<{ answer: string; threadId?: string }>;
}

export interface SpecialistOpenCodeLike {
  createSession(input: { directory: string; title?: string; agent?: 'plan' | 'build'; model?: { id: string; providerID: string } }): Promise<{ id: string } | undefined>;
  prompt(sessionID: string, text: string): Promise<void>;
  messages(sessionID: string, limit?: number): Promise<unknown[]>;
  archiveSession?(sessionID: string): Promise<void>;
  interruptSession?(sessionID: string): Promise<boolean>;
  sessionInfo?(sessionID: string): Promise<unknown>;
}

export interface SpecialistRuntimeDeps {
  workers?: SpecialistWorkerManagerLike;
  codex?: SpecialistCodexLike;
  opencode?: SpecialistOpenCodeLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

interface OpenCodeMessage {
  type?: string;
  finish?: string;
  error?: { message?: string } | string;
  time?: { created?: number; completed?: number };
  content?: Array<{ type?: string; text?: string }>;
}

interface OpenCodeInfoLike {
  cost?: number;
  tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } };
}

function decodeAnswer(value: string): string {
  try {
    const bin = atob(value);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return value;
  }
}

function openCodeText(row: OpenCodeMessage): string {
  return (row.content ?? []).flatMap((part) => (part.type === 'text' && part.text ? [part.text] : [])).join('\n').trim();
}

function openCodeCompleted(row: OpenCodeMessage): boolean {
  if (row.error) return true;
  if (typeof row.time?.completed === 'number') return true;
  return typeof row.finish === 'string' && row.finish.trim().length > 0 && !/error|tool-calls/i.test(row.finish);
}

/** Erros do gerenciador em que o comando comprovadamente não chegou ao Worker. */
function workerPreDispatchFailure(message: string): boolean {
  return /(desconectad[oa]|atualizando|revogado|n[aã]o est[aá] online|offline)/i.test(message);
}

export function createSpecialistRuntime(deps: SpecialistRuntimeDeps): SpecialistRuntime {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const interrupted = new Set<string>();
  const cancelRequested = new Set<string>();
  const cancelInFlight = new Map<string, Promise<boolean>>();
  const cancelErrors = new Map<string, string>();

  function enqueueWorkerCancel(invocationId: string, workerId: string, taskId: string, sessionId?: string): Promise<boolean> {
    const existing = cancelInFlight.get(invocationId);
    if (existing) return existing;
    const request = (async () => {
      if (!deps.workers) {
        cancelErrors.set(invocationId, tr('WorkerManager indisponível neste servidor.'));
        return false;
      }
      try {
        const result = await deps.workers.enqueue(workerId, 'cancel', {
          taskId,
          ...(sessionId ? { sessionId } : {}),
        }, 15_000);
        if (result && result.ok !== false) {
          cancelErrors.delete(invocationId);
          interrupted.add(invocationId);
          return true;
        }
        cancelErrors.set(invocationId, typeof result?.error === 'string' ? result.error : '');
        return false;
      } catch (error) {
        cancelErrors.set(invocationId, error instanceof Error ? error.message : '');
        return false;
      }
    })().finally(() => { cancelInFlight.delete(invocationId); });
    cancelInFlight.set(invocationId, request);
    return request;
  }

  async function openCodeUsage(sessionId: string | undefined): Promise<SpecialistRuntimeUsage> {
    if (!sessionId || !deps.opencode?.sessionInfo) return {};
    try {
      const info = await deps.opencode.sessionInfo(sessionId) as OpenCodeInfoLike | undefined;
      if (!info) return {};
      return {
        ...(typeof info.cost === 'number' && Number.isFinite(info.cost) ? { cost: info.cost } : {}),
        ...(typeof info.tokens?.input === 'number' ? { tokensIn: info.tokens.input } : {}),
        ...(typeof info.tokens?.output === 'number' ? { tokensOut: info.tokens.output } : {}),
      };
    } catch {
      return {};
    }
  }

  async function runWorker(input: SpecialistRuntimeInput): Promise<SpecialistRuntimeResult> {
    const workers = deps.workers;
    if (!workers) throw new Error(tr('WorkerManager indisponível neste servidor.'));
    const { profile, invocation, reuse, prompt } = input;
    const workerId = invocation.pc;
    const engine = profile.engine === 'codex' ? 'codex' : 'opencode';
    const reusedTask = Boolean(reuse?.taskId);
    let taskId = reuse?.taskId;
    let sessionId = reuse?.sessionId;
    // Referência do turno anterior: estado/eventos existentes nunca confirmam o novo turno.
    let priorAnswerCount = 0;
    let priorEventCount = 0;
    let baselineState = 'starting';
    let sawActiveTurn = false;
    const startedAt = now();
    let remoteOutcomeUnconfirmed = false;
    let cancelFailureRegistered = false;
    let pollCount = 0;
    let lastCancelAt = Date.now();

    const waitTick = async (): Promise<void> => {
      await sleep(800);
      // Mesmo com sleep injetado resolvido imediatamente nos testes, não prende o event loop.
      await new Promise<void>((resolve) => setImmediate(resolve));
    };
    const notifyPending = (pending: SpecialistRuntimePending): void => {
      input.onPending?.(pending);
    };
    const registerCancelFailure = (reason?: string): void => {
      if (cancelFailureRegistered) return;
      cancelFailureRegistered = true;
      const detail = cancelErrors.get(invocation.id);
      const base = reason ?? tr('Worker offline ou não confirmou o cancelamento; alvo mantido bloqueado até confirmação terminal.');
      notifyPending({
        reason: detail && !base.includes(detail) ? `${base} (${detail})` : base,
        cancelFailed: true,
        interruptSupported: false,
      });
    };
    const requestCancel = async (): Promise<boolean> => {
      if (!taskId) return false;
      lastCancelAt = Date.now();
      const ok = await enqueueWorkerCancel(invocation.id, workerId, taskId, sessionId);
      if (ok) {
        cancelFailureRegistered = false;
        notifyPending({
          reason: tr('Cancelamento remoto aceito; aguardando confirmação do estado terminal.'),
          cancelFailed: false,
          interruptSupported: true,
        });
        return true;
      }
      registerCancelFailure();
      return false;
    };
    const markRemoteAmbiguous = async (reason: string): Promise<void> => {
      remoteOutcomeUnconfirmed = true;
      notifyPending({ reason });
      await requestCancel();
    };
    const cancellationActive = (): boolean =>
      remoteOutcomeUnconfirmed || cancelRequested.has(invocation.id) || interrupted.has(invocation.id);
    const shouldRetryCancel = (): boolean =>
      cancellationActive() && (pollCount % 100 === 0 || Date.now() - lastCancelAt >= 2_000);
    const commandTimeoutMs = Math.min(60_000, Math.max(1, input.timeoutMs));
    const enqueueCommand = (kind: 'start' | 'prompt', payload: Record<string, unknown>): Promise<Record<string, unknown> | undefined> =>
      new Promise((resolve) => {
        let settled = false;
        const finish = (value?: Record<string, unknown>) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(value);
        };
        const timer = setTimeout(() => finish(undefined), commandTimeoutMs);
        timer.unref?.();
        let pending: Promise<Record<string, unknown>>;
        try {
          pending = workers.enqueue(workerId, kind, payload, commandTimeoutMs);
        } catch {
          finish(undefined);
          return;
        }
        pending.then((value) => finish(value), () => finish(undefined));
      });

    if (taskId) {
      input.onTarget?.({
        targetKind: 'fx', targetKey: `fx:${workerId}:${taskId}`, workerId, taskId,
        ...(sessionId ? { sessionId } : {}),
      });
      const existing = workers.task(taskId);
      if (!existing || existing.workerId !== workerId) throw new Error(tr('Tarefa reutilizada do especialista não encontrada neste Worker.'));
      sessionId = existing.sessionId ?? reuse?.sessionId ?? sessionId;
      priorAnswerCount = existing.events.filter((event) => event.kind === 'answer').length;
      priorEventCount = existing.events.length;
      baselineState = existing.state;
      if (input.signal?.aborted || cancelRequested.has(invocation.id)) throw new Error(tr('Execução interrompida.'));
      const result = await enqueueCommand('prompt', {
        taskId,
        sessionId: sessionId ?? '',
        prompt,
        userText: prompt,
        project: existing.project || invocation.project,
        existingProject: true,
        engine,
        mode: invocation.mode,
        modelID: invocation.modelID,
        ...(invocation.providerID ? { providerID: invocation.providerID } : {}),
        effort: invocation.effort,
        paidApproved: invocation.paidApproved === true,
      });
      if (!result || result.ok === false) {
        const reason = typeof result?.error === 'string' ? result.error : tr('A continuação do especialista não iniciou.');
        if (result?.ok === false && workerPreDispatchFailure(reason)) throw new Error(reason);
        await markRemoteAmbiguous(tr('Resposta inconclusiva do Worker no prompt; execução remota pode ter iniciado. Solicitando cancelamento e confirmação terminal.'));
      } else {
        if (typeof result.sessionId === 'string' && result.sessionId) {
          sessionId = result.sessionId;
          input.onTarget?.({ targetKind: 'fx', targetKey: `fx:${workerId}:${taskId}`, workerId, taskId, sessionId });
        }
        workers.event?.(workerId, { taskId, kind: 'user', text: prompt });
        workers.updateTask(taskId, { mode: invocation.mode, error: undefined, providerError: undefined });
        if (input.signal?.aborted || cancelRequested.has(invocation.id) || interrupted.has(invocation.id)) {
          remoteOutcomeUnconfirmed = true;
          notifyPending({ reason: tr('Cancelamento solicitado durante o início remoto; aguardando confirmação terminal.') });
          await requestCancel();
        }
      }
    } else {
      if (input.signal?.aborted || cancelRequested.has(invocation.id)) throw new Error(tr('Execução interrompida.'));
      const task = workers.addTask(workerId, {
        project: invocation.project,
        prompt,
        title: `Especialista: ${profile.name}`,
        state: 'starting',
        engine,
        mode: invocation.mode,
      });
      taskId = task.id;
      // Registra o alvo antes de aguardar o enqueue: cancelamento tardio já conhece taskId.
      input.onTarget?.({ targetKind: 'fx', targetKey: `fx:${workerId}:${taskId}`, workerId, taskId });
      const result = await enqueueCommand('start', {
        project: invocation.project,
        prompt,
        title: `Especialista: ${profile.name}`,
        taskId,
        engine,
        mode: invocation.mode,
        modelID: invocation.modelID,
        ...(invocation.providerID ? { providerID: invocation.providerID } : {}),
        effort: invocation.effort,
        paidApproved: invocation.paidApproved === true,
      });
      if (!result || result.ok === false) {
        const reason = typeof result?.error === 'string' ? result.error : tr('A tarefa do especialista não iniciou.');
        if (result?.ok === false && workerPreDispatchFailure(reason)) {
          workers.updateTask(taskId, { state: 'failed', error: reason });
          throw new Error(reason);
        }
        await markRemoteAmbiguous(tr('Resposta inconclusiva do Worker no start; execução remota pode ter iniciado. Solicitando cancelamento e confirmação terminal.'));
      } else {
        sessionId = typeof result.sessionId === 'string' ? result.sessionId : undefined;
        if (sessionId) input.onTarget?.({ targetKind: 'fx', targetKey: `fx:${workerId}:${taskId}`, workerId, taskId, sessionId });
        workers.updateTask(taskId, {
          state: 'working', engine, mode: invocation.mode,
          ...(sessionId ? { sessionId } : {}),
          ...(typeof result.model === 'string' ? { model: result.model } : { model: invocation.modelID }),
          ...(typeof result.provider === 'string' ? { provider: result.provider } : invocation.providerID ? { provider: invocation.providerID } : {}),
          ...(typeof result.effort === 'string' && result.effort ? { effort: result.effort } : {}),
        });
        if (input.signal?.aborted || cancelRequested.has(invocation.id) || interrupted.has(invocation.id)) {
          remoteOutcomeUnconfirmed = true;
          notifyPending({ reason: tr('Cancelamento solicitado durante o início remoto; aguardando confirmação terminal.') });
          await requestCancel();
        }
      }
    }

    // O Worker é dono do processo real: só encerra a invocação após confirmação terminal DO NOVO TURNO.
    while (true) {
      await waitTick();
      pollCount += 1;
      const task = workers.task(taskId);
      if (!task) {
        if (cancellationActive()) {
          registerCancelFailure(tr('Tarefa remota não encontrada para confirmar o estado terminal; alvo mantido bloqueado.'));
          if (shouldRetryCancel()) await requestCancel();
          continue;
        }
        throw new Error(tr('Tarefa do especialista desapareceu do Worker.'));
      }
      const activeState = task.state === 'starting' || task.state === 'working' || task.state === 'waiting';
      if (activeState) sawActiveTurn = true;
      const answerEvents = task.events.filter((event) => event.kind === 'answer');
      const freshAnswers = answerEvents.length >= priorAnswerCount
        ? answerEvents.slice(priorAnswerCount)
        : answerEvents.filter((event) => (event.at ?? 0) >= startedAt);
      const last = freshAnswers.at(-1);
      const text = last?.text ? decodeAnswer(last.text) : '';
      const freshEvents = task.events.length >= priorEventCount
        ? task.events.slice(priorEventCount)
        : task.events.filter((event) => (event.at ?? 0) >= startedAt);
      // O evento "user" é inserido pelo próprio runtime ao reenviar o prompt; não é prova do Worker.
      // Só eventos de conclusão/erro do novo turno contam como confirmação terminal.
      const freshWorkerEvidence = freshEvents.some((event) =>
        event.kind === 'answer'
        || event.kind === 'provider_error'
        || event.kind === 'error'
        || (event.kind === 'activity' && /conclu|terminou sem texto/i.test(event.text ?? '')));
      const terminalState = task.state === 'idle' || task.state === 'failed' || task.state === 'interrupted';
      const confirmedTerminal = terminalState && (
        !reusedTask
        || sawActiveTurn
        || freshWorkerEvidence
        || task.state !== baselineState
      );
      if (terminalState && !confirmedTerminal) {
        // Estado terminal antigo (ex.: idle da sessão reutilizada) não confirma o novo turno.
        // Se a execução pode ter iniciado, o cancelamento é retentado e o bloqueio permanece.
        if (shouldRetryCancel()) await requestCancel();
        continue;
      }
      if (task.state === 'failed') {
        if (remoteOutcomeUnconfirmed) throw new Error(task.error || tr('Execução remota encerrada sem confirmação de conclusão; resultado tardio ignorado.'));
        throw new Error(task.error || tr('A tarefa do especialista falhou no Worker.'));
      }
      if (task.state === 'interrupted') throw new Error(task.error || tr('Execução interrompida.'));
      if (task.state === 'idle') {
        if (cancellationActive()) {
          throw new Error(text
            ? tr('Execução remota encerrada sem confirmação de conclusão; resultado tardio ignorado.')
            : tr('Execução interrompida.'));
        }
        if (text) {
          const finalSessionId = task.sessionId ?? sessionId;
          return {
            answer: text,
            targetKind: 'fx',
            targetKey: `fx:${workerId}:${taskId}`,
            workerId,
            taskId,
            ...(finalSessionId ? { sessionId: finalSessionId } : {}),
            ...(typeof task.cost === 'number' ? { cost: task.cost } : {}),
            ...(typeof task.tokensIn === 'number' ? { tokensIn: task.tokensIn } : {}),
            ...(typeof task.tokensOut === 'number' ? { tokensOut: task.tokensOut } : {}),
          };
        }
        throw new Error(tr('O especialista no Worker não retornou texto.'));
      }
      if (shouldRetryCancel()) await requestCancel();
    }
  }

  async function runLocalCodex(input: SpecialistRuntimeInput): Promise<SpecialistRuntimeResult> {
    const codex = deps.codex;
    if (!codex) throw new Error(tr('Codex local indisponível neste servidor.'));
    const { invocation, reuse, prompt, timeoutMs, signal } = input;
    if (signal?.aborted) throw new Error(tr('Execução interrompida.'));
    const result = await codex.prompt({
      ...(reuse?.threadId ? { threadId: reuse.threadId } : {}),
      directory: invocation.project,
      prompt,
      model: invocation.modelID,
      effort: invocation.effort,
      mode: invocation.mode,
      timeoutMs,
      ...(signal ? { signal } : {}),
      onThreadId: (threadId) => input.onTarget?.({ targetKind: 'local-codex', targetKey: `local-codex:${threadId}`, threadId }),
    });
    const threadId = result.threadId ?? reuse?.threadId;
    if (threadId) input.onTarget?.({ targetKind: 'local-codex', targetKey: `local-codex:${threadId}`, threadId });
    return {
      answer: result.answer,
      targetKind: 'local-codex',
      targetKey: `local-codex:${threadId ?? `${invocation.pc}:${invocation.id}`}`,
      ...(threadId ? { threadId } : {}),
    };
  }

  async function runLocalOpenCode(input: SpecialistRuntimeInput): Promise<SpecialistRuntimeResult> {
    const opencode = deps.opencode;
    if (!opencode) throw new Error(tr('OpenCode local indisponível neste servidor.'));
    const { profile, invocation, reuse, prompt, signal } = input;
    let sessionId = reuse?.sessionId;
    if (sessionId) {
      input.onTarget?.({ targetKind: 'local-opencode', targetKey: `local-opencode:${sessionId}`, sessionId });
    } else {
      if (signal?.aborted) throw new Error(tr('Execução interrompida.'));
      const created = await opencode.createSession({
        directory: invocation.project,
        title: `Especialista: ${profile.name}`,
        agent: invocation.mode,
        model: { id: invocation.modelID, providerID: invocation.providerID ?? '' },
      });
      if (!created?.id) throw new Error(tr('OpenCode não retornou a sessão do especialista.'));
      sessionId = created.id;
      input.onTarget?.({ targetKind: 'local-opencode', targetKey: `local-opencode:${sessionId}`, sessionId });
    }
    if (signal?.aborted || interrupted.has(invocation.id)) throw new Error(tr('Execução interrompida.'));
    const activeSessionId = sessionId;
    const startedAt = now();
    await opencode.prompt(activeSessionId, prompt);
    // Aguarda a mensagem de assistente CONCLUÍDA (time.completed ou finish final), nunca parcial.
    while (true) {
      await sleep(700);
      if (interrupted.has(invocation.id) || signal?.aborted) throw new Error(tr('Execução interrompida.'));
      let rows: OpenCodeMessage[];
      try {
        rows = (await opencode.messages(activeSessionId, 30)) as OpenCodeMessage[];
      } catch {
        // erro transitório de leitura: tenta de novo; conclusão só ocorre com mensagem completa
        continue;
      }
      const fresh = rows.filter((row) => row.type === 'assistant' && (row.time?.completed ?? row.time?.created ?? 0) >= startedAt);
      const withError = fresh.find((row) => row.error);
      if (withError) {
        const error = withError.error;
        throw new Error(typeof error === 'string' ? error : (error?.message || tr('O OpenCode retornou erro no especialista.')));
      }
      const completed = fresh.filter((row) => openCodeCompleted(row) && openCodeText(row));
      const answer = completed.at(-1) ? openCodeText(completed[completed.length - 1]) : '';
      if (answer) {
        const usage = await openCodeUsage(activeSessionId);
        return { answer, targetKind: 'local-opencode', targetKey: `local-opencode:${activeSessionId}`, sessionId: activeSessionId, ...usage };
      }
    }
  }

  return {
    execute(input: SpecialistRuntimeInput): Promise<SpecialistRuntimeResult> {
      if (input.invocation.pc !== 'local') return runWorker(input);
      return input.profile.engine === 'codex' ? runLocalCodex(input) : runLocalOpenCode(input);
    },
    async cancel(invocation: SpecialistInvocation): Promise<boolean> {
      if (interrupted.has(invocation.id)) return true;
      cancelRequested.add(invocation.id);
      try {
        if (invocation.pc !== 'local') {
          if (!deps.workers || !invocation.workerId || !invocation.taskId) return false;
          return await enqueueWorkerCancel(invocation.id, invocation.workerId, invocation.taskId, invocation.sessionId);
        }
        if (invocation.targetKind === 'local-opencode') {
          if (!deps.opencode?.interruptSession || !invocation.sessionId) return false;
          const ok = await deps.opencode.interruptSession(invocation.sessionId);
          if (!ok) return false;
          interrupted.add(invocation.id);
          return true;
        }
        if (invocation.targetKind === 'local-codex' || invocation.engine === 'codex') {
          if (!deps.codex) return false;
          interrupted.add(invocation.id);
          return true;
        }
        return false;
      } catch {
        return false;
      }
    },
    async close(invocation: SpecialistInvocation): Promise<void> {
      try {
        if (invocation.targetKind === 'fx' && invocation.taskId) {
          deps.workers?.archiveTask?.(invocation.taskId);
        } else if (invocation.targetKind === 'local-opencode' && invocation.sessionId) {
          await deps.opencode?.archiveSession?.(invocation.sessionId);
        }
      } catch {
        // fechamento é melhor esforço; o ledger guarda o resultado
      }
    },
    async usage(invocation: SpecialistInvocation): Promise<SpecialistRuntimeUsage> {
      if (invocation.pc !== 'local' && invocation.workerId && invocation.taskId) {
        const task = deps.workers?.task(invocation.taskId);
        if (!task) return {};
        return {
          ...(typeof task.cost === 'number' ? { cost: task.cost } : {}),
          ...(typeof task.tokensIn === 'number' ? { tokensIn: task.tokensIn } : {}),
          ...(typeof task.tokensOut === 'number' ? { tokensOut: task.tokensOut } : {}),
        };
      }
      if (invocation.targetKind === 'local-opencode' || invocation.engine === 'opencode') return openCodeUsage(invocation.sessionId);
      return {};
    },
  };
}
