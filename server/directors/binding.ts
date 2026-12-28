import { realCodexModelId } from '../../shared/model-normalize';

type BindingConfig = {
  engine?: unknown; modelID?: unknown; providerID?: unknown; effort?: unknown; directory?: unknown;
};
type BindingTask = {
  engine?: string; model?: string; provider?: string; effort?: string; project: string;
};

/** Uma sessão de diretor não pode ser selecionada como agente executor. */
export function isDirectorExecutor(
  refs: ReadonlyArray<import('./store').DirectorRef>,
  candidate: { workerId?: string; taskId?: string; sessionId?: string },
): boolean {
  return refs.some(ref => (ref.kind === 'fx' && ref.workerId === candidate.workerId && ref.taskId === candidate.taskId)
    || (ref.kind === 'local-opencode' && !!candidate.sessionId && ref.sessionId === candidate.sessionId)
    || (ref.kind === 'local-codex' && !!candidate.sessionId && ref.threadId === candidate.sessionId)
    || (ref.kind === 'local-claude' && !!candidate.sessionId && !!ref.threadId && ref.threadId === candidate.sessionId));
}

/** A sessão precisa corresponder à configuração exibida antes de receber um turno. */
export function directorTaskMatches(config: BindingConfig, task: BindingTask | undefined): boolean {
  if (!task || task.engine !== config.engine) return false;
  const model = typeof config.modelID === 'string' ? config.modelID.trim() : '';
  if (config.engine === 'codex' || config.engine === 'claude') {
    const expected = config.engine === 'codex' ? realCodexModelId(model) : model;
    if (expected && task.model !== expected) return false;
    if (config.engine === 'claude' && task.provider && task.provider !== 'claude') return false;
  } else if (task.model !== model || task.provider !== config.providerID) return false;
  if (typeof config.effort === 'string' && config.effort && config.effort !== 'default'
    && task.effort !== config.effort) return false;
  const pathKey = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return typeof config.directory === 'string' && pathKey(config.directory) === pathKey(task.project);
}

/** Só recupera a sessão do próprio diretor, sem trocar de máquina ou de modelo. */
export function recoverExactDirectorTask<T extends BindingTask & {
  id: string; workerId: string; title?: string; archived?: boolean; state?: string;
}>(director: BindingConfig & { name: string; pc: string }, tasks: T[], reserved: Set<string>): T | undefined {
  const label = ('diretor ' + director.name.trim()).toLowerCase();
  const matches = tasks.filter(t => t.workerId === director.pc && !t.archived && !reserved.has(t.id)
    && t.title?.trim().toLowerCase() === label && directorTaskMatches(director, t));
  return matches.length === 1 && matches[0].state === 'idle' ? matches[0] : undefined;
}
