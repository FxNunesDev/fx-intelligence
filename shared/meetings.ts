// Sala de Reunião do FX Intelligence: tipos, limites, custo e parser do protocolo de fala.
// Sem chamadas externas: o servidor é a fonte de verdade da autorização, do custo e do estado.
import { modelPriceState, type ModelPriceState } from './model-normalize';

export const MEETING_FILE_VERSION = 1;
export const MEETING_MAX_MEETINGS = 200;
export const MEETING_MAX_MESSAGES = 2_000;
export const MEETING_MAX_MESSAGE_CHARS = 8_000;

export const MEETING_LIMITS_DEFAULT = {
  maxParticipants: 6,
  maxRounds: 3,
  speechTimeoutMs: 90_000,
  maxDurationMs: 10 * 60_000,
  maxSpeechChars: 4_000,
  maxContextChars: 2_500,
  maxParallel: 1 as const,
};

export const MEETING_LIMITS_HARD = {
  maxParticipants: 8,
  maxRounds: 6,
  speechTimeoutMs: 180_000,
  maxDurationMs: 30 * 60_000,
  maxSpeechChars: 6_000,
  maxContextChars: 4_000,
  maxParallel: 1 as const,
};

export type MeetingStatus =
  | 'draft' | 'ready' | 'running' | 'paused' | 'awaiting-approval'
  | 'closing' | 'closed' | 'cancelled' | 'failed';

export type MeetingPhase = 'opening' | 'round' | 'rebuttal' | 'closing' | 'done';
export type MeetingCostPolicy = 'free-only' | 'paid-approval' | 'codex-plan';
export type MeetingCostKind = 'free' | 'paid' | 'codex-plan' | 'unknown';
export type ParticipantKind = 'director' | 'specialist';
export type ParticipantRole = 'moderator' | 'participant' | 'observer';
export type MeetingClosingReason = 'criteria-met' | 'max-rounds' | 'timeout' | 'budget' | 'user-stopped' | 'error';

export interface MeetingParticipant {
  id: string;
  kind: ParticipantKind;
  refId: string;
  name: string;
  pc: string;
  pcName: string;
  role: ParticipantRole;
  project: string;
  engine: 'codex' | 'opencode';
  modelID: string;
  providerID?: string;
  effort: string;
  costPolicy: MeetingCostPolicy;
  costKind: MeetingCostKind;
  modelPrice?: ModelPriceState;
  costEstimate?: { input?: number; output?: number };
  paidApproved?: boolean;
  codexPlanApproved?: boolean;
  approvalId?: string;
  status: 'ready' | 'unavailable' | 'busy' | 'speaking' | 'cancelling' | 'spoke' | 'timeout' | 'cancelled' | 'error' | 'skipped';
  targetKind?: 'local-codex' | 'local-opencode' | 'fx';
  targetKey?: string;
  workerId?: string;
  taskId?: string;
  sessionId?: string;
  threadId?: string;
  ephemeral: boolean;
  /** true até a promise real de execução do runtime terminar (inclusive após cancelamento/timeout). */
  executionPending?: boolean;
  cancelRequestedAt?: number;
  cancelFailed?: boolean;
  cancelError?: string;
  interruptSupported?: boolean;
  terminationConfirmed?: boolean;
  timedOutAt?: number;
  lateResultIgnored?: boolean;
  pendingReason?: string;
  cost?: number;
  tokensIn?: number;
  tokensOut?: number;
  costReported?: boolean;
  closedAt?: number;
}

export interface MeetingAgenda {
  objective: string;
  topics: string[];
  successCriteria: string[];
  constraints: string[];
  requiredOutputs: Array<'propostas' | 'divergencias' | 'decisoes' | 'tarefas'>;
}

export interface MeetingLimits {
  maxRounds: number;
  speechTimeoutMs: number;
  maxDurationMs: number;
  maxParticipants: number;
  maxSpeechChars: number;
  maxContextChars: number;
  maxCostUsd?: number;
  maxTokensIn?: number;
  maxTokensOut?: number;
  maxParallel: 1;
}

export interface MeetingMessage {
  id: string;
  meetingId: string;
  round: number;
  phase: MeetingPhase;
  participantId?: string;
  role: 'system' | 'chair' | 'moderator' | 'participant';
  kind: 'agenda' | 'context' | 'opening' | 'argument' | 'rebuttal' | 'question'
      | 'answer' | 'summary' | 'system' | 'human';
  text: string;
  at: number;
  modelID?: string;
  costKind?: MeetingCostKind;
  cost?: number;
  tokensIn?: number;
  tokensOut?: number;
  citations?: string[];
  parse?: 'structured' | 'fallback';
}

