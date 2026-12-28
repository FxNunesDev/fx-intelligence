// Acompanhamento servidor-only das delegações locais (OpenCode/Codex do notebook).
// O dispatch só cria a sessão/tarefa e devolve "working"; o estado final vem de observação
// da sessão real (API do OpenCode ou transcript do Codex), nunca de um timeout síncrono.
import type { DirectorDelegation, DirectorStore } from './store';
import { outcomeFromAnswer } from './reconcile';

export interface LocalOpenCodeRow {
  type?: string;
  error?: { message?: string } | string;
  time?: { created?: number; completed?: number };
  content?: Array<{ type?: string; text?: string }>;
}

export interface LocalOpenCodePort {
  messages(sessionId: string, limit?: number): Promise<unknown[]>;
  activeIds?(): Promise<string[]>;
}

export type LocalObservation =
  | { state: 'working'; sessionId?: string }
  | { state: 'done'; result: string; summary: string; at: number; sessionId?: string }
  | { state: 'failed'; result?: string; error: string; at?: number; sessionId?: string }
  | { state: 'stalled'; error: string; sessionId?: string };

export interface LocalDelegationObserver {
  opencode?(delegation: DirectorDelegation): Promise<LocalObservation | undefined>;
  codex?(delegation: DirectorDelegation): Promise<LocalObservation | undefined>;
}

function rowText(row: LocalOpenCodeRow): string {
  return (row.content ?? []).flatMap((part) => part.type === 'text' && part.text ? [part.text] : []).join('\n').trim();
}

function rowErrorText(error: { message?: string } | string | undefined): string {
  if (typeof error === 'string') return error;
  return error?.message || 'O OpenCode retornou erro.';
}

/** Lê uma sessão OpenCode e devolve o estado real do turno desta delegação. */
export async function observeOpenCodeSession(
  opencode: LocalOpenCodePort, sessionId: string, startedAt: number,
): Promise<LocalObservation> {
  if (!sessionId) return { state: 'stalled', error: 'Sessão do OpenCode ainda não vinculada.' };
  let rows: LocalOpenCodeRow[];
  try {
    rows = await opencode.messages(sessionId, 60) as LocalOpenCodeRow[];
  } catch {
    return { state: 'stalled', error: 'Não foi possível ler a sessão do OpenCode; aguardando reconciliação.' };
  }
  const failed = rows.find((row) => row.type === 'assistant' && row.error
    && ((row.time?.completed ?? row.time?.created ?? 0) >= startedAt - 1_500));
  if (failed) return { state: 'failed', error: rowErrorText(failed.error), sessionId };
  const answers = rows.flatMap((row) => {
    if (row.type !== 'assistant' || !row.time) return [];
    const completed = row.time.completed;
    if (typeof completed !== 'number' || completed < startedAt) return [];
    const text = rowText(row);
    return text ? [{ at: completed, text }] : [];
  }).sort((a, b) => a.at - b.at);
  const last = answers.at(-1);
  let active: boolean | undefined;
  if (opencode.activeIds) {
    try { active = (await opencode.activeIds()).includes(sessionId); } catch { active = undefined; }
  }
  if (active === true) return { state: 'working', sessionId };
  if (last) {
    const outcome = outcomeFromAnswer(last.text);
    if (outcome.kind === 'done') {
      return { state: 'done', result: outcome.result, summary: outcome.summary, at: last.at, sessionId };
    }
    if (outcome.kind === 'failed') {
      return { state: 'failed', result: outcome.result, error: outcome.error, at: last.at, sessionId };
    }
    return { state: 'stalled', error: outcome.error, sessionId };
  }
  if (active === false) return { state: 'stalled', error: 'Sessão do OpenCode ociosa sem retorno desta delegação.', sessionId };
  return { state: 'working', sessionId };
}

function donePatch(base: Record<string, unknown>, obs: Extract<LocalObservation, { state: 'done' }>): Record<string, unknown> {
  return {
    ...base, status: 'done', result: obs.result, summary: obs.summary,
    report: '', error: '', failureKind: '', stalledAt: undefined, stallReason: '',
    resultStatus: 'ok', resultAt: obs.at, finishedAt: obs.at,
  };
}

/** Reconcilia delegações locais ativas com a sessão/transcript real; idempotente e sem reenvio. */
export async function reconcileLocalDelegations(deps: {
  directors: DirectorStore;
  local?: LocalDelegationObserver;
  now?: number;
}): Promise<number> {
  const { directors, local } = deps;
  if (!local) return 0;
  const now = deps.now ?? Date.now();
  let changed = 0;
  const patch = (directorId: string, delegationId: string, value: Record<string, unknown>): void => {
    if (directors.updateDelegation(directorId, delegationId, value)) changed++;
  };
  for (const director of directors.list()) {
    for (const d of director.delegations) {
      if (!d.id.startsWith('dlg_h_')) continue;
      if (d.targetKind !== 'local-opencode' && d.targetKind !== 'local-codex') continue;
      if (!['dispatching', 'sent', 'working'].includes(d.status)) continue;
      let obs: LocalObservation | undefined;
      try {
        obs = d.targetKind === 'local-opencode' ? await local.opencode?.(d) : await local.codex?.(d);
      } catch (error) {
        obs = { state: 'stalled', error: error instanceof Error ? error.message : 'Falha ao observar a sessão local.' };
      }
      if (!obs) {
        const reason = d.targetKind === 'local-codex'
          ? 'Thread do Codex ainda não vinculado ou em acompanhamento ativo no servidor.'
          : 'Sessão do OpenCode ainda não vinculada.';
        if (!d.stalledAt || d.stallReason !== reason) patch(director.id, d.id, { stalledAt: now, stallReason: reason });
        continue;
      }
      const binding: Record<string, unknown> = {};
      if (obs.sessionId && d.sessionId !== obs.sessionId) binding.sessionId = obs.sessionId;
      if (obs.state === 'working') {
        const progress: Record<string, unknown> = { ...binding };
        if (d.status !== 'working') progress.status = 'working';
        if (d.stalledAt || d.stallReason) { progress.stalledAt = undefined; progress.stallReason = ''; }
        if (Object.keys(progress).length) patch(director.id, d.id, progress);
        continue;
      }
      if (obs.state === 'done') {
        patch(director.id, d.id, donePatch(binding, obs));
        continue;
      }
      if (obs.state === 'failed') {
        patch(director.id, d.id, {
          ...binding, status: 'failed', error: obs.error, failureKind: 'executor',
          ...(obs.result ? { result: obs.result } : {}),
          stalledAt: undefined, stallReason: '', resultStatus: 'error',
          resultAt: obs.at ?? now, finishedAt: obs.at ?? now,
        });
        continue;
      }
      const progress: Record<string, unknown> = { ...binding };
      if (d.status !== 'working') progress.status = 'working';
      if (!d.stalledAt || d.stallReason !== obs.error) progress.stalledAt = now;
      if (d.stallReason !== obs.error) progress.stallReason = obs.error;
      if (Object.keys(progress).length) patch(director.id, d.id, progress);
    }
  }
  return changed;
}
