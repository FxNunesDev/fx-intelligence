// Espelha execuções recentes da Diretoria que ficaram em tarefa oculta na conversa real do agente.
// Corrige o caso em que a conversa visível do agente (ex.: Fernanda) fica presa no último turno direto
// antigo enquanto as execuções delegadas mais novas rodaram em uma tarefa arquivada/delegationOnly.
import type { WorkerManager, WorkerTask } from '../workers/manager';
import type { DirectorStore } from './store';

export interface VisibleMirrorFixedRef {
  direct: { kind: string; workerId?: string; taskId?: string };
}

function matchesAgent(visible: WorkerTask, hidden: WorkerTask): boolean {
  if (visible.id === hidden.id || visible.archived || visible.delegationOnly) return false;
  if (visible.workerId !== hidden.workerId || visible.project !== hidden.project) return false;
  if (visible.engine !== hidden.engine) return false;
  return (visible.agentName || '') === (hidden.agentName || '');
}

/** Copia o turno concluído para a conversa visível (uma vez por delegação) e aponta a sessão para a mais recente. */
export function mirrorDelegationsToVisibleAgentTasks(deps: {
  directors: DirectorStore;
  workers: Pick<WorkerManager, 'task' | 'allTasksFor' | 'taskHistory' | 'updateTask' | 'event'>;
  fixed?: readonly VisibleMirrorFixedRef[];
  now?: number;
}): number {
  const { directors, workers } = deps;
  const now = deps.now ?? Date.now();
  const fixedTaskKeys = new Set((deps.fixed ?? []).flatMap((record) =>
    record.direct.kind === 'fx' && record.direct.workerId && record.direct.taskId
      ? [`${record.direct.workerId}:${record.direct.taskId}`] : []));
  let mirrored = 0;
  for (const director of directors.list()) {
    for (const delegation of director.delegations) {
      if (!delegation.id.startsWith('dlg_h_') || delegation.targetKind !== 'fx') continue;
      if (delegation.status !== 'done' || !delegation.workerId || !delegation.taskId || delegation.mirroredToTaskId) continue;
      const finishedAt = delegation.finishedAt ?? delegation.createdAt;
      if (now - finishedAt > 24 * 60 * 60_000) continue;
      const hidden = workers.task(delegation.taskId);
      if (!hidden || hidden.workerId !== delegation.workerId || !hidden.delegationOnly || !hidden.archived) continue;
      if (now - (hidden.updatedAt ?? 0) > 24 * 60 * 60_000) continue;
      const result = (delegation.result || delegation.summary || '').trim();
      if (!result) continue;
      const visible = workers.allTasksFor(delegation.workerId)
        .filter((task) => matchesAgent(task, hidden)
          && !fixedTaskKeys.has(`${task.workerId}:${task.id}`))
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0];
      if (!visible) continue;
      if (['starting', 'working', 'waiting', 'failed', 'interrupted'].includes(visible.state)) continue;
      const marker = `[FX:${delegation.id}]`;
      const already = workers.taskHistory(visible.id).some((event) =>
        event.kind === 'user' && (event.text ?? '').includes(marker));
      if (!already) {
        const audit = { auditDirect: visible.auditDirect, directDirectorId: visible.directDirectorId };
        // Desliga o aviso direto durante a cópia para não notificar o diretor em duplicidade.
        workers.updateTask(visible.id, {
          auditDirect: false, directDirectorId: undefined, directResult: undefined, directNotified: undefined,
        });
        workers.event(visible.workerId, {
          taskId: visible.id, kind: 'user',
          text: `[DELEGAÇÃO DA DIRETORIA — ${director.name}]\n${marker}\n${delegation.instruction}`.slice(0, 20_000),
        });
        workers.event(visible.workerId, {
          taskId: visible.id, kind: 'answer', text: Buffer.from(result, 'utf8').toString('base64'),
        });
        workers.event(visible.workerId, { taskId: visible.id, kind: 'state', text: 'idle' });
        workers.updateTask(visible.id, {
          state: 'idle',
          ...(hidden.sessionId ? { sessionId: hidden.sessionId } : {}),
          ...(hidden.model ? { model: hidden.model } : {}),
          ...(hidden.provider ? { provider: hidden.provider } : {}),
          ...(audit.auditDirect !== undefined ? { auditDirect: audit.auditDirect } : {}),
          ...(audit.directDirectorId ? { directDirectorId: audit.directDirectorId } : {}),
        });
      }
      if (directors.updateDelegation(director.id, delegation.id, { mirroredToTaskId: visible.id })) mirrored++;
    }
  }
  return mirrored;
}