export interface MeetingProposal {
  id: string;
  round: number;
  authorParticipantId: string;
  title: string;
  text: string;
  rationale?: string;
  status: 'open' | 'accepted' | 'rejected' | 'deferred' | 'merged';
  decidedBy?: 'human';
  decidedAt?: number;
  advisoryVotes?: Array<{ participantId: string; vote: 'sim' | 'nao' | 'abstencao' }>;
}

export interface MeetingDivergence {
  id: string;
  round: number;
  topic: string;
  severity: 'baixa' | 'media' | 'alta';
  positions: Array<{ participantId: string; text: string }>;
  resolution?: string;
  resolvedBy?: 'human';
  resolvedAt?: number;
}

export interface MeetingDecision {
  id: string;
  title: string;
  text: string;
  rationale?: string;
  proposalIds?: string[];
  citations?: string[];
  status: 'proposed' | 'approved' | 'rejected';
  requiresHumanApproval: boolean;
  approvedBy?: string;
  approvedAt?: number;
}

export interface MeetingAction {
  id: string;
  decisionId?: string;
  title: string;
  description: string;
  ownerDirectorId: string;
  pc: string;
  project: string;
  mode: 'plan' | 'build';
  priority: 'low' | 'medium' | 'high';
  requiresAuthorization: boolean;
  status: 'proposed' | 'approved' | 'handed-off' | 'accepted' | 'done' | 'cancelled';
  approvalId?: string;
  directorMessageRef?: string;
  delegationId?: string;
  createdAt: number;
  handedOffAt?: number;
}

export interface MeetingApproval {
  id: string;
  meetingId: string;
  kind: 'paid-model' | 'codex-plan' | 'action' | 'external-write' | 'scope';
  subject: string;
  details: string;
  status: 'pending' | 'approved' | 'denied' | 'expired';
  requestedAt: number;
  decidedAt?: number;
  decidedBy?: string;
}

export interface MeetingCostSummary {
  currency?: string;
  totalCost?: number;
  tokensIn?: number;
  tokensOut?: number;
  byParticipant: Array<{ participantId: string; cost?: number; tokensIn?: number; tokensOut?: number }>;
  source: 'reported' | 'partial' | 'not-informed';
}

export interface MeetingContextRequest {
  project: string;
  computer: string;
  query?: string;
}

export interface MeetingContextSnapshot {
  available: boolean;
  reason?: string;
  citations: Array<{ path: string; project?: string; computer?: string }>;
  text: string;
  truncated: boolean;
}

export interface MeetingSummary {
  text: string;
  decisions: string[];
  nextSteps: string[];
  closingReason: MeetingClosingReason;
}

export interface MeetingRecord {
  version: typeof MEETING_FILE_VERSION;
  id: string;
  title: string;
  createdBy: 'human' | 'director';
  /** Pautas de produto novo podem existir antes de um projeto no catálogo. */
  discussionKind?: 'new-product' | 'existing-project';
  requestedByDirectorId?: string;
  /** Vínculo opcional com o Cadastro Central de Projetos. */
  projectId?: string;
  projectName?: string;
  projectPath?: string;
  locationId?: string;
  computerId?: string;
  /** Fluxo usado na associação com o projeto: catálogo integrado ou legado/manual. */
  integrationMode?: 'catalog' | 'legacy';
  createdAt: number;
  updatedAt: number;
  status: MeetingStatus;
  phase: MeetingPhase;
  currentRound: number;
  startedAt?: number;
  pausedAt?: number;
  finishedAt?: number;
  closedAt?: number;
  archivedAt?: number;
  error?: string;
  /** true enquanto houver execução de fala pendente em algum participante. */
  executionPending?: boolean;
  pendingReason?: string;
  closingRequestedAt?: number;
  closingReason?: MeetingClosingReason;
  agenda: MeetingAgenda;
  limits: MeetingLimits;
  costPolicy: MeetingCostPolicy;
  participants: MeetingParticipant[];
  contextRequests: MeetingContextRequest[];
  contextSnapshot?: MeetingContextSnapshot;
  messages: MeetingMessage[];
  proposals: MeetingProposal[];
  divergences: MeetingDivergence[];
  decisions: MeetingDecision[];
  actions: MeetingAction[];
  approvals: MeetingApproval[];
  cost: MeetingCostSummary;
  summary?: MeetingSummary;
}

