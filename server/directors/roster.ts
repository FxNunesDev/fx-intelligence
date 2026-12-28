// Lista de agentes entregue ao diretor. O agente fixo aparece sempre, com o estado real:
// uma falha, cota esgotada ou Worker desconectado muda o estado dele, nunca o tira da lista.
import { basename } from '../../shared/activity';
import { parseEngineQuota, quotaTimeLabel } from '../../shared/engine-quota';
import type { FixedAgentRecord } from '../fixed-agents';
import type { WorkerTask } from '../workers/manager';
import { isDirectorExecutor } from './binding';
import { QUOTA_MARGIN_MS, type HandoffAvailability, type HandoffTarget } from './handoff-runner';
import type { DirectorRecord } from './store';

export interface RosterLocalAgent {
  id: string; name: string; provider?: string; kind: string; status: string; title?: string;
  sessionId: string; mode?: string; model?: string; project: string; projectName: string;
}

export interface RosterSources {
  directors: DirectorRecord[];
  fixed: FixedAgentRecord[];
  localAgents: RosterLocalAgent[];
  /** Todas as tarefas do Worker, inclusive as arquivadas. */
  workerTasks: WorkerTask[];
  worker?: { name: string; status: 'online' | 'offline' | 'setup-required' };
  /** Locais ativos e autorizados do cadastro de projetos neste PC. */
  locations: Array<{ id: string; name: string; path: string }>;
  now?: number;
}

export const BUSY_STATES = ['working', 'waiting', 'starting', 'shell'];
const ENGINE_NAME = { codex: 'Codex', claude: 'Claude', opencode: 'OpenCode' } as const;
const pathKey = (value: string) => value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const engineOf = (task: WorkerTask) => task.engine === 'codex' ? 'codex' : task.engine === 'claude' ? 'claude' : 'opencode';
const failureOf = (task: WorkerTask) => ({
  message: task.providerError?.message || task.error || '', at: task.providerError?.at ?? task.updatedAt,
});

/** A cota do Codex/Claude é da conta do PC: a falha de um agente vale para todos do mesmo motor. */
export function engineQuotaUntil(tasks: WorkerTask[], engine: 'codex' | 'claude' | 'opencode', now: number): number | undefined {
  if (engine === 'opencode') return undefined;
  const same = tasks.filter(task => task.engine === engine);
  let latest: { at: number; until?: number } | undefined;
  for (const task of same) {
    if (task.state !== 'failed') continue;
    const failure = failureOf(task);
    const quota = parseEngineQuota(failure.message, failure.at);
    if (quota && (!latest || quota.at > latest.at)) latest = quota;
  }
  if (!latest?.until || latest.until <= now) return undefined;
  const at = latest.at;
  // Uma resposta posterior prova que a cota voltou antes da hora informada.
  if (same.some(task => task.events.some(event => event.kind === 'answer' && event.at > at))) return undefined;
  return latest.until;
}

function availabilityOf(task: WorkerTask, sources: RosterSources): HandoffAvailability | undefined {
  if (sources.worker && sources.worker.status !== 'online')
    return { kind: 'offline', reason: 'o FX Worker de ' + sources.worker.name
      + (sources.worker.status === 'offline' ? ' está desconectado do painel' : ' está com a configuração pendente') };
  return BUSY_STATES.includes(task.state) ? { kind: 'busy', reason: 'está em outro turno agora' } : undefined;
}

function quotaAvailability(tasks: WorkerTask[], engine: 'codex' | 'claude' | 'opencode', now: number): HandoffAvailability | undefined {
  const until = engineQuotaUntil(tasks, engine, now);
  return until ? { kind: 'quota', until,
    reason: 'a cota do ' + ENGINE_NAME[engine] + ' neste computador acabou e volta às ' + quotaTimeLabel(until, now) } : undefined;
}

