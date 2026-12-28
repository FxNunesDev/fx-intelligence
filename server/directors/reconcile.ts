// Reconciliação servidor-only das delegações da Diretoria (dlg_h_*).
// Fonte de verdade: estado persistido da tarefa/sessão no Worker + eventos com o marcador [FX:<id>].
// O cliente nunca marca falha; timeout ou tarefa ociosa viram "stalled" (não terminal), nunca failed.
import { interpretDelegationResult } from '../../shared/director-handoff';
import type { DirectorDelegation, DirectorStore } from './store';

export type ReconcilableState = 'starting' | 'working' | 'waiting' | 'idle' | 'interrupted' | 'failed';
export interface ReconcileEvent { at?: number; kind?: string; text?: string }
export interface ReconcileTask {
  id: string; workerId: string; state: ReconcilableState; error?: string; updatedAt?: number; sessionId?: string;
  prompt?: string;
  delegationOnly?: boolean; providerError?: { message?: string; at?: number }; events: ReconcileEvent[];
}
export interface ReconcileWorkers {
  task(id: string): ReconcileTask | undefined;
  allTasksFor?(workerId: string): ReconcileTask[];
  taskHistory?(id: string): ReconcileEvent[];
}

const ACTIVE = new Set(['dispatching', 'sent', 'working']);
const FALSE_FAILURE = /FX_STATUS ausente|sem confirmar o resultado|Entrega não confirmada|não iniciou a continuação no Worker|não retornou texto|Sem texto de resposta|Tarefa do Worker ainda não vinculada/i;
export const RESTART_INTERRUPT = /^FX reiniciado/i;
export const STALL_RESTART = 'Painel reiniciado; aguardando o Worker retomar o turno.';
export const STALL_IDLE = 'Tarefa ociosa sem retorno; aguardando reconciliação.';
export const STALL_MISSING = 'Tarefa do Worker ainda não vinculada ou não encontrada.';

function decodeAnswer(raw: string): string {
  const value = raw.trim();
  if (!value) return '';
  try {
    const decoded = Buffer.from(value, 'base64').toString('utf8').trim();
    if (decoded && /^[\x09\x0A\x0D\x20-\x7E\u00A0-\uFFFF]+$/.test(decoded)) return decoded;
  } catch { /* texto puro */ }
  return value;
}

/** Evento de interrupção causado por reinício do painel: não é falha definitiva. */
export function isRestartInterrupted(task: { state?: string; error?: string }): boolean {
  return task.state === 'interrupted' && RESTART_INTERRUPT.test(task.error ?? '');
}

/** Falha antiga que pode ser corrigida porque foi produzida por timeout/parser/cliente, nunca erro real do agente. */
export function isRepairableFalseFailure(error?: string, failureKind?: string): boolean {
  return FALSE_FAILURE.test(error ?? '') || RESTART_INTERRUPT.test(error ?? '') || failureKind === 'timeout'
    || /Ferramenta:|Tempo esgotado|não respondeu|não retornou/i.test(error ?? '');
}

export function isExplicitAnswerError(raw: string, error?: string): boolean {
  return /FX_STATUS\s*=\s*(?:ERRO|ERROR|FALHA|FAILED|FAIL)\b/i.test(raw)
    || !!error && /^(?:A execução foi bloqueada|O agente não concluiu|O agente respondeu FX_STATUS=ERRO)/.test(error);
}

export type DelegationOutcome =
  | { kind: 'done'; result: string; summary: string }
  | { kind: 'failed'; result: string; error: string }
  | { kind: 'stalled'; error: string };

/** Contrato único para transformar o texto retornado pelo agente em resultado/erro/estagnação. */
export function outcomeFromAnswer(raw: string): DelegationOutcome {
  const value = raw.trim();
  const interpreted = interpretDelegationResult(value, true);
  if (interpreted.ok) {
    return {
      kind: 'done',
      result: interpreted.text,
      summary: interpreted.text.replace(/\s+/g, ' ').trim().slice(0, 1_200),
    };
  }
  const error = interpreted.error || 'Retorno sem status reconhecido.';
  if (isExplicitAnswerError(value, interpreted.error)) {
    return { kind: 'failed', result: interpreted.text || value, error };
  }
  return { kind: 'stalled', error };
}

/**
 * Último answer que pertence a esta delegação: começa no evento [FX:<id>] e termina antes de
 * outro prompt da Diretoria para outra delegação na mesma tarefa/sessão.
 */
