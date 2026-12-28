// Diretoria: um diretor por computador (PC), com motor/modelo/nível obrigatórios, conversa
// persistida e delegações para os agentes daquele PC. O diretor é uma sessão real
// (OpenCode/Codex/Claude/Worker); aqui guardamos o vínculo, as instruções, o thread e o registro das delegações.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { quotaTimeLabel } from '../../shared/engine-quota';

export type DirectorRole = 'ceo' | 'director' | 'system' | 'agent';
export type DirectorEngine = 'opencode' | 'codex' | 'claude';
export type Autonomy = 'confirm' | 'auto-simple' | 'auto';
export type Complexity = 'low' | 'medium' | 'high';
export type DelegationStatus = 'proposed' | 'queued' | 'dispatching' | 'sent' | 'working' | 'done' | 'failed' | 'cancelled';
export type DelegationFailureKind = 'transport' | 'path' | 'permission' | 'project-rule' | 'executor' | 'timeout' | 'validation';
export interface DelegationApproval {
  approvedBy: string;
  approvedAt?: number;
  plan: string;
}

export interface DirectorMessage {
  role: DirectorRole;
  text: string;
  at: number;
  kind?: 'message' | 'report' | 'note' | 'return';
  delegationId?: string;
  /** Pedido original associado à mensagem e ao diário. */
  trace?: string;
  /** Nome do agente quando role === 'agent' (retorno de delegação). */
  author?: string;
}
export type DirectorRef =
  | { kind: 'local-opencode'; sessionId: string }
  | { kind: 'local-codex'; threadId: string; directory: string }
  | { kind: 'local-claude'; threadId?: string; directory: string }
  | { kind: 'fx'; workerId: string; taskId: string };

export interface DirectorDelegation {
  trace?: string;
  mode?: 'plan' | 'build';
  id: string;
  targetKey: string;
  targetKind: 'local-opencode' | 'local-codex' | 'fx';
  targetName: string;
  project: string;
  projectName: string;
  /** Identidade estável do Cadastro de Projetos (ausente em delegações antigas). */
  projectId?: string;
  locationId?: string;
  computerId?: string;
  responsibleDirectorId?: string;
  responsibleDirectorName?: string;
  /** Diretores que aguardam o resultado desta tarefa encaminhada. */
  handoffAncestors?: string[];
  /** Fluxo usado no encaminhamento: catálogo integrado ou legado. */
  integrationMode?: 'catalog' | 'legacy';
  instruction: string;
  /** Pedido original do CEO/pedido aprovado, quando houver (Fase 2 do plano de ação). */
  originalRequest?: string;
  /** Critérios de aceite combinados para a entrega, quando houver. */
  acceptanceCriteria?: string;
  /** Plano aprovado pelo responsável antes de executar (governança de projetos). */
  approval?: DelegationApproval;
  /** Causa classificada da falha, usada no relatório ao CEO e na UI. */
  failureKind?: DelegationFailureKind;
  complexity: Complexity;
  status: DelegationStatus;
  auto: boolean;
  round: number;
  chainId: string;
  createdAt: number;
  startedAt?: number;
  /** Com status 'queued': quando o painel tenta enviar, o motivo da espera e quantas vezes já voltou à fila. */
  resumeAt?: number;
  queueReason?: string;
  queueAttempts?: number;
  finishedAt?: number;
  /** Texto completo devolvido pelo agente. */
  result?: string;
  /** Resumo curto e estruturado do retorno (usado no thread e no contexto do diretor). */
  summary?: string;
  report?: string;
  /** Documentação do projeto já registrada para este retorno (idempotência entre abas/reinícios). */
  docRecorded?: boolean;
  error?: string;
  /** Com status 'proposed': agente-alvo ocupado/offline; o envio é automático quando ele ficar livre. */
  waitingFor?: string;
  /** Aguardando retorno sem virar falha terminal (reconciliação do servidor). */
  stalledAt?: number;
  stallReason?: string;
  /** Contrato canônico do retorno persistido (idempotência e diagnóstico). */
  resultStatus?: 'ok' | 'error';
  resultAt?: number;
  /** Tarefa visível do agente onde uma execução oculta antiga foi espelhada (idempotência). */
  mirroredToTaskId?: string;
  agentId?: string;
  sessionId?: string;
  threadId?: string;
  workerId?: string;
  taskId?: string;
  /** Sessão/tarefa própria da Diretoria, separada da conversa direta do CEO com o agente. */
  isolated?: boolean;
  /** Metadados opcionais de especialista sob demanda. */
  specialistId?: string;
  specialistRole?: 'investigacao' | 'implementacao' | 'revisao';
  invocationId?: string;
  costPolicy?: 'free-only' | 'paid-approval' | 'codex-plan' | 'claude-plan';
  costKind?: 'free' | 'paid' | 'codex-plan' | 'claude-plan' | 'unknown';
  modelID?: string;
  providerID?: string;
  engine?: 'codex' | 'opencode' | 'claude';
  paidApproved?: boolean;
  cost?: number;
  tokensIn?: number;
  tokensOut?: number;
}