export function buildHandoffRoster(director: DirectorRecord, sources: RosterSources): HandoffTarget[] {
  const now = sources.now ?? Date.now();
  const targets: HandoffTarget[] = [];
  // Sessões vinculadas a diretores representam a coordenação, não agentes delegáveis.
  const directorRefs = sources.directors.map(item => item.ref);
  if (director.pc === 'local') {
    const fixedLocal = sources.fixed.flatMap(record => record.direct.kind === 'local-opencode' ? [{ record, ref: record.direct }] : []);
    const isFixed = (agent: RosterLocalAgent) => fixedLocal.some(({ ref }) => ref.sessionId === agent.sessionId || ref.agentId === agent.id);
    for (const agent of sources.localAgents) {
      if (agent.kind !== 'main' || (agent.provider !== 'opencode' && agent.provider !== 'codex')) continue;
      if (isDirectorExecutor(directorRefs, { sessionId: agent.sessionId })) continue;
      targets.push({
        key: `local:${agent.id}`, targetKind: agent.provider === 'codex' ? 'local-codex' : 'local-opencode',
        targetName: agent.name, project: agent.project, projectName: agent.projectName,
        status: agent.status, detail: agent.title || '', agentId: agent.id, sessionId: agent.sessionId,
        engine: agent.provider, ...(isFixed(agent) ? { fixed: true } : {}),
        ...(agent.mode === 'plan' || agent.mode === 'build' ? { mode: agent.mode } : {}), ...(agent.model ? { modelID: agent.model } : {}),
      });
    }
    for (const { record, ref } of fixedLocal) {
      if (targets.some(target => target.sessionId === ref.sessionId || (ref.agentId && target.agentId === ref.agentId))) continue;
      targets.push({
        key: `local:${ref.agentId ?? ref.sessionId}`, targetKind: 'local-opencode', targetName: record.name,
        project: record.project, projectName: basename(record.project) || record.project, fixed: true,
        detail: 'Conversa fechada no momento; pode receber delegação.', sessionId: ref.sessionId,
        ...(ref.agentId ? { agentId: ref.agentId } : {}), engine: 'opencode',
      });
    }
    return targets;
  }

  const usable = sources.workerTasks.filter(task => !task.archived && !!task.project
    && !isDirectorExecutor(directorRefs, { workerId: director.pc, taskId: task.id }));
  const fixedIds = new Map(sources.fixed.flatMap(record =>
    record.direct.kind === 'fx' && record.direct.workerId === director.pc ? [[record.direct.taskId, record] as const] : []));
  const healthy = usable.filter(task => task.state !== 'failed' && task.state !== 'interrupted');
  const listed = usable.filter(task => healthy.includes(task) || fixedIds.has(task.id));
  const { locations } = sources;
  const quota = { codex: quotaAvailability(sources.workerTasks, 'codex', now), claude: quotaAvailability(sources.workerTasks, 'claude', now), opencode: undefined };
  const isContainer = (path: string) => new Set(locations.filter(location =>
    pathKey(location.path).startsWith(pathKey(path) + '/')).map(location => pathKey(location.path))).size >= 2;
  const nameOf = (project: string) =>
    locations.find(location => pathKey(location.path) === pathKey(project))?.name || basename(project) || project;
  for (const task of listed) {
    const record = fixedIds.get(task.id);
    const availability = (record ? availabilityOf(task, sources) : undefined) ?? quota[engineOf(task)];
    const failed = task.state === 'failed' || task.state === 'interrupted';
    targets.push({
      key: `fx:${director.pc}:${task.id}`, targetKind: 'fx',
      targetName: record?.name || task.agentName || task.title || task.id, project: task.project, projectName: nameOf(task.project),
      status: task.state, detail: task.title || '', workerId: director.pc, taskId: task.id,
      ...(record ? { fixed: true } : {}), ...(availability ? { availability } : {}),
      ...(record && failed ? { lastFailure: { at: failureOf(task).at,
        message: failureOf(task).message.replace(/\s+/g, ' ').trim().slice(0, 240) || 'execução interrompida' } } : {}),
      ...(isContainer(task.project) ? { container: true, detail: 'Pasta geral. Escolha o projeto específico antes de delegar.' } : {}),
      ...(task.sessionId ? { sessionId: task.sessionId } : {}),
      engine: engineOf(task),
      ...(task.model ? { modelID: task.model } : {}), ...(task.provider ? { providerID: task.provider } : {}),
      ...(task.effort ? { effort: task.effort } : {}), ...(task.mode ? { mode: task.mode } : {}),
    });
  }
  for (const [taskId, record] of fixedIds) {
    if (listed.some(task => task.id === taskId)) continue;
    targets.push({
      key: `fx:${director.pc}:${taskId}`, targetKind: 'fx', targetName: record.name, project: record.project,
      projectName: nameOf(record.project), workerId: director.pc, taskId, fixed: true,
      availability: { kind: 'missing', reason: 'a conversa vinculada a este agente fixo foi arquivada ou removida; renove o agente fixo no painel' },
    });
  }
  const seen = new Set<string>();
  for (const task of healthy) {
    if (seen.has(task.project)) continue;
    seen.add(task.project);
    if (isContainer(task.project)) continue;
    const projectName = nameOf(task.project);
    targets.push({
      key: `fx:${director.pc}:new:${task.project}`, targetKind: 'fx',
      targetName: projectName + ' · novo agente', project: task.project, projectName,
      status: task.state, detail: 'Criar um agente novo (evite se já existe agente adequado)',
      workerId: director.pc, engine: engineOf(task),
      ...(quota[engineOf(task)] ? { availability: quota[engineOf(task)] } : {}),
      ...(task.model ? { modelID: task.model } : {}), ...(task.provider ? { providerID: task.provider } : {}),
      ...(task.effort ? { effort: task.effort } : {}),
    });
  }
  for (const location of locations) {
    if (isContainer(location.path)) continue;
    if (targets.some(target => !target.container && pathKey(target.project) === pathKey(location.path))) continue;
    const engine = director.engine === 'codex' || director.engine === 'claude' ? director.engine : 'opencode';
    targets.push({
      key: `fx:${director.pc}:project:${location.id}`, targetKind: 'fx',
      targetName: location.name + ' · novo agente', project: location.path, projectName: location.name,
      workerId: director.pc, engine, ...(quota[engine] ? { availability: quota[engine] } : {}),
      ...((director.engine === 'codex' || director.engine === 'claude') && director.modelID ? { modelID: director.modelID } : {}),
      ...((director.engine === 'codex' || director.engine === 'claude') && director.effort ? { effort: director.effort } : {}),
      detail: 'Projeto autorizado no cadastro. Criar agente neste caminho específico.',
    });
  }
  return targets;
}