export interface MeetingListItem {
  id: string;
  title: string;
  status: MeetingStatus;
  createdBy: 'human' | 'director';
  projectId?: string;
  projectName?: string;
  integrationMode?: 'catalog' | 'legacy';
  createdAt: number;
  updatedAt: number;
  startedAt?: number;
  closedAt?: number;
  archivedAt?: number;
  participantCount: number;
  roundCount: number;
  proposalCount: number;
  decisionCount: number;
  actionCount: number;
  pendingApprovals: number;
  closingReason?: MeetingClosingReason;
}

export interface MeetingStructuredTurn {
  fala: string;
  propostas: Array<{ titulo: string; texto: string; justificativa?: string }>;
  divergencias: Array<{ topico: string; posicao: string; severidade: 'baixa' | 'media' | 'alta' }>;
  evidencias: string[];
  decisoes: Array<{ titulo: string; texto: string; justificativa?: string }>;
  tarefas: Array<{
    titulo: string;
    descricao: string;
    diretorId?: string;
    diretor?: string;
    pc?: string;
    projeto?: string;
    modo?: 'plan' | 'build';
    prioridade?: 'low' | 'medium' | 'high';
    requerAutorizacao?: boolean;
    decisaoTitulo?: string;
  }>;
  voto?: { propostaRef?: string; valor: 'sim' | 'nao' | 'abstencao' };
}

export interface ParsedMeetingTurn {
  text: string;
  parse: 'structured' | 'fallback';
  structured: MeetingStructuredTurn;
}

export interface MeetingRequestDraft {
  title: string;
  objective: string;
  topics: string[];
  successCriteria: string[];
  participants: Array<{ kind?: ParticipantKind; refId?: string; name?: string; pc?: string; project?: string }>;
}

export interface ParsedMeetingRequest {
  rest: string;
  request?: MeetingRequestDraft;
}

export const MEETING_ACTIVE_STATUSES: readonly MeetingStatus[] = ['running', 'paused', 'awaiting-approval', 'closing'];
export const MEETING_TERMINAL_STATUSES: readonly MeetingStatus[] = ['closed', 'cancelled', 'failed'];
export const MEETING_COST_POLICIES: readonly MeetingCostPolicy[] = ['free-only', 'paid-approval', 'codex-plan'];
export const MEETING_REQUIRED_OUTPUTS = ['propostas', 'divergencias', 'decisoes', 'tarefas'] as const;

export function isMeetingActive(status: MeetingStatus): boolean {
  return MEETING_ACTIVE_STATUSES.includes(status);
}

export function isMeetingTerminal(status: MeetingStatus): boolean {
  return MEETING_TERMINAL_STATUSES.includes(status);
}

/** Execução ainda pendente (inclusive após cancelamento/timeout): mantém o alvo bloqueado. */
export function isMeetingExecutionPending(meeting: Pick<MeetingRecord, 'executionPending' | 'participants'>): boolean {
  return meeting.executionPending === true || meeting.participants.some((p) => p.executionPending === true);
}

function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : Number.NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function optionalPositive(value: unknown, max: number): number | undefined {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : Number.NaN;
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.max(0, Math.min(n, max));
}