export interface DirectorRecord {
  /** Um diretor por PC: o id é o próprio PC. */
  id: string;
  pc: string;
  pcName: string;
  name: string;
  engine: DirectorEngine;
  modelID: string;
  providerID?: string;
  /** Consentimento para o modelo OpenCode pago selecionado neste diretor. */
  paidApproved?: boolean;
  effort: string;
  mode: 'plan' | 'build';
  /** Pasta técnica usada para abrir a sessão (escolhida pelo app; não é roteamento). */
  directory: string;
  ref: DirectorRef;
  charter?: string;
  thread: DirectorMessage[];
  delegations: DirectorDelegation[];
  /** Resumo rolante do que foi decidido/entregue (memória de trabalho do diretor). */
  stateSummary?: string;
  /** Modo econômico: contexto mais curto e menos turnos do diretor. */
  economy: boolean;
  autonomy: Autonomy;
  unread: number;
  createdAt: number;
  updatedAt: number;
}

export const DIRECTORS_FILE_VERSION = 4;
const MAX_DIRECTORS = 40;
const MAX_THREAD = 300;
const MAX_DELEGATIONS = 120;

/** Pedido direto do CEO sempre segue para execução; registros antigos com "confirm" são normalizados para "auto". */
export const DEFAULT_AUTONOMY: Autonomy = 'auto';

