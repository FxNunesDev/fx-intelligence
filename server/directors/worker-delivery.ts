// Entrega de uma delegação na conversa real do agente fixo e acompanhamento do turno no Worker.
import type { WorkerManager, WorkerTask, WorkerTaskEvent } from '../workers/manager';
import type { HandoffDispatchInput, HandoffTarget } from './handoff-runner';
import { answerForMarker, isRestartInterrupted, outcomeFromAnswer, STALL_RESTART } from './reconcile';
import { workerFailurePatch } from './roster';

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** Tarefa real e visível do agente escolhido no Worker (reutilizada em vez de criar tarefa oculta). */
export function reusableAgentTaskForTarget(
  workers: Pick<WorkerManager, 'task'>, target: { workerId?: string; taskId?: string },
): WorkerTask | undefined {
  if (!target.workerId || !target.taskId) return undefined;
  const task = workers.task(target.taskId);
  return task && task.workerId === target.workerId && !task.archived ? task : undefined;
}

export function decodeWorkerAnswer(raw: string): string {
  const value = raw.trim();
  try {
    const decoded = Buffer.from(value, 'base64').toString('utf8');
    if (/^[\x09\x0A\x0D\x20-\x7E\u00A0-\uFFFF]+$/.test(decoded)) return decoded.trim();
  } catch { /* texto puro */ }
  return value;
}

export async function watchWorkerDelegation(workers: WorkerManager, input: {
  workerId: string; taskId: string; startedAt: number; priorAnswerCount: number;
  delegationId?: string;
  update: (patch: Record<string, unknown>) => void;
  progress?: (detail?: string) => void;
}): Promise<void> {
  const deadline = Date.now() + 12 * 60 * 60_000;
  let idleWithoutAnswer = 0;
  let lastActivityAt = input.startedAt;
  let lastNoticeAt = 0;
  const historyOf = (): WorkerTaskEvent[] => {
    try {
      const history = workers.taskHistory(input.taskId);
      return history?.length ? history : (workers.task(input.taskId)?.events ?? []);
    } catch { return workers.task(input.taskId)?.events ?? []; }
  };
  while (Date.now() < deadline) {
    await sleep(700);
    const task = workers.task(input.taskId);
    if (!task) {
      // Não é falha terminal: o reconciliador do servidor continua procurando a tarefa pelo marcador [FX:<id>].
      input.update({ stalledAt: Date.now(), stallReason: 'Tarefa do agente não encontrada no painel; aguardando reconciliação.' });
      return;
    }
    if (task.state === 'interrupted' && isRestartInterrupted(task)) {
      input.update({ stalledAt: Date.now(), stallReason: STALL_RESTART });
      return;
    }
    if (task.state === 'failed' || task.state === 'interrupted') {
      input.update(workerFailurePatch(task, input.startedAt));
      return;
    }
    const freshActivity = task.events.filter(event => event.kind === 'activity' && event.at >= input.startedAt
      && !/^Sess[aã]o .* iniciada/i.test(event.text.trim()));
    const lastActivity = freshActivity.at(-1);
    const activityAt = lastActivity?.at ?? 0;
    if (lastActivity && activityAt > lastActivityAt && Date.now() - lastNoticeAt >= 4_000) {
      input.progress?.(lastActivity.text);
      lastActivityAt = activityAt;
      lastNoticeAt = Date.now();
    }
    if (task.state !== 'idle') { idleWithoutAnswer = 0; continue; }
    const history = historyOf();
    // Resposta só vale depois da mensagem desta delegação (marcador) e antes de outro [FX:...].
    const last = input.delegationId
      ? answerForMarker(history, input.delegationId, input.startedAt)
      : history.filter(event => event.kind === 'answer' && (event.at ?? 0) >= input.startedAt).sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).at(-1);
    const result = last?.text ? decodeWorkerAnswer(last.text) : '';
    if (result) {
      const outcome = outcomeFromAnswer(result);
      if (outcome.kind === 'failed') {
        input.update({ status: 'failed', result: outcome.result, error: outcome.error, failureKind: 'executor',
          resultStatus: 'error', resultAt: last?.at ?? Date.now(), finishedAt: Date.now() });
        return;
      }
      if (outcome.kind === 'stalled') {
        input.update({ stalledAt: Date.now(), stallReason: outcome.error });
        return;
      }
      input.update({ status: 'done', result: outcome.result, summary: outcome.summary,
        error: '', failureKind: '', stalledAt: undefined, stallReason: '', resultStatus: 'ok', resultAt: last?.at ?? Date.now(),
        finishedAt: Date.now(), ...(task.sessionId ? { sessionId: task.sessionId } : {}) });
      return;
    }
    idleWithoutAnswer += 1;
    if (idleWithoutAnswer >= 15) {
      // Tarefa ociosa sem texto não é falha: mantém em andamento/estagnada para o reconciliador resolver.
      input.update({ stalledAt: Date.now(), stallReason: 'Aguardando retorno do agente; tarefa ociosa sem texto.' });
      return;
    }
  }
  input.update({ stalledAt: Date.now(), stallReason: 'Aguardando retorno do agente; reconciliação continua no servidor.' });
}