function textList(value: unknown, maxItems: number, maxLen: number): string[] {
  const raw = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/\r?\n/)
      : [];
  const out: string[] = [];
  for (const item of raw) {
    const text = clean(typeof item === 'string' ? item : '', maxLen).replace(/^[-*]\s+/, '').trim();
    if (text) out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function normalizeCostPolicy(value: unknown): MeetingCostPolicy {
  return value === 'paid-approval' || value === 'codex-plan' || value === 'free-only' ? value : 'free-only';
}

export function validateMeetingAgenda(raw: unknown): { ok: true; agenda: MeetingAgenda } | { ok: false; error: string } {
  const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const objective = clean(value.objective, 4_000);
  if (!objective) return { ok: false, error: 'Informe o objetivo da reunião.' };
  const topics = textList(value.topics, 20, 500);
  if (!topics.length) return { ok: false, error: 'Informe pelo menos um tópico na pauta.' };
  const successCriteria = textList(value.successCriteria, 20, 500);
  const constraints = textList(value.constraints, 20, 500);
  const outputsRaw = Array.isArray(value.requiredOutputs) ? value.requiredOutputs : [];
  const requiredOutputs = outputsRaw.flatMap((item) => (
    typeof item === 'string' && (MEETING_REQUIRED_OUTPUTS as readonly string[]).includes(item)
      ? [item as MeetingAgenda['requiredOutputs'][number]] : []
  ));
  const uniqueOutputs = [...new Set(requiredOutputs)];
  return {
    ok: true,
    agenda: {
      objective,
      topics,
      successCriteria,
      constraints,
      requiredOutputs: uniqueOutputs.length ? uniqueOutputs : ['propostas'],
    },
  };
}

export function validateMeetingLimits(raw: unknown): { ok: true; limits: MeetingLimits } | { ok: false; error: string } {
  const value = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const pickInt = (key: 'maxParticipants' | 'maxRounds' | 'speechTimeoutMs' | 'maxDurationMs' | 'maxSpeechChars' | 'maxContextChars', label: string): number | { error: string } => {
    const input = value[key];
    if (input === undefined || input === null || input === '') return MEETING_LIMITS_DEFAULT[key];
    if (typeof input !== 'number' || !Number.isFinite(input) || Math.trunc(input) < 1) return { error: `Limite inválido: ${label}.` };
    const n = Math.trunc(input);
    if (n > MEETING_LIMITS_HARD[key]) return { error: `Limite acima do teto permitido: ${label} (máximo ${MEETING_LIMITS_HARD[key]}).` };
    return n;
  };
  const maxParticipants = pickInt('maxParticipants', 'participantes');
  if (typeof maxParticipants !== 'number') return { ok: false, error: maxParticipants.error };
  const maxRounds = pickInt('maxRounds', 'rodadas');
  if (typeof maxRounds !== 'number') return { ok: false, error: maxRounds.error };
  const speechTimeoutMs = pickInt('speechTimeoutMs', 'timeout por fala');
  if (typeof speechTimeoutMs !== 'number') return { ok: false, error: speechTimeoutMs.error };
  const maxDurationMs = pickInt('maxDurationMs', 'duração');
  if (typeof maxDurationMs !== 'number') return { ok: false, error: maxDurationMs.error };
  const maxSpeechChars = pickInt('maxSpeechChars', 'caracteres por fala');
  if (typeof maxSpeechChars !== 'number') return { ok: false, error: maxSpeechChars.error };
  const maxContextChars = pickInt('maxContextChars', 'contexto');
  if (typeof maxContextChars !== 'number') return { ok: false, error: maxContextChars.error };
  const maxCostUsd = optionalPositive(value.maxCostUsd, 1_000);
  const maxTokensIn = optionalPositive(value.maxTokensIn, 10_000_000);
  const maxTokensOut = optionalPositive(value.maxTokensOut, 10_000_000);
  return {
    ok: true,
    limits: {
      maxParticipants,
      maxRounds,
      speechTimeoutMs,
      maxDurationMs,
      maxSpeechChars,
      maxContextChars,
      maxParallel: 1,
      ...(maxCostUsd !== undefined ? { maxCostUsd } : {}),
      ...(maxTokensIn !== undefined ? { maxTokensIn } : {}),
      ...(maxTokensOut !== undefined ? { maxTokensOut } : {}),
    },
  };
}

export function normalizeStoredLimits(raw: unknown): MeetingLimits {
  const result = validateMeetingLimits(raw);
  if (result.ok) return result.limits;
  // Dados antigos/corrompidos: cai no padrão seguro.
  return {
    maxParticipants: MEETING_LIMITS_DEFAULT.maxParticipants,
    maxRounds: MEETING_LIMITS_DEFAULT.maxRounds,
    speechTimeoutMs: MEETING_LIMITS_DEFAULT.speechTimeoutMs,
    maxDurationMs: MEETING_LIMITS_DEFAULT.maxDurationMs,
    maxSpeechChars: MEETING_LIMITS_DEFAULT.maxSpeechChars,
    maxContextChars: MEETING_LIMITS_DEFAULT.maxContextChars,
    maxParallel: 1,
  };
}

export function resolveCatalogPrice(model: { price?: string; free?: boolean; cost?: unknown } | undefined): ModelPriceState {
  if (!model) return 'unknown';
  if (model.price === 'free' || model.price === 'paid' || model.price === 'unknown') return model.price;
  return modelPriceState({ ...(model.cost !== undefined ? { cost: model.cost } : {}), ...(typeof model.free === 'boolean' ? { free: model.free } : {}) });
}

/** Custo da fala: gratuito confirmado, pago confirmado, Codex do plano ou desconhecido. */
export function meetingCostKindFor(engine: 'codex' | 'opencode', price: ModelPriceState | undefined): MeetingCostKind {
  if (engine === 'codex') return 'codex-plan';
  if (price === 'free') return 'free';
  if (price === 'paid') return 'paid';
  return 'unknown';
}

export function meetingCostKindLabel(kind: MeetingCostKind): string {
  switch (kind) {
    case 'free': return 'gratuito confirmado';
    case 'paid': return 'pago';
    case 'codex-plan': return 'Codex do plano';
    default: return 'preço desconhecido';
  }
}

export function emptyCostSummary(): MeetingCostSummary {
  return { byParticipant: [], source: 'not-informed' };
}

export function computeMeetingCost(participants: readonly MeetingParticipant[]): MeetingCostSummary {
  const byParticipant: MeetingCostSummary['byParticipant'] = [];
  let totalCost: number | undefined;
  let tokensIn: number | undefined;
  let tokensOut: number | undefined;
  let reported = 0;
  let unreported = 0;
  for (const p of participants) {
    const entry: MeetingCostSummary['byParticipant'][number] = { participantId: p.id };
    if (typeof p.cost === 'number' && Number.isFinite(p.cost)) {
      entry.cost = p.cost;
      totalCost = (totalCost ?? 0) + p.cost;
    }
    if (typeof p.tokensIn === 'number' && Number.isFinite(p.tokensIn)) {
      entry.tokensIn = p.tokensIn;
      tokensIn = (tokensIn ?? 0) + p.tokensIn;
    }
    if (typeof p.tokensOut === 'number' && Number.isFinite(p.tokensOut)) {
      entry.tokensOut = p.tokensOut;
      tokensOut = (tokensOut ?? 0) + p.tokensOut;
    }
    if (p.status === 'spoke' || p.status === 'timeout' || p.status === 'error' || p.status === 'cancelled') {
      if (entry.cost !== undefined || entry.tokensIn !== undefined || entry.tokensOut !== undefined || p.costReported === true) reported += 1;
      else unreported += 1;
    }
    if (entry.cost !== undefined || entry.tokensIn !== undefined || entry.tokensOut !== undefined) byParticipant.push(entry);
  }
  return {
    ...(totalCost !== undefined ? { totalCost } : {}),
    ...(tokensIn !== undefined ? { tokensIn } : {}),
    ...(tokensOut !== undefined ? { tokensOut } : {}),
    byParticipant,
    source: reported === 0 ? 'not-informed' : unreported > 0 ? 'partial' : 'reported',
  };
}

function extractFenced(raw: string, tags: readonly string[]): { body: string; rest: string } | undefined {
  for (const tag of tags) {
    const re = new RegExp('```' + tag + '\\s*\\n?([\\s\\S]*?)```', 'i');
    const match = re.exec(raw);
    if (match) {
      return { body: match[1].trim(), rest: `${raw.slice(0, match.index)}${raw.slice(match.index + match[0].length)}`.trim() };
    }
  }
  return undefined;
}

/** Extrai bloco `reuniao` de uma fala ou rascunho de reunião proposto por diretor. */
export function extractMeetingBlock(raw: string): { body: string; rest: string } | undefined {
  return extractFenced(String(raw ?? '').replace(/\r\n/g, '\n'), ['reuniao']);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function cleanEvidence(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  const out: string[] = [];
  for (const item of raw) {
    const text = clean(item, 300);
    if (!text) continue;
    // Evidências não podem ser caminhos absolutos/UNC; citam caminhos relativos ou referências curtas.
    if (/^[\\/]{2}/.test(text) || /^[A-Za-z]:[\\/]/.test(text) || text.startsWith('/')) continue;
    out.push(text);
    if (out.length >= 20) break;
  }
  return [...new Set(out)];
}

function normalizeTurnBranch(value: unknown): MeetingStructuredTurn {
  const valueObj = asRecord(value) ?? {};
  const propostas = (Array.isArray(valueObj.propostas) ? valueObj.propostas : []).flatMap((item) => {
    if (typeof item === 'string') {
      const texto = clean(item, 4_000);
      return texto ? [{ titulo: texto.slice(0, 120), texto }] : [];
    }
    const obj = asRecord(item);
    if (!obj) return [];
    const titulo = clean(obj.titulo ?? obj.title, 200);
    const texto = clean(obj.texto ?? obj.text, 4_000);
    if (!titulo && !texto) return [];
    const justificativa = clean(obj.justificativa ?? obj.rationale, 2_000);
    return [{ titulo: titulo || texto.slice(0, 120), texto: texto || titulo, ...(justificativa ? { justificativa } : {}) }];
  }).slice(0, 20);

  const divergencias = (Array.isArray(valueObj.divergencias) ? valueObj.divergencias : []).flatMap((item) => {
    if (typeof item === 'string') {
      const posicao = clean(item, 3_000);
      return posicao ? [{ topico: 'Geral', posicao, severidade: 'media' as const }] : [];
    }
    const obj = asRecord(item);
    if (!obj) return [];
    const topico = clean(obj.topico ?? obj.topic, 200) || 'Geral';
    const posicao = clean(obj.posicao ?? obj.position ?? obj.texto, 3_000);
    if (!posicao) return [];
    const sev = obj.severidade ?? obj.severity;
    const severidade: 'baixa' | 'media' | 'alta' = sev === 'baixa' || sev === 'alta' ? sev : 'media';
    return [{ topico, posicao, severidade }];
  }).slice(0, 20);

  const decisoes = (Array.isArray(valueObj.decisoes) ? valueObj.decisoes : []).flatMap((item) => {
    if (typeof item === 'string') {
      const texto = clean(item, 4_000);
      return texto ? [{ titulo: texto.slice(0, 160), texto }] : [];
    }
    const obj = asRecord(item);
    if (!obj) return [];
    const titulo = clean(obj.titulo ?? obj.title, 200);
    const texto = clean(obj.texto ?? obj.text, 4_000);
    if (!titulo && !texto) return [];
    const justificativa = clean(obj.justificativa ?? obj.rationale, 2_000);
    return [{ titulo: titulo || texto.slice(0, 160), texto: texto || titulo, ...(justificativa ? { justificativa } : {}) }];
  }).slice(0, 10);

  const tarefas = (Array.isArray(valueObj.tarefas) ? valueObj.tarefas : []).flatMap((item) => {
    if (typeof item === 'string') {
      const descricao = clean(item, 2_000);
      return descricao ? [{ titulo: descricao.slice(0, 160), descricao }] : [];
    }
    const obj = asRecord(item);
    if (!obj) return [];
    const titulo = clean(obj.titulo ?? obj.title, 200);
    const descricao = clean(obj.descricao ?? obj.description ?? obj.texto, 2_000);
    if (!titulo && !descricao) return [];
    const diretorId = clean(obj.diretorId ?? obj.directorId, 120) || undefined;
    const diretor = clean(obj.diretor ?? obj.director, 200) || undefined;
    const pc = clean(obj.pc, 120) || undefined;
    const projeto = clean(obj.projeto ?? obj.project, 2_000) || undefined;
    const rawMode = obj.modo ?? obj.mode;
    const modo = rawMode === 'build' ? 'build' as const : 'plan' as const;
    const pr = obj.prioridade ?? obj.priority;
    const prioridade = pr === 'low' || pr === 'high' ? pr : 'medium' as 'low' | 'medium' | 'high';
    const decisaoTitulo = clean(obj.decisaoTitulo ?? obj.decisaotitulo, 200) || undefined;
    return [{
      titulo: titulo || descricao.slice(0, 160),
      descricao: descricao || titulo,
      ...(diretorId ? { diretorId } : {}),
      ...(diretor ? { diretor } : {}),
      ...(pc ? { pc } : {}),
      ...(projeto ? { projeto } : {}),
      modo,
      prioridade,
      ...(typeof obj.requerAutorizacao === 'boolean' ? { requerAutorizacao: obj.requerAutorizacao } : {}),
      ...(decisaoTitulo ? { decisaoTitulo } : {}),
    }];
  }).slice(0, 10);

  let voto: MeetingStructuredTurn['voto'];
  const rawVote = valueObj.voto ?? valueObj.vote;
  if (typeof rawVote === 'string' && ['sim', 'nao', 'abstencao'].includes(rawVote)) {
    voto = { valor: rawVote as 'sim' | 'nao' | 'abstencao' };
  } else if (asRecord(rawVote)) {
    const obj = rawVote as Record<string, unknown>;
    const valor = obj.valor ?? obj.value;
    if (valor === 'sim' || valor === 'nao' || valor === 'abstencao') {
      const propostaRef = clean(obj.propostaRef ?? obj.proposalRef, 160);
      voto = { ...(propostaRef ? { propostaRef } : {}), valor };
    }
  }

  return {
    fala: clean(valueObj.fala ?? valueObj.texto ?? valueObj.text, 6_000),
    propostas,
    divergencias,
    evidencias: cleanEvidence(valueObj.evidencias ?? valueObj.evidence),
    decisoes,
    tarefas,
    ...(voto ? { voto } : {}),
  };
}

/** Faz parse da fala estruturada; saída inválida cai em texto puro (fallback), nunca lança. */
export function parseMeetingTurn(raw: string): ParsedMeetingTurn {
  const text = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  const block = extractMeetingBlock(text);
  let candidate: unknown;
  let rest = text;
  if (block) {
    rest = block.rest;
    try { candidate = JSON.parse(block.body); } catch { candidate = undefined; }
  } else if (/^\{[\s\S]*\}$/.test(text)) {
    try { candidate = JSON.parse(text); } catch { candidate = undefined; }
  }
  const obj = asRecord(candidate);
  if (!obj) {
    const fallback = normalizeTurnBranch({ fala: rest || text });
    return { text: text.slice(0, MEETING_MAX_MESSAGE_CHARS), parse: 'fallback', structured: fallback };
  }
  const structured = normalizeTurnBranch(obj);
  if (!structured.fala) structured.fala = clean(rest, 6_000) || structured.propostas[0]?.texto || structured.propostas[0]?.titulo || '(sem fala)';
  return { text: rest.slice(0, MEETING_MAX_MESSAGE_CHARS), parse: 'structured', structured };
}

/** Extrai o pedido de reunião proposto por um diretor (` ```reuniao {...} ``` `). */
export function parseMeetingRequestBlock(raw: string): ParsedMeetingRequest {
  const text = String(raw ?? '').replace(/\r\n/g, '\n');
  const block = extractMeetingBlock(text);
  if (!block) return { rest: text.trim() };
  let parsed: unknown;
  try { parsed = JSON.parse(block.body); } catch { return { rest: text.trim() }; }
  const obj = asRecord(parsed);
  if (!obj) return { rest: text.trim() };
  const title = clean(obj.titulo ?? obj.title, 200);
  const objective = clean(obj.objetivo ?? obj.objective, 4_000);
  if (!title || !objective) return { rest: text.trim() };
  const topics = textList(obj.pauta ?? obj.topics, 20, 500);
  const successCriteria = textList(obj.criterios ?? obj.successCriteria, 20, 500);
  const rawParticipants = Array.isArray(obj.participantes ?? obj.participants) ? (obj.participantes ?? obj.participants) as unknown[] : [];
  const participants = rawParticipants.flatMap((item): MeetingRequestDraft['participants'] => {
    if (typeof item === 'string') {
      const name = clean(item, 200);
      return name ? [{ name }] : [];
    }
    const p = asRecord(item);
    if (!p) return [];
    const name = clean(p.nome ?? p.name, 200) || undefined;
    const refId = clean(p.refId ?? p.id, 120) || undefined;
    const pc = clean(p.pc ?? p.computer, 120) || undefined;
    const project = clean(p.projeto ?? p.project, 2_000) || undefined;
    const kind = p.kind === 'director' || p.kind === 'specialist' ? p.kind : undefined;
    if (!name && !refId && !pc) return [];
    return [{ ...(kind ? { kind } : {}), ...(refId ? { refId } : {}), ...(name ? { name } : {}), ...(pc ? { pc } : {}), ...(project ? { project } : {}) }];
  }).slice(0, 8);
  return {
    rest: block.rest,
    request: {
      title,
      objective,
      topics: topics.length ? topics : [objective.slice(0, 200)],
      successCriteria,
      participants,
    },
  };
}

/** Ata determinística: sempre montada sem LLM a partir do estado persistido. */
export function buildMeetingSummary(meeting: Pick<MeetingRecord, 'title' | 'status' | 'agenda' | 'participants' | 'proposals' | 'divergences' | 'decisions' | 'actions' | 'cost' | 'summary' | 'contextSnapshot'> & { closingReason?: MeetingClosingReason }): MeetingSummary {
  const closingReason = meeting.closingReason ?? meeting.summary?.closingReason ?? 'criteria-met';
  const participantName = (id: string) => meeting.participants.find((p) => p.id === id)?.name ?? id;
  const lines: string[] = [];
  lines.push(`# Reunião: ${meeting.title}`);
  lines.push(`Status: ${meeting.status} (${closingReason})`);
  lines.push(`Objetivo: ${meeting.agenda.objective}`);
  if (meeting.agenda.topics.length) lines.push(`Pauta: ${meeting.agenda.topics.join(' | ')}`);
  if (meeting.agenda.successCriteria.length) lines.push(`Critérios de encerramento: ${meeting.agenda.successCriteria.join(' | ')}`);
  lines.push('Participantes:');
  for (const p of meeting.participants) {
    const cost = typeof p.cost === 'number' ? `, US$ ${p.cost.toFixed(4)}` : '';
    const tokens = p.tokensIn !== undefined || p.tokensOut !== undefined ? `, tokens ${p.tokensIn ?? '?'}/${p.tokensOut ?? '?'}` : '';
    lines.push(`- ${p.name} (${p.pcName}; ${p.engine}/${p.modelID}; ${p.costKind}; ${p.status}${cost}${tokens})`);
  }
  if (meeting.contextSnapshot?.citations.length) {
    lines.push('Contexto autorizado:');
    for (const c of meeting.contextSnapshot.citations.slice(0, 20)) lines.push(`- ${c.path}${c.project ? ` (${c.project})` : ''}`);
  }
  lines.push('## Propostas');
  if (!meeting.proposals.length) lines.push('- nenhuma');
  for (const p of meeting.proposals) lines.push(`- [${p.status}] ${p.title} — ${participantName(p.authorParticipantId)} (rodada ${p.round}): ${p.text.slice(0, 500)}`);
  lines.push('## Divergências');
  if (!meeting.divergences.length) lines.push('- nenhuma');
  for (const d of meeting.divergences) {
    lines.push(`- [${d.severity}] ${d.topic}${d.resolution ? ` — resolvida: ${d.resolution}` : ''}`);
    for (const pos of d.positions) lines.push(`  - ${participantName(pos.participantId)}: ${pos.text.slice(0, 400)}`);
  }
  lines.push('## Decisões');
  if (!meeting.decisions.length) lines.push('- nenhuma');
  for (const d of meeting.decisions) lines.push(`- [${d.status}] ${d.title}: ${d.text.slice(0, 500)}${d.approvedBy ? ` (por ${d.approvedBy})` : ''}`);
  lines.push('## Tarefas');
  if (!meeting.actions.length) lines.push('- nenhuma');
  for (const a of meeting.actions) lines.push(`- [${a.status}] ${a.title} — responsável ${a.ownerDirectorId || '(não definido)'} (${a.pc || '?'}; ${a.mode}; ${a.requiresAuthorization ? 'exige aprovação' : 'sem aprovação adicional'}): ${a.description.slice(0, 400)}`);
  lines.push('## Consumo');
  const cost = meeting.cost;
  lines.push(`Fonte: ${cost.source}${cost.totalCost !== undefined ? `; total US$ ${cost.totalCost.toFixed(4)}` : '; custo não informado'}${cost.tokensIn !== undefined || cost.tokensOut !== undefined ? `; tokens ${cost.tokensIn ?? '?'}/${cost.tokensOut ?? '?'}` : ''}`);
  for (const entry of cost.byParticipant) {
    lines.push(`- ${participantName(entry.participantId)}: ${entry.cost !== undefined ? `US$ ${entry.cost.toFixed(4)}` : 'custo não informado'}${entry.tokensIn !== undefined || entry.tokensOut !== undefined ? `, tokens ${entry.tokensIn ?? '?'}/${entry.tokensOut ?? '?'}` : ''}`);
  }
  const text = lines.join('\n').slice(0, 80_000);
  return {
    text,
    decisions: meeting.decisions.map((d) => `${d.status}: ${d.title}`),
    nextSteps: [
      ...meeting.actions.map((a) => `${a.title} (${a.ownerDirectorId || 'sem responsável'})`),
      ...meeting.decisions.filter((d) => d.status === 'proposed').map((d) => `Aprovar decisão: ${d.title}`),
    ],
    closingReason,
  };
}

export function paginateList<T>(items: readonly T[], limit: number, offset = 0): T[] {
  const start = Math.max(0, Math.floor(offset));
  return items.slice(start, start + Math.max(0, Math.floor(limit)));
}

export function meetingSummaryOf(record: MeetingRecord): MeetingListItem {
  return {
    id: record.id,
    title: record.title,
    status: record.status,
    createdBy: record.createdBy,
    ...(record.projectId ? { projectId: record.projectId } : {}),
    ...(record.projectName ? { projectName: record.projectName } : {}),
    ...(record.integrationMode ? { integrationMode: record.integrationMode } : {}),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.startedAt ? { startedAt: record.startedAt } : {}),
    ...(record.closedAt ? { closedAt: record.closedAt } : {}),
    ...(record.archivedAt ? { archivedAt: record.archivedAt } : {}),
    participantCount: record.participants.length,
    roundCount: record.currentRound,
    proposalCount: record.proposals.length,
    decisionCount: record.decisions.length,
    actionCount: record.actions.length,
    pendingApprovals: record.approvals.filter((a) => a.status === 'pending').length,
    ...(record.summary?.closingReason ? { closingReason: record.summary.closingReason } : {}),
  };
}

export function boundedMessageText(value: string): string {
  const text = String(value ?? '').slice(0, MEETING_MAX_MESSAGE_CHARS);
  return text.length > MEETING_MAX_MESSAGE_CHARS ? `${text.slice(0, MEETING_MAX_MESSAGE_CHARS - 20)}… [truncado]` : text;
}

export function isSafeRelativeCitation(value: string): boolean {
  return !!value && !/^[\\/]{2}/.test(value) && !/^[A-Za-z]:[\\/]/.test(value) && !value.startsWith('/') && value.length <= 500;
}

export { boundedInt as clampMeetingInt };