function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
function textOf(value: unknown, max: number): string | undefined {
  const text = clean(value, max);
  return text || undefined;
}
function refOf(raw: unknown): DirectorRef | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  if (value.kind === 'local-opencode' && typeof value.sessionId === 'string' && value.sessionId) {
    return { kind: 'local-opencode', sessionId: clean(value.sessionId, 300) };
  }
  if (value.kind === 'local-codex' && typeof value.threadId === 'string' && value.threadId) {
    return { kind: 'local-codex', threadId: clean(value.threadId, 300), directory: clean(value.directory, 2_000) };
  }
  if (value.kind === 'local-claude' && typeof value.directory === 'string' && value.directory.trim()) {
    const threadId = typeof value.threadId === 'string' ? clean(value.threadId, 300) : '';
    return { kind: 'local-claude', ...(threadId ? { threadId } : {}), directory: clean(value.directory, 2_000) };
  }
  if (value.kind === 'fx' && typeof value.workerId === 'string' && typeof value.taskId === 'string' && value.workerId && value.taskId) {
    return { kind: 'fx', workerId: clean(value.workerId, 120), taskId: clean(value.taskId, 120) };
  }
  return undefined;
}
const FAILURE_KINDS: readonly DelegationFailureKind[] = ['transport', 'path', 'permission', 'project-rule', 'executor', 'timeout', 'validation'];
function failureKindOf(value: unknown): DelegationFailureKind | undefined {
  return typeof value === 'string' && (FAILURE_KINDS as readonly string[]).includes(value) ? value as DelegationFailureKind : undefined;
}
function approvalOf(raw: unknown): DelegationApproval | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const approvedBy = clean(value.approvedBy, 200);
  const plan = clean(value.plan, 20_000);
  if (!approvedBy || !plan) return undefined;
  const approvedAt = typeof value.approvedAt === 'number' && Number.isFinite(value.approvedAt) ? value.approvedAt : undefined;
  return { approvedBy, plan, ...(approvedAt !== undefined ? { approvedAt } : {}) };
}
function threadOf(raw: unknown): DirectorMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): DirectorMessage[] => {
    if (!item || typeof item !== 'object') return [];
    const value = item as Record<string, unknown>;
    if (value.role !== 'ceo' && value.role !== 'director' && value.role !== 'system' && value.role !== 'agent') return [];
    const text = clean(value.text, 20_000);
    if (!text) return [];
    const kind = value.kind === 'report' || value.kind === 'note' || value.kind === 'message' || value.kind === 'return' ? value.kind : undefined;
    const delegationId = typeof value.delegationId === 'string' && value.delegationId ? clean(value.delegationId, 120) : undefined;
    const trace = typeof value.trace === 'string' && /^[a-zA-Z0-9_-]{1,110}$/.test(value.trace) ? value.trace : undefined;
    const author = textOf(value.author, 200);
    return [{
      role: value.role,
      text,
      at: num(value.at, Date.now()),
      ...(kind ? { kind } : {}),
      ...(delegationId ? { delegationId } : {}),
      ...(trace ? { trace } : {}),
      ...(author ? { author } : {}),
    }];
  }).slice(-MAX_THREAD);
}
function delegationOf(raw: unknown): DirectorDelegation | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const id = clean(value.id, 120);
  const targetKey = clean(value.targetKey, 500);
  const instruction = clean(value.instruction, 20_000);
  if (!id || !targetKey || !instruction) return undefined;
  const targetKind = value.targetKind === 'local-codex' ? 'local-codex' : value.targetKind === 'fx' ? 'fx' : 'local-opencode';
  const status = ['proposed', 'queued', 'dispatching', 'sent', 'working', 'done', 'failed', 'cancelled'].includes(String(value.status))
    ? value.status as DelegationStatus : 'proposed';
  const complexity = value.complexity === 'high' ? 'high' : value.complexity === 'low' ? 'low' : 'medium';
  return {
    id,
    ...(textOf(value.trace, 120) ? { trace: textOf(value.trace, 120) } : {}),
    targetKey,
    targetKind,
    targetName: clean(value.targetName, 200) || targetKey,
    project: clean(value.project, 2_000),
    projectName: clean(value.projectName, 300),
    ...(textOf(value.projectId, 120) ? { projectId: textOf(value.projectId, 120) } : {}),
    ...(textOf(value.locationId, 120) ? { locationId: textOf(value.locationId, 120) } : {}),
    ...(textOf(value.computerId, 120) ? { computerId: textOf(value.computerId, 120) } : {}),
    ...(textOf(value.responsibleDirectorId, 120) ? { responsibleDirectorId: textOf(value.responsibleDirectorId, 120) } : {}),
    ...(Array.isArray(value.handoffAncestors) && value.handoffAncestors.length > 0 && value.handoffAncestors.length <= 4 &&
      value.handoffAncestors.every(x => typeof x === 'string' && x.length > 0 && x.length <= 120) &&
      new Set(value.handoffAncestors).size === value.handoffAncestors.length
      ? { handoffAncestors: value.handoffAncestors as string[] } : {}),
    ...(textOf(value.responsibleDirectorName, 200) ? { responsibleDirectorName: textOf(value.responsibleDirectorName, 200) } : {}),
    ...(value.integrationMode === 'catalog' || value.integrationMode === 'legacy' ? { integrationMode: value.integrationMode } : {}),
    instruction,
    ...(textOf(value.originalRequest, 20_000) ? { originalRequest: textOf(value.originalRequest, 20_000) } : {}),
    ...(textOf(value.acceptanceCriteria, 4_000) ? { acceptanceCriteria: textOf(value.acceptanceCriteria, 4_000) } : {}),
    ...(approvalOf(value.approval) ? { approval: approvalOf(value.approval) } : {}),
    ...(failureKindOf(value.failureKind) ? { failureKind: failureKindOf(value.failureKind) } : {}),
    ...(value.mode === 'plan' || value.mode === 'build' ? { mode: value.mode } : {}),
    complexity,
    status,
    auto: value.auto === true,
    round: Math.max(1, Math.min(20, Math.round(num(value.round, 1)))),
    chainId: clean(value.chainId, 120) || id,
    createdAt: num(value.createdAt, Date.now()),
    ...(typeof value.startedAt === 'number' ? { startedAt: value.startedAt } : {}),
    ...(typeof value.resumeAt === 'number' && Number.isFinite(value.resumeAt) ? { resumeAt: value.resumeAt } : {}),
    ...(textOf(value.queueReason, 300) ? { queueReason: textOf(value.queueReason, 300) } : {}),
    ...(typeof value.queueAttempts === 'number' && value.queueAttempts > 0 ? { queueAttempts: Math.floor(value.queueAttempts) } : {}),
    ...(typeof value.finishedAt === 'number' ? { finishedAt: value.finishedAt } : {}),
    ...(textOf(value.result, 80_000) ? { result: textOf(value.result, 80_000) } : {}),
    ...(textOf(value.summary, 4_000) ? { summary: textOf(value.summary, 4_000) } : {}),
    ...(textOf(value.report, 20_000) ? { report: textOf(value.report, 20_000) } : {}),
    ...(value.docRecorded === true ? { docRecorded: true } : {}),
    ...(textOf(value.error, 2_000) ? { error: textOf(value.error, 2_000) } : {}),
    ...(textOf(value.waitingFor, 400) ? { waitingFor: textOf(value.waitingFor, 400) } : {}),
    ...(typeof value.stalledAt === 'number' && Number.isFinite(value.stalledAt) ? { stalledAt: value.stalledAt } : {}),
    ...(textOf(value.stallReason, 400) ? { stallReason: textOf(value.stallReason, 400) } : {}),
    ...(value.resultStatus === 'ok' || value.resultStatus === 'error' ? { resultStatus: value.resultStatus } : {}),
    ...(typeof value.resultAt === 'number' && Number.isFinite(value.resultAt) ? { resultAt: value.resultAt } : {}),
    ...(textOf(value.mirroredToTaskId, 120) ? { mirroredToTaskId: textOf(value.mirroredToTaskId, 120) } : {}),
    ...(textOf(value.agentId, 300) ? { agentId: textOf(value.agentId, 300) } : {}),
    ...(textOf(value.sessionId, 300) ? { sessionId: textOf(value.sessionId, 300) } : {}),
    ...(textOf(value.threadId, 300) ? { threadId: textOf(value.threadId, 300) } : {}),
    ...(textOf(value.workerId, 120) ? { workerId: textOf(value.workerId, 120) } : {}),
    ...(textOf(value.taskId, 120) ? { taskId: textOf(value.taskId, 120) } : {}),
    ...(value.isolated === true ? { isolated: true } : {}),
    ...(textOf(value.specialistId, 60) ? { specialistId: textOf(value.specialistId, 60) } : {}),
    ...(value.specialistRole === 'investigacao' || value.specialistRole === 'implementacao' || value.specialistRole === 'revisao' ? { specialistRole: value.specialistRole } : {}),
    ...(textOf(value.invocationId, 120) ? { invocationId: textOf(value.invocationId, 120) } : {}),
    ...(value.costPolicy === 'free-only' || value.costPolicy === 'paid-approval' || value.costPolicy === 'codex-plan' || value.costPolicy === 'claude-plan' ? { costPolicy: value.costPolicy } : {}),
    ...(value.costKind === 'free' || value.costKind === 'paid' || value.costKind === 'codex-plan' || value.costKind === 'claude-plan' || value.costKind === 'unknown' ? { costKind: value.costKind } : {}),
    ...(textOf(value.modelID, 200) ? { modelID: textOf(value.modelID, 200) } : {}),
    ...(textOf(value.providerID, 120) ? { providerID: textOf(value.providerID, 120) } : {}),
    ...(value.engine === 'codex' || value.engine === 'opencode' || value.engine === 'claude' ? { engine: value.engine } : {}),
    ...(typeof value.paidApproved === 'boolean' ? { paidApproved: value.paidApproved } : {}),
    ...(typeof value.cost === 'number' && Number.isFinite(value.cost) ? { cost: value.cost } : {}),
    ...(typeof value.tokensIn === 'number' && Number.isFinite(value.tokensIn) ? { tokensIn: value.tokensIn } : {}),
    ...(typeof value.tokensOut === 'number' && Number.isFinite(value.tokensOut) ? { tokensOut: value.tokensOut } : {}),
  };
}

