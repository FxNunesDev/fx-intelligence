// Detecta atividade em segundo plano que mantém o agente "rodando" mesmo depois de uma resposta.
// Ex.: shell em segundo plano ainda vivo ou subagente em execução sob o agente principal.
import type { AgentInfo } from '../../../shared/types';

type ShellLike = { shells?: ReadonlyArray<unknown> };
type SubLike = Pick<AgentInfo, 'id' | 'parentId' | 'kind' | 'status' | 'background'>;

export function hasBackgroundActivity(agent: ShellLike & { id: string }, agents: readonly SubLike[] = []): boolean {
  if ((agent.shells?.length ?? 0) > 0) return true;
  return agents.some((child) =>
    child.parentId === agent.id
    && child.kind === 'sub'
    && child.status !== 'done'
    && child.status !== 'offline'
    && (child.background === true || ['working', 'waiting', 'shell'].includes(child.status)),
  );
}

// Respostas que declaram explicitamente que o trabalho continua em segundo plano depois do turno.
// (O Worker/OpenCode encerra o turno e não expõe o processo em segundo plano como estado próprio.)
const BACKGROUND_ANSWER_PATTERNS: readonly RegExp[] = [
  /\bsegue em execu[çc][ãa]o\b/i,
  /\bcontinua em execu[çc][ãa]o\b/i,
  /\bem execu[çc][ãa]o\b/i,
  /\bem andamento\b/i,
  /\bsegue rodando\b/i,
  /\brodando agora\b/i,
  /\best[áa] rodando agora\b/i,
  /\b(rodando|executando) em segundo plano\b/i,
  /(?:^|[|(])\s*rodando\.?\s*(?:[|)]|$)/im,
  /\bprocesso (ativo|em andamento)\b/i,
  /\bte aviso quando\b/i,
  /\bvou (te )?avisar quando\b/i,
  /\bavis[oa]r? .*quando .*(terminar|concluir|finalizar)\b/i,
  /\bassim que (ele )?(terminar|concluir|finalizar)\b/i,
];

// Ignora frases negadas do tipo "sem tarefas em andamento" / "nada rodando".
const NEGATED_WORK = /\b(sem|nenhum|nenhuma|nada|não h[áa]|nao ha)\b[^.\n]{0,60}\b(em andamento|rodando|em execu[çc][ãa]o|processo ativo)\b/gi;

/** A última resposta do agente indica que ainda há um processo em segundo plano rodando? */
export function answerSuggestsBackgroundWork(text: string): boolean {
  const clean = (text ?? '').trim();
  if (!clean) return false;
  const effective = clean.replace(NEGATED_WORK, ' ');
  return BACKGROUND_ANSWER_PATTERNS.some((pattern) => pattern.test(effective));
}

type RecentLike = { recent?: ReadonlyArray<{ kind?: string; text?: string }> };
type TaskLike = { state: string; events?: ReadonlyArray<{ kind?: string; text?: string }> };

export function decodeWorkerAnswer(raw: string): string {
  try {
    const bin = atob(raw);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return raw;
  }
}

function lastRecentReplyText(agent: RecentLike): string {
  const recent = agent.recent ?? [];
  for (let i = recent.length - 1; i >= 0; i--) {
    const activity = recent[i];
    if (activity.kind === 'respond' || activity.kind === 'ask' || activity.kind === 'done' || activity.kind === 'communicate') {
      return activity.text ?? '';
    }
  }
  return '';
}

function lastTaskReplyText(task: TaskLike): string {
  const events = task.events ?? [];
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.kind === 'answer' && event.text) return decodeWorkerAnswer(event.text);
  }
  return '';
}

/** Agente local: shell/subagente ativo OU resposta avisando que continua em segundo plano. */
export function localAgentBackgroundRunning(
  agent: ShellLike & { id: string; status?: string } & RecentLike,
  agents: readonly SubLike[] = [],
): boolean {
  if (hasBackgroundActivity(agent, agents)) return true;
  if (agent.status && !['idle', 'done'].includes(agent.status)) return false;
  return answerSuggestsBackgroundWork(lastRecentReplyText(agent));
}

/** Tarefa de Worker ociosa cuja última resposta avisou que o processo continua em segundo plano. */
export function workerTaskBackgroundRunning(task: TaskLike): boolean {
  if (task.state !== 'idle') return false;
  return answerSuggestsBackgroundWork(lastTaskReplyText(task));
}