export async function sendToFixedAgent(workers: WorkerManager, input: {
  directorName: string; agentName: string; taskId: string; delegationId: string; trace?: string;
  target: HandoffTarget; instruction: string; prompt: string; mode: 'plan' | 'build';
  files?: HandoffDispatchInput['files']; update: HandoffDispatchInput['update']; progress?: (detail?: string) => void;
}): Promise<void> {
  const { target, prompt, mode, update, progress } = input;
  const workerId = target.workerId!;
  const directTask = workers.task(input.taskId);
  if (!directTask || directTask.workerId !== workerId || directTask.archived) {
    throw new Error('Tarefa atual do agente fixo ' + input.agentName + ' não encontrada neste Worker.');
  }
  if (['starting', 'working', 'waiting'].includes(directTask.state)) {
    throw new Error('O agente fixo ' + input.agentName + ' está ocupado neste momento; aguarde o turno atual terminar.');
  }
  if (directTask.project !== target.project) {
    throw new Error('A tarefa do agente fixo ' + input.agentName + ' não corresponde ao projeto da delegação.');
  }
  const directEngine = directTask.engine === 'codex' ? 'codex' : directTask.engine === 'claude' ? 'claude' : 'opencode';
  const priorAnswerCount = directTask.events.filter(event => event.kind === 'answer').length;
  const userText = '[DELEGAÇÃO DA DIRETORIA · ' + input.directorName + '] ' + input.instruction;
  workers.updateTask(directTask.id, { auditTrace: input.trace || input.delegationId,
    auditDirect: false, directDirectorId: undefined, directResult: undefined, directNotified: undefined });
  workers.event(workerId, { taskId: directTask.id, kind: 'user', text: userText.slice(0, 20_000) });
  const startedAt = Date.now();
  // Uma falha anterior não pode ser lida como resultado deste pedido enquanto o Worker ainda o aceita.
  const previous = { state: directTask.state, error: directTask.error, providerError: directTask.providerError, failureKind: directTask.failureKind };
  workers.updateTask(directTask.id, { state: 'starting', error: undefined, providerError: undefined, failureKind: undefined });
  const restore = () => {
    // Se o Worker já relatou algo deste pedido, o estado dele vale.
    if (workers.task(directTask.id)?.state === 'starting') workers.updateTask(directTask.id, previous);
  };
  const result = await workers.enqueue(workerId, 'prompt', {
    taskId: directTask.id, sessionId: directTask.sessionId ?? '', prompt, userText,
    project: directTask.project, engine: directEngine, mode, existingProject: true,
    ...((directTask.model ?? target.modelID) ? { modelID: directTask.model ?? target.modelID } : {}),
    ...((directTask.provider ?? target.providerID) ? { providerID: directTask.provider ?? target.providerID } : {}),
    ...((directTask.effort ?? target.effort) ? { effort: directTask.effort ?? target.effort } : {}),
    ...(input.files?.length ? { files: input.files } : {}),
  }, 60_000).catch((error: unknown) => { restore(); throw error; });
  if (!result || result.ok === false) {
    restore();
    throw new Error(typeof result?.error === 'string' ? result.error : 'Worker recusou o prompt.');
  }
  const nextSession = typeof result.sessionId === 'string' && result.sessionId ? result.sessionId : directTask.sessionId;
  workers.updateTask(directTask.id, {
    state: 'working', engine: directEngine, mode, ...(nextSession ? { sessionId: nextSession } : {}),
    ...(typeof result.model === 'string' && result.model ? { model: result.model } : {}),
    ...(typeof result.provider === 'string' && result.provider ? { provider: result.provider } : {}),
  });
  update({ status: 'working', taskId: directTask.id, workerId, ...(nextSession ? { sessionId: nextSession } : {}), isolated: false });
  void watchWorkerDelegation(workers, { workerId, taskId: directTask.id, startedAt, priorAnswerCount, delegationId: input.delegationId, update, progress });
}