function sanitize(raw: unknown): DirectorRecord | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const ref = refOf(value.ref);
  const pc = clean(value.pc, 120);
  const name = clean(value.name, 80);
  const directory = clean(value.directory, 2_000);
  const modelID = clean(value.modelID, 200);
  const effort = clean(value.effort, 40);
  if (!pc || !name || !directory || !modelID || !effort || !ref) return undefined;
  // O vínculo define o motor local; sessões de Worker mantêm o motor escolhido (Codex por padrão).
  const engine: DirectorEngine = ref.kind === 'local-opencode' ? 'opencode'
    : ref.kind === 'local-codex' ? 'codex'
    : ref.kind === 'local-claude' ? 'claude'
    : value.engine === 'opencode' ? 'opencode' : value.engine === 'claude' ? 'claude' : 'codex';
  const providerID = textOf(value.providerID, 120);
  const delegations = Array.isArray(value.delegations)
    ? value.delegations.flatMap((item) => { const d = delegationOf(item); return d ? [d] : []; }).slice(-MAX_DELEGATIONS)
    : [];
  const delegationById = new Map(delegations.map(item => [item.id, item]));
  const thread = threadOf(value.thread).filter((message) => {
    if (!message.delegationId || (message.kind !== 'return' && message.kind !== 'report')) return true;
    const delegation = delegationById.get(message.delegationId);
    if (!delegation) return true;
    const endedAt = delegation.finishedAt
      ?? (['done', 'failed', 'cancelled'].includes(delegation.status) ? delegation.createdAt : undefined);
    // Remove mensagens de retorno/relato acrescentadas muito depois do encerramento (artefato de recuperação antiga).
    return !endedAt || message.at - endedAt <= 24 * 60 * 60_000;
  });
  return {
    id: pc,
    pc,
    pcName: clean(value.pcName, 120) || pc,
    name,
    engine,
    modelID,
    ...(engine === 'opencode' && providerID ? { providerID } : {}),
    ...(engine === 'opencode' && value.paidApproved === true ? { paidApproved: true } : {}),
    effort,
    mode: value.mode === 'build' ? 'build' : 'plan',
    directory,
    ref,
    ...(textOf(value.charter, 8_000) ? { charter: textOf(value.charter, 8_000) } : {}),
    thread,
    delegations,
    ...(textOf(value.stateSummary, 12_000) ? { stateSummary: textOf(value.stateSummary, 12_000) } : {}),
    economy: value.economy === true,
    autonomy: value.autonomy === 'auto' ? 'auto' : value.autonomy === 'auto-simple' ? 'auto-simple' : DEFAULT_AUTONOMY,
    unread: Math.max(0, Math.round(num(value.unread, 0))),
    createdAt: num(value.createdAt, Date.now()),
    updatedAt: num(value.updatedAt, Date.now()),
  };
}