export function answerForMarker(
  events: readonly ReconcileEvent[], delegationId: string, startedAt?: number,
): ReconcileEvent | undefined {
  const marker = `[FX:${delegationId}]`;
  const markerIndex = events.findLastIndex((event) => event.kind === 'user' && (event.text ?? '').includes(marker));
  const markerUser = markerIndex >= 0 ? events[markerIndex] : undefined;
  const floor = markerUser?.at ?? startedAt ?? 0;
  const otherMarkers = events.slice(markerIndex + 1).filter((event) =>
    event.kind === 'user' && /\[FX:[^\]]+\]/.test(event.text ?? '') && !(event.text ?? '').includes(marker));
  const ceiling = otherMarkers[0]?.at ?? Number.POSITIVE_INFINITY;
  return events
    .filter((event) => event.kind === 'answer' && (event.at ?? 0) >= floor && (event.at ?? 0) < ceiling)
    .sort((a, b) => (a.at ?? 0) - (b.at ?? 0))
    .at(-1);
}

function eventsOf(workers: ReconcileWorkers, task: ReconcileTask): ReconcileEvent[] {
  try {
    const history = workers.taskHistory?.(task.id);
    if (history?.length) {
      const seen = new Set<string>();
      return [...history, ...(task.events ?? [])].filter((event) => {
        const key = `${event.at ?? 0}|${event.kind ?? ''}|${(event.text ?? '').slice(0, 80)}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
  } catch { /* usa os eventos atuais */ }
  return task.events ?? [];
}

/** Encontra a tarefa de uma delegação pelo taskId ou, se mudou, pelo marcador [FX:<id>] no histórico do Worker. */
function findTask(d: DirectorDelegation, workers: ReconcileWorkers): ReconcileTask | undefined {
  if (!d.workerId) return undefined;
  const direct = d.taskId ? workers.task(d.taskId) : undefined;
  if (direct && direct.workerId === d.workerId) return direct;
  const marker = `[FX:${d.id}]`;
  const all = workers.allTasksFor?.(d.workerId) ?? [];
  return all
    .filter((task) => task.workerId === d.workerId && (
      (task.prompt ?? '').includes(marker)
      || eventsOf(workers, task).some((event) => event.kind === 'user' && (event.text ?? '').includes(marker))))
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
}

function answerFor(d: DirectorDelegation, task: ReconcileTask, workers: ReconcileWorkers): ReconcileEvent | undefined {
  return answerForMarker(eventsOf(workers, task), d.id, d.startedAt ?? d.createdAt);
}

export function reconcileDelegations(deps: {
  directors: DirectorStore; workers?: ReconcileWorkers; now?: number;
}): number {
  const { directors, workers } = deps;
  const now = deps.now ?? Date.now();
  let changed = 0;
  if (!workers) return 0;
  const patch = (directorId: string, delegationId: string, value: Record<string, unknown>, repair = false): void => {
    const updated = directors.updateDelegation(directorId, delegationId, value, repair ? { allowRepair: true } : undefined);
    if (updated) changed++;
  };
  const donePatch = (base: Record<string, unknown>, outcome: { result: string; summary: string }, at: number): Record<string, unknown> => ({
    ...base, status: 'done', result: outcome.result, summary: outcome.summary,
    report: '', error: '', failureKind: '', stalledAt: undefined, stallReason: '',
    resultStatus: 'ok', resultAt: at, finishedAt: at,
  });
  for (const director of directors.list()) {
    for (const d of director.delegations) {
      // Só o servidor é dono das delegações criadas pelo handoff-runner.
      if (!d.id.startsWith('dlg_h_')) continue;
      if (d.targetKind === 'fx') {
        const task = findTask(d, workers);
        if (d.status === 'failed') {
          // Corrige falso negativo antigo (status alternativo, timeout local, reinício ou cliente antigo durante a execução).
          if (!isRepairableFalseFailure(d.error, d.failureKind)) continue;
          if (task && (task.state === 'starting' || task.state === 'working' || task.state === 'waiting'
            || isRestartInterrupted(task))) {
            patch(director.id, d.id, {
              status: 'working', error: '', failureKind: '', report: '', finishedAt: undefined,
              ...(isRestartInterrupted(task) ? { stalledAt: now, stallReason: STALL_RESTART } : { stalledAt: undefined, stallReason: '' }),
            }, true);
            continue;
          }
          if (RESTART_INTERRUPT.test(d.error ?? '') && (!task || task.state === 'idle')) {
            patch(director.id, d.id, {
              status: 'working', error: '', failureKind: '', report: '', finishedAt: undefined,
              stalledAt: now, stallReason: STALL_RESTART,
            }, true);
            continue;
          }
          if (!d.result && task?.state === 'idle') {
            const answer = answerFor(d, task, workers);
            const raw = answer?.text ? decodeAnswer(answer.text) : '';
            if (raw) {
              const outcome = outcomeFromAnswer(raw);
              if (outcome.kind === 'done') {
                patch(director.id, d.id, donePatch({}, outcome, answer?.at ?? now), true);
                continue;
              }
            }
          }
          if (d.result) {
            const outcome = outcomeFromAnswer(d.result);
            if (outcome.kind === 'done') {
              patch(director.id, d.id, donePatch({}, outcome, d.finishedAt ?? now), true);
            }
          }
          continue;
        }
        if (!ACTIVE.has(d.status)) continue;
        if (!task) {
          if (!d.stalledAt || d.stallReason !== STALL_MISSING) patch(director.id, d.id, { stalledAt: now, stallReason: STALL_MISSING });
          continue;
        }
        const binding: Record<string, unknown> = {};
        if (d.taskId !== task.id) binding.taskId = task.id;
        if (task.sessionId && d.sessionId !== task.sessionId) binding.sessionId = task.sessionId;
        if (task.state === 'failed') {
          const reason = task.providerError?.message || task.error || 'A tarefa falhou no Worker.';
          patch(director.id, d.id, {
            ...binding, status: 'failed', error: reason, stalledAt: undefined, stallReason: '', finishedAt: task.updatedAt ?? now,
          });
          continue;
        }
        if (task.state === 'interrupted') {
          if (isRestartInterrupted(task)) {
            patch(director.id, d.id, {
              ...binding, ...(d.status !== 'working' ? { status: 'working' } : {}),
              stalledAt: now, stallReason: STALL_RESTART,
            });
          } else {
            patch(director.id, d.id, {
              ...binding, status: 'failed', error: task.error || 'Tarefa interrompida no Worker.',
              stalledAt: undefined, stallReason: '', finishedAt: task.updatedAt ?? now,
            });
          }
          continue;
        }
        if (task.state === 'starting' || task.state === 'working' || task.state === 'waiting') {
          const progress: Record<string, unknown> = { ...binding };
          if (d.status !== 'working') progress.status = 'working';
          if (d.stalledAt || d.stallReason) { progress.stalledAt = undefined; progress.stallReason = ''; }
          if (Object.keys(progress).length) patch(director.id, d.id, progress);
          continue;
        }
        // idle: procura o retorno desta delegação; sem retorno fica stalled (nunca failed por tempo).
        const answer = answerFor(d, task, workers);
        if (answer?.text) {
          const raw = decodeAnswer(answer.text);
          const outcome = outcomeFromAnswer(raw);
          if (outcome.kind === 'done') {
            patch(director.id, d.id, donePatch(binding, outcome, answer.at ?? now));
          } else if (outcome.kind === 'failed') {
            patch(director.id, d.id, {
              ...binding, status: 'failed', result: outcome.result, error: outcome.error, failureKind: 'executor',
              stalledAt: undefined, stallReason: '', resultStatus: 'error', resultAt: answer.at ?? now, finishedAt: answer.at ?? now,
            });
          } else if (!d.stalledAt || d.stallReason !== outcome.error) {
            patch(director.id, d.id, {
              ...binding, ...(d.status !== 'working' ? { status: 'working' } : {}),
              stalledAt: now, stallReason: outcome.error,
            });
          }
        } else {
          const base = d.status === 'working' ? '' : 'working';
          if (!d.stalledAt || d.stallReason !== STALL_IDLE || base) {
            patch(director.id, d.id, { ...binding, ...(base ? { status: base } : {}), stalledAt: now, stallReason: STALL_IDLE });
          }
        }
        continue;
      }
      // Sessões locais: o reconciliador assíncrono (local-delivery) cuida do acompanhamento.
      if (d.status === 'failed' && d.result && isRepairableFalseFailure(d.error, d.failureKind)) {
        const outcome = outcomeFromAnswer(d.result);
        if (outcome.kind === 'done') {
          patch(director.id, d.id, donePatch({}, outcome, d.finishedAt ?? now), true);
        }
      }
    }
  }
  return changed;
}
