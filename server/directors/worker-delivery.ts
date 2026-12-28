// Entrega de uma delegação na conversa real do agente fixo e acompanhamento do turno no Worker.
import { answersSince, interpretDelegationResult } from '../../shared/director-handoff';
import type { WorkerManager } from '../workers/manager';
import type { HandoffDispatchInput, HandoffTarget } from './handoff-runner';
import { workerFailurePatch } from './roster';

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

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
  update: (patch: Record<string, unknown>) => void;
  progress?: (detail?: string) => void;
}): Promise<void> {
  const deadline = Date.now() + 30 * 60_000;
  let idleWithoutAnswer = 0;
  let lastActivityAt = input.startedAt;
  let lastNoticeAt = 0;
  while (Date.now() < deadline) {
    await sleep(700);
    const task = workers.task(input.taskId);
    if (!task) {
      input.update({ status: 'failed', error: 'Tarefa do agente desapareceu do Worker.', finishedAt: Date.now() });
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
    const answers = task.events.filter(event => event.kind === 'answer');
    // O histórico é limitado e pode descartar respostas antigas durante o turno.
    // A contagem deixa de identificar o turno quando essa janela gira.
    const fresh = answersSince(answers, input.startedAt);
    const last = fresh.at(-1);
    const result = last?.text ? decodeWorkerAnswer(last.text) : '';
    if (result) {
      const interpreted = interpretDelegationResult(result, true);
      if (!interpreted.ok) {
        input.update({ status: 'failed', result: interpreted.text, error: interpreted.error, finishedAt: Date.now() });
        return;
      }
      input.update({ status: 'done', result: interpreted.text, summary: interpreted.text.slice(0, 1_200),
        error: '', finishedAt: Date.now(), ...(task.sessionId ? { sessionId: task.sessionId } : {}) });
      return;
    }
    idleWithoutAnswer += 1;
    if (idleWithoutAnswer >= 15) {
      input.update({ status: 'failed', error: 'O agente no Worker não retornou texto.', finishedAt: Date.now() });
      return;
    }
  }
  input.update({ status: 'failed', error: 'Tempo esgotado aguardando o agente de destino.', finishedAt: Date.now() });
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
  void watchWorkerDelegation(workers, { workerId, taskId: directTask.id, startedAt, priorAnswerCount, update, progress });
}