export class DirectorStore {
  private directors = new Map<string, DirectorRecord>();
  constructor(private readonly file?: string, private readonly audit?: AuditSink, private readonly complete?: CompletionSink) { this.load(); }

  list(): DirectorRecord[] {
    return [...this.directors.values()].sort((a, b) => a.pcName.localeCompare(b.pcName));
  }
  get(id: string): DirectorRecord | undefined { return this.directors.get(id); }

  create(raw: unknown): { ok: true; director: DirectorRecord } | { ok: false; error: string } {
    const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const director = sanitize(value);
    if (!director) return { ok: false, error: 'Dados do diretor inválidos: informe nome, motor, modelo, nível e pasta técnica.' };
    if (this.directors.has(director.pc)) return { ok: false, error: 'Este computador já tem um diretor.' };
    if (this.directors.size >= MAX_DIRECTORS) return { ok: false, error: 'Limite de diretores atingido.' };
    const now = Date.now();
    director.id = director.pc;
    director.createdAt = now;
    director.updatedAt = now;
    this.directors.set(director.id, director);
    this.persist();
    return { ok: true, director: structuredClone(director) };
  }

  update(id: string, patch: unknown): DirectorRecord | undefined {
    const current = this.directors.get(id);
    if (!current) return undefined;
    const value = patch && typeof patch === 'object' ? patch as Record<string, unknown> : {};
    const pick = <K extends keyof DirectorRecord>(key: K) => (key in value ? value[key as string] : current[key]);
    const merged = sanitize({
      ...current,
      name: pick('name'),
      engine: pick('engine'),
      modelID: pick('modelID'),
      providerID: pick('providerID'),
      paidApproved: 'paidApproved' in value ? value.paidApproved
        : ('engine' in value || 'modelID' in value || 'providerID' in value) ? false : current.paidApproved,
      effort: pick('effort'),
      mode: pick('mode'),
      directory: pick('directory'),
      ref: pick('ref'),
      charter: pick('charter'),
      autonomy: pick('autonomy'),
      economy: pick('economy'),
      stateSummary: pick('stateSummary'),
      pcName: pick('pcName'),
      unread: pick('unread'),
      id,
      thread: current.thread,
      delegations: current.delegations,
    });
    if (!merged) return undefined;
    merged.id = id;
    merged.pc = current.pc;
    merged.createdAt = current.createdAt;
    merged.thread = current.thread;
    merged.delegations = current.delegations;
    merged.updatedAt = Date.now();
    this.directors.set(id, merged);
    this.persist();
    return structuredClone(merged);
  }

