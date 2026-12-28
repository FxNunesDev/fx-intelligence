// Execução das falas da Sala de Reunião pelos canais já existentes:
// Codex local (thread efêmero), OpenCode local (sessão efêmera) e Worker (tarefa efêmera via start/prompt/cancel).
// Registra o alvo assim que disponível, cancela de verdade (abort/kill do Codex, interrupt do OpenCode,
// cancel do Worker) e NUNCA presume encerramento remoto por timeout local: o Worker só termina quando a tarefa muda
// para estado terminal/idle; cancelamento sem confirmação mantém a execução pendente para o serviço bloquear o alvo.
import type { MeetingParticipant } from '../../shared/meetings';

export class MeetingTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MeetingTimeoutError';
  }
}

export interface MeetingWorkerTaskLike {
  id: string;
  workerId?: string;
  project?: string;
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

export interface MeetingWorkerManagerLike {
  addTask(workerId: string, value: Record<string, unknown>): { id: string };
  enqueue(workerId: string, kind: string, payload: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>;
  task(id: string): MeetingWorkerTaskLike | undefined;
  updateTask(id: string, patch: Record<string, unknown>): void;
  event?(workerId: string, event: Record<string, unknown>): boolean;
  archiveTask?(id: string): boolean;
}

export interface MeetingCodexLike {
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

export interface MeetingOpenCodeLike {
  createSession(input: { directory: string; title?: string; agent?: 'plan' | 'build'; model?: { id: string; providerID: string } }): Promise<{ id: string } | undefined>;
  prompt(sessionID: string, text: string): Promise<void>;
  messages(sessionID: string, limit?: number): Promise<unknown[]>;
  sessionInfo?(sessionID: string): Promise<{ cost?: number; tokens?: { input?: number; output?: number } } | undefined>;
  archiveSession?(sessionID: string): Promise<void>;
  interruptSession?(sessionID: string): Promise<boolean>;
}

export interface MeetingTargetUpdate {
  targetKind?: 'local-codex' | 'local-opencode' | 'fx';
  targetKey?: string;
  workerId?: string;
  taskId?: string;
  sessionId?: string;
  threadId?: string;
}

export interface MeetingRuntimePending {
  reason?: string;
  cancelFailed?: boolean;
  interruptSupported?: boolean;
}

export interface MeetingTurnInput {
  meetingId: string;
  participant: MeetingParticipant;
  prompt: string;
  timeoutMs: number;
  paidApproved: boolean;
  signal?: AbortSignal;
  /** Chamado pelo runtime assim que o alvo/IDs reais ficam disponíveis. */
  onTarget?: (target: MeetingTargetUpdate) => void;
  /** Chamado quando a execução remota fica em estado desconhecido/pendente de confirmação. */
  onPending?: (pending: MeetingRuntimePending) => void;
}

export interface MeetingTurnResult {
  answer: string;
  targetKind: 'local-codex' | 'local-opencode' | 'fx';
  targetKey: string;
  workerId?: string;
  taskId?: string;
  sessionId?: string;
  threadId?: string;
  cost?: number;
  tokensIn?: number;
  tokensOut?: number;
  costReported?: boolean;
}

export interface MeetingRuntimeUsage {
  cost?: number;
  tokensIn?: number;
  tokensOut?: number;
}

export interface MeetingRuntime {
  execute(input: MeetingTurnInput): Promise<MeetingTurnResult>;
  /** Retorna false quando a interrupção não foi confirmada/suportada (alvo permanece pendente/bloqueado). */
  cancel?(participant: MeetingParticipant, reason?: 'cancel' | 'timeout'): Promise<boolean | void> | boolean | void;
  close?(participant: MeetingParticipant, reason?: 'done' | 'failed' | 'cancelled' | 'closed'): Promise<void> | void;
  /** Consulta custo/tokens reais disponíveis mesmo depois de cancelamento/timeout. */
  usage?(participant: MeetingParticipant): Promise<MeetingRuntimeUsage | void> | MeetingRuntimeUsage | void;
}

export interface MeetingRuntimeDeps {
  workers?: MeetingWorkerManagerLike;
  codex?: MeetingCodexLike;
  opencode?: MeetingOpenCodeLike;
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
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return value;
  }
}

function openCodeText(row: OpenCodeMessage): string {
  return (row.content ?? []).flatMap((part) => (part.type === 'text' && part.text ? [part.text] : [])).join('\n').trim();
}

/** Só aceita resposta de assistente concluída (time.completed ou finish final não-erro); parcial é ignorada. */
function openCodeCompleted(row: OpenCodeMessage): boolean {
  if (row.error) return true;
  if (typeof row.time?.completed === 'number') return true;
  return typeof row.finish === 'string' && row.finish.trim().length > 0 && !/error|tool-calls/i.test(row.finish);
}

/** Erros do gerenciador em que o comando comprovadamente não chegou ao Worker. */
function workerPreDispatchFailure(message: string): boolean {
  return /(desconect|atualizando|revogad|n[aã]o est[aá] online|offline)/i.test(message);
}

export function createMeetingRuntime(deps: MeetingRuntimeDeps): MeetingRuntime {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const interrupted = new Set<string>();
  const cancelRequested = new Set<string>();
  const cancelInFlight = new Map<string, Promise<boolean>>();
  const cancelErrors = new Map<string, string>();

  async function requestWorkerCancel(participantId: string, workerId: string, taskId: string, sessionId?: string): Promise<boolean> {
    const existing = cancelInFlight.get(participantId);
    if (existing) return existing;
    const request = (async () => {
      if (!deps.workers) {
        cancelErrors.set(participantId, 'WorkerManager indisponível neste servidor.');
        return false;
      }
      try {
        const result = await deps.workers.enqueue(workerId, 'cancel', {
          taskId,
          ...(sessionId ? { sessionId } : {}),
        }, 15_000);
        if (result && result.ok !== false) {
          cancelErrors.delete(participantId);
          interrupted.add(participantId);
          return true;
        }
        cancelErrors.set(participantId, typeof result?.error === 'string' ? result.error : '');
        return false;
      } catch (error) {
        cancelErrors.set(participantId, error instanceof Error ? error.message : '');
        return false;
      }
    })().finally(() => { cancelInFlight.delete(participantId); });
    cancelInFlight.set(participantId, request);
    return request;
  }

  async function openCodeUsage(sessionId: string | undefined): Promise<MeetingRuntimeUsage> {
    if (!sessionId || !deps.opencode?.sessionInfo) return {};
    try {
      const info = await deps.opencode.sessionInfo(sessionId) as OpenCodeInfoLike | undefined;
      if (!info) return {};
      return {
        ...(typeof info.cost === 'number' && Number.isFinite(info.cost) ? { cost: info.cost } : {}),
        ...(typeof info.tokens?.input === 'number' && Number.isFinite(info.tokens.input) ? { tokensIn: info.tokens.input } : {}),
        ...(typeof info.tokens?.output === 'number' && Number.isFinite(info.tokens.output) ? { tokensOut: info.tokens.output } : {}),
      };
    } catch {
      return {};
    }
  }

  async function runWorker(input: MeetingTurnInput): Promise<MeetingTurnResult> {
    const workers = deps.workers;
    if (!workers) throw new Error('WorkerManager indisponível neste servidor.');
    const { participant, prompt } = input;
    const workerId = participant.pc;
    const engine = participant.engine === 'codex' ? 'codex' : 'opencode';
    const mode = 'plan' as const;
    const reusedTask = Boolean(participant.taskId);
    let taskId = participant.taskId;
    let sessionId = participant.sessionId;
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
    const notifyPending = (pending: MeetingRuntimePending): void => { input.onPending?.(pending); };
    const registerCancelFailure = (reason?: string): void => {
      if (cancelFailureRegistered) return;
      cancelFailureRegistered = true;
      const detail = cancelErrors.get(participant.id);
      const base = reason ?? 'Worker offline ou não confirmou o cancelamento; alvo mantido bloqueado até confirmação terminal.';
      notifyPending({
        reason: detail && !base.includes(detail) ? `${base} (${detail})` : base,
        cancelFailed: true,
        interruptSupported: false,
      });
    };
    const requestCancel = async (): Promise<boolean> => {
      if (!taskId) return false;
      lastCancelAt = Date.now();
      const ok = await requestWorkerCancel(participant.id, workerId, taskId, sessionId);
      if (ok) {
        cancelFailureRegistered = false;
        notifyPending({
          reason: 'Cancelamento remoto aceito; aguardando confirmação do estado terminal.',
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
      remoteOutcomeUnconfirmed || cancelRequested.has(participant.id) || interrupted.has(participant.id);
    const shouldRetryCancel = (): boolean =>
      cancellationActive() && (pollCount % 10 === 0 || Date.now() - lastCancelAt >= 2_000);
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
      input.onTarget?.({ targetKind: 'fx', targetKey: `fx:${workerId}:${taskId}`, workerId, taskId, ...(sessionId ? { sessionId } : {}) });
      const existing = workers.task(taskId);
      if (!existing || (existing.workerId && existing.workerId !== workerId)) {
        throw new Error('Tarefa efêmera da reunião não encontrada neste Worker.');
      }
      sessionId = existing.sessionId ?? sessionId;
      priorAnswerCount = existing.events.filter((event) => event.kind === 'answer').length;
      priorEventCount = existing.events.length;
      baselineState = existing.state;
      if (input.signal?.aborted || cancelRequested.has(participant.id)) throw new Error('Execução interrompida.');
      const result = await enqueueCommand('prompt', {
        taskId,
        sessionId: sessionId ?? '',
        prompt,
        userText: prompt,
        project: existing.project || participant.project,
        existingProject: true,
        engine,
        mode,
        modelID: participant.modelID,
        ...(participant.providerID ? { providerID: participant.providerID } : {}),
        effort: participant.effort,
        paidApproved: input.paidApproved === true,
      });
      if (!result || result.ok === false) {
        const reason = typeof result?.error === 'string' ? result.error : 'A continuação da fala da reunião não iniciou no Worker.';
        if (result?.ok === false && workerPreDispatchFailure(reason)) throw new Error(reason);
        await markRemoteAmbiguous('Resposta inconclusiva do Worker no prompt; execução remota pode ter iniciado. Solicitando cancelamento e confirmação terminal.');
      } else {
        if (typeof result.sessionId === 'string' && result.sessionId) {
          sessionId = result.sessionId;
          input.onTarget?.({ targetKind: 'fx', targetKey: `fx:${workerId}:${taskId}`, workerId, taskId, sessionId });
        }
        workers.event?.(workerId, { taskId, kind: 'user', text: prompt.slice(0, 20_000) });
        workers.updateTask(taskId, { mode, error: undefined, providerError: undefined });
        if (input.signal?.aborted || cancelRequested.has(participant.id) || interrupted.has(participant.id)) {
          remoteOutcomeUnconfirmed = true;
          notifyPending({ reason: 'Cancelamento solicitado durante o início remoto; aguardando confirmação terminal.' });
          await requestCancel();
        }
      }
    } else {
      if (input.signal?.aborted || cancelRequested.has(participant.id)) throw new Error('Execução interrompida.');
      // Tarefa efêmera da reunião: nunca reaproveita a tarefa viva do diretor; criada uma única vez.
      const task = workers.addTask(workerId, {
        project: participant.project,
        prompt,
        title: `Reunião: ${participant.name}`,
        state: 'starting',
        engine,
        mode,
        agentName: `Reunião: ${participant.name}`,
      });
      taskId = task.id;
      // Registra taskId ANTES de enfileirar start: cancelamento tardio já conhece o alvo.
      input.onTarget?.({ targetKind: 'fx', targetKey: `fx:${workerId}:${taskId}`, workerId, taskId });
      const result = await enqueueCommand('start', {
        project: participant.project,
        prompt,
        title: `Reunião: ${participant.name}`,
        taskId,
        agentName: `Reunião: ${participant.name}`,
        engine,
        mode,
        modelID: participant.modelID,
        ...(participant.providerID ? { providerID: participant.providerID } : {}),
        effort: participant.effort,
        paidApproved: input.paidApproved === true,
      });
      if (!result || result.ok === false) {
        const reason = typeof result?.error === 'string' ? result.error : 'A tarefa da reunião não iniciou no Worker.';
        if (result?.ok === false && workerPreDispatchFailure(reason)) {
          workers.updateTask(taskId, { state: 'failed', error: reason });
          throw new Error(reason);
        }
        await markRemoteAmbiguous('Resposta inconclusiva do Worker no start; execução remota pode ter iniciado. Solicitando cancelamento e confirmação terminal.');
      } else {
        sessionId = typeof result.sessionId === 'string' ? result.sessionId : undefined;
        if (sessionId) input.onTarget?.({ targetKind: 'fx', targetKey: `fx:${workerId}:${taskId}`, workerId, taskId, sessionId });
        workers.updateTask(taskId, {
          state: 'working', engine, mode,
          ...(sessionId ? { sessionId } : {}),
          ...(typeof result.model === 'string' ? { model: result.model } : { model: participant.modelID }),
          ...(typeof result.provider === 'string' ? { provider: result.provider } : participant.providerID ? { provider: participant.providerID } : {}),
          ...(typeof result.free === 'boolean' ? { free: result.free } : {}),
        });
        if (input.signal?.aborted || cancelRequested.has(participant.id) || interrupted.has(participant.id)) {
          remoteOutcomeUnconfirmed = true;
          notifyPending({ reason: 'Cancelamento solicitado durante o início remoto; aguardando confirmação terminal.' });
          await requestCancel();
        }
      }
    }

    if (!remoteOutcomeUnconfirmed) {
      input.onPending?.({ reason: interrupted.has(participant.id) || cancelRequested.has(participant.id) ? 'cancel-requested' : 'worker-working' });
    }
    // O Worker é dono do processo real: nunca conclui por timeout local; só termina quando a task muda
    // para estado terminal/idle (ou quando o cancelamento é aceito e o Worker confirma a interrupção).
    while (true) {
      await waitTick();
      pollCount += 1;
      if (!taskId) throw new Error('Tarefa da reunião desapareceu do Worker.');
      const task = workers.task(taskId);
      if (!task) {
        if (cancellationActive()) {
          registerCancelFailure('Tarefa remota não encontrada para confirmar o estado terminal; alvo mantido bloqueado.');
          if (shouldRetryCancel()) await requestCancel();
          continue;
        }
        throw new Error('Tarefa da reunião desapareceu do Worker.');
      }
      const activeState = task.state === 'starting' || task.state === 'working' || task.state === 'waiting';
      if (activeState) sawActiveTurn = true;
      const answerEvents = task.events.filter((event) => event.kind === 'answer');
      const freshAnswers = answerEvents.length >= priorAnswerCount
        ? answerEvents.slice(priorAnswerCount)
        : answerEvents.filter((event) => (event.at ?? 0) >= startedAt);
      const last = freshAnswers.at(-1);
      const answer = last?.text ? decodeAnswer(last.text) : '';
      const freshEvents = task.events.length >= priorEventCount
        ? task.events.slice(priorEventCount)
        : task.events.filter((event) => (event.at ?? 0) >= startedAt);
      // Evento "user" é inserido pelo próprio runtime ao enviar o prompt; não é prova do Worker.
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
        // Estado terminal antigo (ex.: idle do turno anterior) não confirma o novo turno.
        if (shouldRetryCancel()) await requestCancel();
        continue;
      }
      if (task.state === 'failed') {
        if (remoteOutcomeUnconfirmed) throw new Error(task.error || 'Execução remota encerrada sem confirmação de conclusão; resultado tardio ignorado.');
        throw new Error(task.error || 'A tarefa da reunião falhou no Worker.');
      }
      if (task.state === 'interrupted') throw new Error(task.error || 'Execução interrompida.');
      if (task.state === 'idle') {
        if (cancellationActive()) {
          throw new Error(answer
            ? 'Execução remota encerrada sem confirmação de conclusão; resultado tardio ignorado.'
            : 'Execução interrompida.');
        }
        if (answer) {
          const finalSessionId = task.sessionId ?? sessionId;
          const cost = typeof task.cost === 'number' && Number.isFinite(task.cost) ? task.cost : undefined;
          const tokensIn = typeof task.tokensIn === 'number' && Number.isFinite(task.tokensIn) ? Math.trunc(task.tokensIn) : undefined;
          const tokensOut = typeof task.tokensOut === 'number' && Number.isFinite(task.tokensOut) ? Math.trunc(task.tokensOut) : undefined;
          return {
            answer,
            targetKind: 'fx',
            targetKey: `fx:${workerId}:${taskId}`,
            workerId,
            taskId,
            ...(finalSessionId ? { sessionId: finalSessionId } : {}),
            ...(cost !== undefined ? { cost } : {}),
            ...(tokensIn !== undefined ? { tokensIn } : {}),
            ...(tokensOut !== undefined ? { tokensOut } : {}),
            costReported: cost !== undefined || tokensIn !== undefined || tokensOut !== undefined,
          };
        }
        throw new Error('O participante no Worker não retornou texto.');
      }
      if (shouldRetryCancel()) await requestCancel();
    }
  }

  async function runLocalCodex(input: MeetingTurnInput): Promise<MeetingTurnResult> {
    const codex = deps.codex;
    if (!codex) throw new Error('Codex local indisponível neste servidor.');
    const { participant, prompt, timeoutMs, signal } = input;
    if (signal?.aborted) throw new Error('Execução interrompida.');
    // O processo filho é morto por abort/timeout reais dentro de codexPrompt; não há timeout local que
    // libere o alvo antes de o processo terminar.
    const result = await codex.prompt({
      ...(participant.threadId ? { threadId: participant.threadId } : {}),
      directory: participant.project,
      prompt,
      model: participant.modelID,
      effort: participant.effort,
      mode: 'plan',
      timeoutMs,
      ...(signal ? { signal } : {}),
      onThreadId: (threadId) => input.onTarget?.({ targetKind: 'local-codex', targetKey: `local-codex:${threadId}`, threadId }),
    });
    const threadId = result.threadId ?? participant.threadId;
    if (threadId) input.onTarget?.({ targetKind: 'local-codex', targetKey: `local-codex:${threadId}`, threadId });
    return {
      answer: result.answer,
      targetKind: 'local-codex',
      targetKey: `local-codex:${threadId ?? `${participant.pc}:${participant.id}`}`,
      ...(threadId ? { threadId } : {}),
      costReported: false,
    };
  }

  async function runLocalOpenCode(input: MeetingTurnInput): Promise<MeetingTurnResult> {
    const opencode = deps.opencode;
    if (!opencode) throw new Error('OpenCode local indisponível neste servidor.');
    const { participant, prompt, signal } = input;
    let sessionId = participant.sessionId;
    if (sessionId) {
      input.onTarget?.({ targetKind: 'local-opencode', targetKey: `local-opencode:${sessionId}`, sessionId });
    } else {
      if (signal?.aborted) throw new Error('Execução interrompida.');
      const created = await opencode.createSession({
        directory: participant.project,
        title: `Reunião: ${participant.name}`,
        agent: 'plan',
        model: { id: participant.modelID, providerID: participant.providerID ?? '' },
      });
      if (!created?.id) throw new Error('OpenCode não retornou a sessão efêmera da reunião.');
      sessionId = created.id;
      input.onTarget?.({ targetKind: 'local-opencode', targetKey: `local-opencode:${sessionId}`, sessionId });
    }
    if (signal?.aborted || interrupted.has(participant.id)) throw new Error('Execução interrompida.');
    const activeSessionId = sessionId;
    const startedAt = now();
    await opencode.prompt(activeSessionId, prompt);
    // Espera uma mensagem de assistente CONCLUÍDA; respostas parciais são ignoradas e não finalizam o turno.
    while (true) {
      await sleep(700);
      if (interrupted.has(participant.id) || signal?.aborted) throw new Error('Execução interrompida.');
      let rows: OpenCodeMessage[];
      try {
        rows = (await opencode.messages(activeSessionId, 30)) as OpenCodeMessage[];
      } catch {
        continue;
      }
      const fresh = rows.filter((row) => row.type === 'assistant' && (row.time?.completed ?? row.time?.created ?? 0) >= startedAt);
      const withError = fresh.find((row) => row.error);
      if (withError) {
        const error = withError.error;
        throw new Error(typeof error === 'string' ? error : (error?.message || 'O OpenCode retornou erro na reunião.'));
      }
      const completed = fresh.filter((row) => openCodeCompleted(row) && openCodeText(row));
      const answer = completed.at(-1) ? openCodeText(completed[completed.length - 1]) : '';
      if (answer) {
        const usage = await openCodeUsage(activeSessionId);
        const cost = usage.cost;
        const tokensIn = usage.tokensIn !== undefined ? Math.trunc(usage.tokensIn) : undefined;
        const tokensOut = usage.tokensOut !== undefined ? Math.trunc(usage.tokensOut) : undefined;
        return {
          answer,
          targetKind: 'local-opencode',
          targetKey: `local-opencode:${activeSessionId}`,
          sessionId: activeSessionId,
          ...(cost !== undefined ? { cost } : {}),
          ...(tokensIn !== undefined ? { tokensIn } : {}),
          ...(tokensOut !== undefined ? { tokensOut } : {}),
          costReported: cost !== undefined || tokensIn !== undefined || tokensOut !== undefined,
        };
      }
    }
  }

  return {
    execute(input: MeetingTurnInput): Promise<MeetingTurnResult> {
      if (input.participant.pc !== 'local') return runWorker(input);
      return input.participant.engine === 'codex' ? runLocalCodex(input) : runLocalOpenCode(input);
    },
    async cancel(participant: MeetingParticipant, reason?: 'cancel' | 'timeout'): Promise<boolean> {
      if (interrupted.has(participant.id)) return true;
      cancelRequested.add(participant.id);
      void reason;
      if (participant.pc !== 'local') {
        if (!deps.workers || !participant.workerId || !participant.taskId) return false;
        const ok = await requestWorkerCancel(participant.id, participant.workerId, participant.taskId, participant.sessionId)
          .catch((error) => { cancelErrors.set(participant.id, error instanceof Error ? error.message : ''); return false; });
        if (ok) return true;
        const detail = cancelErrors.get(participant.id);
        if (detail) throw new Error(detail);
        return false;
      }
      try {
        if (participant.targetKind === 'local-opencode' || participant.engine === 'opencode') {
          if (!deps.opencode?.interruptSession || !participant.sessionId) return false;
          const ok = await deps.opencode.interruptSession(participant.sessionId);
          if (!ok) return false;
          interrupted.add(participant.id);
          return true;
        }
        if (participant.targetKind === 'local-codex' || participant.engine === 'codex') {
          if (!deps.codex) return false;
          interrupted.add(participant.id);
          return true;
        }
        return false;
      } catch {
        return false;
      }
    },
    async close(participant: MeetingParticipant): Promise<void> {
      try {
        if (participant.targetKind === 'fx' && participant.taskId) {
          deps.workers?.archiveTask?.(participant.taskId);
        } else if (participant.targetKind === 'local-opencode' && participant.sessionId) {
          await deps.opencode?.archiveSession?.(participant.sessionId);
        }
      } catch {
        // fechamento é melhor esforço; o registro da reunião permanece
      }
    },
    async usage(participant: MeetingParticipant): Promise<MeetingRuntimeUsage> {
      if (participant.pc !== 'local' && participant.workerId && participant.taskId) {
        const task = deps.workers?.task(participant.taskId);
        if (!task) return {};
        return {
          ...(typeof task.cost === 'number' && Number.isFinite(task.cost) ? { cost: task.cost } : {}),
          ...(typeof task.tokensIn === 'number' && Number.isFinite(task.tokensIn) ? { tokensIn: Math.trunc(task.tokensIn) } : {}),
          ...(typeof task.tokensOut === 'number' && Number.isFinite(task.tokensOut) ? { tokensOut: Math.trunc(task.tokensOut) } : {}),
        };
      }
      if (participant.targetKind === 'local-opencode' || participant.engine === 'opencode') return openCodeUsage(participant.sessionId);
      return {};
    },
  };
}