function stateText(target: HandoffTarget): string {
  const { availability, lastFailure, status } = target;
  if (availability?.kind === 'quota') return `estado: SEM COTA (${availability.reason}). Pode delegar: o painel guarda o pedido e envia quando a cota voltar`;
  if (availability?.kind === 'offline' || availability?.kind === 'missing') return `estado: INDISPONÍVEL (${availability.reason})`;
  if (lastFailure) return `estado: ocioso, pode receber nova tentativa (a última execução falhou às ${quotaTimeLabel(lastFailure.at)}: ${lastFailure.message})`;
  if (!status) return '';
  return `estado: ${status}${BUSY_STATES.includes(status) ? ' (OCUPADO - não delegar agora)' : ''}`;
}

export function handoffRosterText(targets: HandoffTarget[]): string {
  if (!targets.length) return '- Nenhum agente ou projeto disponível neste computador.';
  return targets.map(target => [
    `- alvo: ${target.key}`, `nome: ${target.targetName}`,
    `projeto: ${target.projectName} (${target.project})`,
    `motor: ${target.engine ?? target.targetKind}`,
    target.fixed ? 'AGENTE FIXO do projeto (titular; prioridade para assuntos deste projeto)' : '',
    stateText(target),
    target.container ? 'PASTA GERAL: execução bloqueada; escolha um projeto específico do cadastro.' : '',
    target.detail ? target.detail : '',
  ].filter(Boolean).join(' | ')).join('\n');
}

/**
 * Falha de uma delegação no Worker. Cota esgotada antes de qualquer ferramenta volta para a fila;
 * se o agente já tinha agido, repetir sozinho poderia duplicar operações e a decisão fica com o CEO.
 */
export function workerFailurePatch(task: WorkerTask, startedAt: number, now = Date.now()): Record<string, unknown> {
  const failure = failureOf(task);
  const error = task.error || (task.state === 'interrupted' ? 'Execução interrompida.' : 'A tarefa falhou no Worker.');
  const quota = task.state === 'failed' ? parseEngineQuota(failure.message, failure.at) : undefined;
  if (!quota) return { status: 'failed', error, finishedAt: now };
  const acted = task.events.some(event => event.at >= startedAt && (event.kind === 'answer' || (event.kind === 'activity' && /^Ferramenta:/i.test(event.text))));
  const when = quota.until ? ' Volta às ' + quotaTimeLabel(quota.until, now) + '.' : ' O motor não informou quando volta.';
  if (!acted && quota.until) return { status: 'queued', resumeAt: quota.until + QUOTA_MARGIN_MS, queueReason: 'cota do motor esgotada' };
  return { status: 'failed', failureKind: 'executor', finishedAt: now, error: 'A cota do motor acabou.' + when
    + (acted ? ' O agente já tinha começado a agir; confira o que foi feito antes de pedir nova tentativa.' : '') };
}