  remove(id: string): boolean {
    const ok = this.directors.delete(id);
    if (ok) this.persist();
    return ok;
  }

  append(id: string, message: { role: DirectorRole; text: string; kind?: DirectorMessage['kind']; delegationId?: string; author?: string; trace?: string; notify?: boolean }): DirectorRecord | undefined {
    const director = this.directors.get(id);
    if (!director) return undefined;
    const text = clean(message.text, 20_000);
    if (!text) return structuredClone(director);
    const kind = message.kind === 'report' || message.kind === 'note' || message.kind === 'message' || message.kind === 'return' ? message.kind : undefined;
    const delegationId = clean(message.delegationId, 120) || undefined;
    const trace = typeof message.trace === 'string' && /^[a-zA-Z0-9_-]{1,110}$/.test(message.trace) ? message.trace : undefined;
    const author = clean(message.author, 200) || undefined;
    if (delegationId && (kind === 'return' || kind === 'report') && director.thread.some(m =>
      m.delegationId === delegationId && m.role === message.role && m.kind === kind)) return structuredClone(director);
    const previous = structuredClone(director);
    director.thread.push({
      role: message.role === 'director' ? 'director' : message.role === 'system' ? 'system' : message.role === 'agent' ? 'agent' : 'ceo',
      text,
      at: Date.now(),
      ...(kind ? { kind } : {}),
      ...(delegationId ? { delegationId } : {}),
      ...(trace ? { trace } : {}),
      ...(author ? { author } : {}),
    });
    if (director.thread.length > MAX_THREAD) director.thread.splice(0, director.thread.length - MAX_THREAD);
    if (message.role === 'director' || message.notify) director.unread = Math.min(999, director.unread + 1);
    director.updatedAt = Date.now();
    if (!this.persist()) {
      this.directors.set(id, previous);
      return undefined;
    }
    if (message.role === 'ceo' || (message.role === 'agent' && !delegationId) || (message.role === 'director' && kind === 'return')) {
      this.audit?.({ area: 'director', kind: message.role === 'ceo' ? 'requested' : 'reported',
        reference: delegationId || `${id}:${director.updatedAt}`, trace: message.trace, actor: author || director.name,
        summary: text });
    }
    const failedDelegation = message.role === 'agent' && delegationId
      ? director.delegations.find(item => item.id === delegationId && item.status === 'failed') : undefined;
    if (failedDelegation) this.audit?.({ area: 'director', kind: 'delivered', reference: failedDelegation.id,
      trace: failedDelegation.trace, project: failedDelegation.project, actor: author || failedDelegation.targetName,
      target: director.name, summary: text });
    return structuredClone(director);
  }

  markRead(id: string): DirectorRecord | undefined {
    const director = this.directors.get(id);
    if (!director) return undefined;
    if (director.unread !== 0) {
      director.unread = 0;
      director.updatedAt = Date.now();
      this.persist();
    }
    return structuredClone(director);
  }

  addDelegation(id: string, raw: unknown): { ok: true; director: DirectorRecord; delegation: DirectorDelegation } | { ok: false; error: string } {
    const director = this.directors.get(id);
    if (!director) return { ok: false, error: 'Diretor não encontrado.' };
    const now = Date.now();
    const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const delegation = delegationOf({
      ...value,
      id: clean(value.id, 120) || `dlg_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      createdAt: num(value.createdAt, now),
    });
    if (!delegation) return { ok: false, error: 'Delegação inválida.' };
    if (delegation.handoffAncestors?.some(ancestor => ancestor === id || !this.directors.has(ancestor))) {
      return { ok: false, error: 'Diretor de origem inválido.' };
    }
    if (director.delegations.some((item) => item.id === delegation.id)) return { ok: false, error: 'Delegação repetida.' };
    const normalizeInstruction = (text: string) => text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR');
    if (director.delegations.some((item) =>
      ['proposed', 'queued', 'dispatching', 'sent', 'working'].includes(item.status) &&
      item.targetKind === delegation.targetKind && item.targetKey === delegation.targetKey &&
      item.project === delegation.project &&
      normalizeInstruction(item.instruction) === normalizeInstruction(delegation.instruction))) {
      return { ok: false, error: 'Esta tarefa já está pendente ou em andamento para o agente.' };
    }
    if (director.delegations.length >= MAX_DELEGATIONS) {
      const expired = director.delegations.findIndex(d => ['failed', 'cancelled', 'done'].includes(d.status));
      if (expired < 0) return { ok: false, error: 'Fila de delegações cheia.' };
      director.delegations.splice(expired, 1);
    }
    director.delegations.push(delegation);
    if (director.delegations.length > MAX_DELEGATIONS) director.delegations.splice(0, director.delegations.length - MAX_DELEGATIONS);
    director.updatedAt = now;
    this.persist();
    this.audit?.({ area: 'director', kind: 'requested', reference: delegation.id, trace: delegation.trace, project: delegation.project,
      actor: director.name, target: delegation.targetName, summary: delegation.instruction });
    return { ok: true, director: structuredClone(director), delegation: structuredClone(delegation) };
  }

  updateDelegation(id: string, delegationId: string, patch: unknown, options?: { forwardAuditHandled?: boolean; allowRepair?: boolean }): DirectorRecord | undefined {
    const director = this.directors.get(id);
    if (!director) return undefined;
    const index = director.delegations.findIndex((item) => item.id === delegationId);
    if (index < 0) return undefined;
    const value = patch && typeof patch === 'object' ? patch as Record<string, unknown> : {};
    const current = director.delegations[index];
    // Reserva atômica por sessão/alvo, inclusive entre abas. Nunca reabrir um turno encerrado.
    // proposed -> dispatching (reserva antes do HTTP) e proposed -> sent (compatibilidade) usam a mesma trava.
    if (value.status === 'dispatching' || (value.status === 'sent' && current.status === 'proposed')) {
      if (current.status !== 'proposed' && !(current.status === 'queued' && value.status === 'dispatching')) return undefined;
      if (!current.auto && value.manualDispatch !== true) return undefined;
      const session = value.sessionId || current.sessionId;
      const task = value.taskId || current.taskId;
      const blocked = director.delegations.some((d, i) =>
        i !== index && d.targetKind === current.targetKind &&
        (d.targetKey === current.targetKey || (session && d.sessionId === session) || (task && d.taskId === task)) &&
        (d.status === 'sent' || d.status === 'working' || d.status === 'dispatching' || (i < index && d.status === 'proposed' && d.auto)));
      if (blocked) return undefined;
    }
    if (value.status === 'sent' && current.status !== 'proposed' && current.status !== 'dispatching') return undefined;
    if (value.status === 'proposed' && current.status !== 'proposed' && current.status !== 'dispatching') return undefined;
    if (value.status === 'queued' && typeof value.resumeAt !== 'number') return undefined;
    const repairing = options?.allowRepair === true && current.status === 'failed' && (value.status === 'done' || value.status === 'working');
    if (value.status && ['done', 'failed', 'cancelled'].includes(current.status) && !repairing) return undefined;
    if (value.status === 'done' && !textOf(value.result, 80_000)) return undefined;
    if (value.status === 'working' && current.status !== 'sent' && current.status !== 'dispatching' && !repairing) return undefined;
    const nextStatus = typeof value.status === 'string' ? value.status : current.status;
    const merged = delegationOf({
      ...current, ...value, id: current.id, createdAt: current.createdAt, chainId: current.chainId,
      ...(nextStatus !== 'proposed' ? { waitingFor: '' } : {}),
    });
    if (!merged) return undefined;
    director.delegations[index] = merged;
    if (merged.status !== current.status) {
      const kinds: Record<string, AuditKind | undefined> = { sent: 'forwarded', working: 'started', done: 'reported', failed: 'failed', cancelled: 'cancelled' };
      const kind = kinds[merged.status];
      // O runner registra o encaminhamento entre diretores uma única vez, após reservar a tarefa.
      if (kind && !(kind === 'forwarded' && options?.forwardAuditHandled)) this.audit?.({ area: 'director', kind, reference: merged.id, trace: merged.trace, project: merged.project,
        actor: director.name, target: merged.targetName, summary: kind === 'reported' || kind === 'failed' ? merged.result : undefined,
        reason: kind === 'failed' ? merged.error || 'delegation-failed' : undefined });
      const notice = merged.status === 'sent' ? 'Encaminhando para ' + merged.targetName + '. Aguardando confirmação.'
        : merged.status === 'working' ? merged.targetName + ' está em execução. Aguardando resposta.'
        : merged.status === 'queued' ? merged.targetName + ' está sem cota do motor. O pedido ficou na fila e será enviado às '
          + quotaTimeLabel(merged.resumeAt ?? Date.now()) + '. Para desistir, cancele a delegação.'
        : merged.status === 'cancelled' ? 'Delegação para ' + merged.targetName + ' cancelada.' : '';
      if (notice) this.append(id, { role: 'system', kind: 'note', delegationId: 'progress:' + merged.id + ':' + merged.status,
        trace: merged.trace, text: notice });
    }
    if (merged.status === 'done' && current.status !== 'done' && merged.result) {
      // O diretor precisa receber o retorno integral (até o limite do thread); o resumo curto fica só para cartões/estado.
      const returned = this.append(id, { role: 'agent', kind: 'return', author: merged.targetName, delegationId: merged.id, trace: merged.trace,
        text: (merged.result || merged.summary || '').slice(0, 18_000) });
      if (returned) this.audit?.({ area: 'director', kind: 'delivered', reference: merged.id, trace: merged.trace,
        project: merged.project, actor: merged.targetName, target: director.name, summary: merged.summary || merged.result });
      // O retorno do agente já está visível na conversa do diretor de origem.
      // Isso confirma entrega ao usuário, sem atribuir uma resposta ao diretor.
      if (returned && !merged.handoffAncestors?.length) this.audit?.({ area: 'director', kind: 'delivered',
        reference: merged.id, trace: merged.trace, project: merged.project, actor: merged.targetName, target: 'CEO', summary: merged.summary || merged.result });
      if (returned) this.complete?.(merged.invocationId ? 'specialist:' + merged.invocationId
        : merged.taskId ? 'worker:' + merged.taskId : 'director:' + merged.id);
      for (const [ancestorIndex, ancestor] of (merged.handoffAncestors ?? []).entries()) {
        const recipient = this.directors.get(ancestor);
        const ref = 'handoff-result:' + merged.id;
        if (returned && recipient && !recipient.thread.some(m => m.delegationId === ref)) {
          const saved = this.append(ancestor, { role: 'director', kind: 'return', author: director.name, delegationId: ref, trace: merged.trace,
            text: 'Retorno de ' + merged.targetName + ' via ' + director.name + '\n' + (merged.result || merged.summary || '').slice(0, 18_000) });
          if (saved) this.audit?.({ area: 'director', kind: 'delivered', reference: merged.id, trace: merged.trace,
            project: merged.project, actor: director.name, target: ancestorIndex === 0 ? 'CEO' : recipient.name,
            summary: merged.summary || merged.result });
        }
      }
    }
    if (merged.status === 'failed' && current.status !== 'failed') {
      this.append(id, { role: 'system', kind: 'note', delegationId: 'failure:' + merged.id,
        text: 'Falha na delegação para ' + merged.targetName + ': ' + (merged.error || 'Resultado não confirmado.') });
    }
    director.updatedAt = Date.now();
    this.persist();
    return structuredClone(director);
  }

  private load(): void {
    if (!this.file) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '')) as { directors?: unknown[] };
      for (const raw of parsed.directors ?? []) {
        const director = sanitize(raw);
        if (director) this.directors.set(director.id, director);
      }
    } catch { /* arquivo novo */ }
  }

  private persist(): boolean {
    if (!this.file) return true;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify({ version: DIRECTORS_FILE_VERSION, directors: this.list() }), 'utf8');
      renameSync(temp, this.file);
      return true;
    } catch { return false; }
  }
}
import type { CompletionSink } from '../notifications/completion-sound';
import type { AuditSink, AuditKind } from '../audit/journal';
