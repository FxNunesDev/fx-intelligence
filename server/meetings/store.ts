// Persistência local da Sala de Reunião: arquivo JSON atômico, sem segredos.
// Tolerante na carga (dados antigos/inválidos não derrubam o servidor) e com limites de retenção.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  MEETING_FILE_VERSION,
  MEETING_MAX_MEETINGS,
  MEETING_MAX_MESSAGES,
  MEETING_MAX_MESSAGE_CHARS,
  computeMeetingCost,
  meetingSummaryOf,
  normalizeCostPolicy,
  normalizeStoredLimits,
  validateMeetingAgenda,
  type MeetingAction,
  type MeetingApproval,
  type MeetingContextRequest,
  type MeetingContextSnapshot,
  type MeetingCostSummary,
  type MeetingDecision,
  type MeetingDivergence,
  type MeetingListItem,
  type MeetingMessage,
  type MeetingParticipant,
  type MeetingProposal,
  type MeetingRecord,
  type MeetingSummary,
} from '../../shared/meetings';
import { MeetingError } from './errors';

const MAX_TEXT = 80_000;

function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function textOf(value: unknown, max: number): string | undefined {
  const text = clean(value, max);
  return text || undefined;
}
function num(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}
function optionalNum(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback;
}

function sanitizeParticipant(raw: unknown): MeetingParticipant | undefined {
  const value = recordOf(raw);
  if (!value) return undefined;
  const id = clean(value.id, 120);
  const refId = clean(value.refId, 120);
  const name = clean(value.name, 200);
  const pc = clean(value.pc, 120);
  if (!id || !refId || !name || !pc) return undefined;
  const kind = oneOf(value.kind, ['director', 'specialist'] as const, 'director');
  const engine = oneOf(value.engine, ['codex', 'opencode'] as const, 'codex');
  const costKind = oneOf(value.costKind, ['free', 'paid', 'codex-plan', 'unknown'] as const, 'unknown');
  const status = oneOf(value.status, ['ready', 'unavailable', 'busy', 'speaking', 'cancelling', 'spoke', 'timeout', 'cancelled', 'error', 'skipped'] as const, 'ready');
  const project = clean(value.project, 2_000);
  if (!project) return undefined;
  const targetKind = value.targetKind === 'local-codex' || value.targetKind === 'local-opencode' || value.targetKind === 'fx' ? value.targetKind : undefined;
  const cost = optionalNum(value.cost);
  const tokensIn = optionalNum(value.tokensIn);
  const tokensOut = optionalNum(value.tokensOut);
  const estimate = recordOf(value.costEstimate);
  const modelPrice = value.modelPrice === 'free' || value.modelPrice === 'paid' || value.modelPrice === 'unknown' ? value.modelPrice : undefined;
  return {
    id,
    kind,
    refId,
    name,
    pc,
    pcName: clean(value.pcName, 200) || pc,
    role: oneOf(value.role, ['moderator', 'participant', 'observer'] as const, 'participant'),
    project,
    engine,
    modelID: clean(value.modelID, 200),
    ...(textOf(value.providerID, 120) ? { providerID: textOf(value.providerID, 120)! } : {}),
    effort: clean(value.effort, 40) || 'medium',
    costPolicy: normalizeCostPolicy(value.costPolicy),
    costKind,
    ...(modelPrice ? { modelPrice } : {}),
    ...(estimate ? {
      costEstimate: {
        ...(optionalNum(estimate.input) !== undefined ? { input: optionalNum(estimate.input) } : {}),
        ...(optionalNum(estimate.output) !== undefined ? { output: optionalNum(estimate.output) } : {}),
      },
    } : {}),
    ...(typeof value.paidApproved === 'boolean' ? { paidApproved: value.paidApproved } : {}),
    ...(typeof value.codexPlanApproved === 'boolean' ? { codexPlanApproved: value.codexPlanApproved } : {}),
    ...(textOf(value.approvalId, 120) ? { approvalId: textOf(value.approvalId, 120)! } : {}),
    status,
    ...(targetKind ? { targetKind } : {}),
    ...(textOf(value.targetKey, 500) ? { targetKey: textOf(value.targetKey, 500)! } : {}),
    ...(textOf(value.workerId, 120) ? { workerId: textOf(value.workerId, 120)! } : {}),
    ...(textOf(value.taskId, 120) ? { taskId: textOf(value.taskId, 120)! } : {}),
    ...(textOf(value.sessionId, 300) ? { sessionId: textOf(value.sessionId, 300)! } : {}),
    ...(textOf(value.threadId, 300) ? { threadId: textOf(value.threadId, 300)! } : {}),
    ephemeral: value.ephemeral !== false,
    ...(typeof value.executionPending === 'boolean' ? { executionPending: value.executionPending } : {}),
    ...(optionalNum(value.cancelRequestedAt) !== undefined ? { cancelRequestedAt: optionalNum(value.cancelRequestedAt) } : {}),
    ...(typeof value.cancelFailed === 'boolean' ? { cancelFailed: value.cancelFailed } : {}),
    ...(textOf(value.cancelError, 2_000) ? { cancelError: textOf(value.cancelError, 2_000)! } : {}),
    ...(typeof value.interruptSupported === 'boolean' ? { interruptSupported: value.interruptSupported } : {}),
    ...(typeof value.terminationConfirmed === 'boolean' ? { terminationConfirmed: value.terminationConfirmed } : {}),
    ...(optionalNum(value.timedOutAt) !== undefined ? { timedOutAt: optionalNum(value.timedOutAt) } : {}),
    ...(typeof value.lateResultIgnored === 'boolean' ? { lateResultIgnored: value.lateResultIgnored } : {}),
    ...(textOf(value.pendingReason, 200) ? { pendingReason: textOf(value.pendingReason, 200)! } : {}),
    ...(cost !== undefined ? { cost } : {}),
    ...(tokensIn !== undefined ? { tokensIn } : {}),
    ...(tokensOut !== undefined ? { tokensOut } : {}),
    ...(typeof value.costReported === 'boolean' ? { costReported: value.costReported } : {}),
    ...(optionalNum(value.closedAt) !== undefined ? { closedAt: optionalNum(value.closedAt) } : {}),
  };
}

function sanitizeMessage(raw: unknown, meetingId: string): MeetingMessage | undefined {
  const value = recordOf(raw);
  if (!value) return undefined;
  const id = clean(value.id, 120);
  const text = clean(value.text, MEETING_MAX_MESSAGE_CHARS);
  if (!id || !text) return undefined;
  const role = oneOf(value.role, ['system', 'chair', 'moderator', 'participant'] as const, 'system');
  const kind = oneOf(value.kind, ['agenda', 'context', 'opening', 'argument', 'rebuttal', 'question', 'answer', 'summary', 'system', 'human'] as const, 'system');
  const phase = oneOf(value.phase, ['opening', 'round', 'rebuttal', 'closing', 'done'] as const, 'round');
  const citations = Array.isArray(value.citations)
    ? value.citations.flatMap((item) => typeof item === 'string' && item ? [item.slice(0, 300)] : []).slice(0, 20)
    : undefined;
  const cost = optionalNum(value.cost);
  const tokensIn = optionalNum(value.tokensIn);
  const tokensOut = optionalNum(value.tokensOut);
  return {
    id,
    meetingId,
    round: Math.max(0, Math.min(100, Math.round(num(value.round, 0)))),
    phase,
    ...(textOf(value.participantId, 120) ? { participantId: textOf(value.participantId, 120)! } : {}),
    role,
    kind,
    text,
    at: num(value.at, Date.now()),
    ...(textOf(value.modelID, 200) ? { modelID: textOf(value.modelID, 200)! } : {}),
    ...(value.costKind === 'free' || value.costKind === 'paid' || value.costKind === 'codex-plan' || value.costKind === 'unknown' ? { costKind: value.costKind } : {}),
    ...(cost !== undefined ? { cost } : {}),
    ...(tokensIn !== undefined ? { tokensIn } : {}),
    ...(tokensOut !== undefined ? { tokensOut } : {}),
    ...(citations?.length ? { citations } : {}),
    ...(value.parse === 'structured' || value.parse === 'fallback' ? { parse: value.parse } : {}),
  };
}

function sanitizeProposal(raw: unknown): MeetingProposal | undefined {
  const value = recordOf(raw);
  if (!value) return undefined;
  const id = clean(value.id, 120);
  const title = clean(value.title, 200);
  const text = clean(value.text, 4_000);
  const authorParticipantId = clean(value.authorParticipantId, 120);
  if (!id || !title || !text || !authorParticipantId) return undefined;
  const votes = Array.isArray(value.advisoryVotes)
    ? value.advisoryVotes.flatMap((item) => {
      const v = recordOf(item);
      if (!v) return [];
      const vote: 'sim' | 'nao' | 'abstencao' | undefined = v.vote === 'sim' || v.vote === 'nao' || v.vote === 'abstencao' ? v.vote : undefined;
      const participantId = clean(v.participantId, 120);
      return participantId && vote ? [{ participantId, vote }] : [];
    }).slice(0, 20)
    : undefined;
  return {
    id,
    round: Math.max(1, Math.round(num(value.round, 1))),
    authorParticipantId,
    title,
    text,
    ...(textOf(value.rationale, 2_000) ? { rationale: textOf(value.rationale, 2_000)! } : {}),
    status: oneOf(value.status, ['open', 'accepted', 'rejected', 'deferred', 'merged'] as const, 'open'),
    ...(value.decidedBy === 'human' ? { decidedBy: 'human' as const } : {}),
    ...(optionalNum(value.decidedAt) !== undefined ? { decidedAt: optionalNum(value.decidedAt) } : {}),
    ...(votes?.length ? { advisoryVotes: votes } : {}),
  };
}

function sanitizeDivergence(raw: unknown): MeetingDivergence | undefined {
  const value = recordOf(raw);
  if (!value) return undefined;
  const id = clean(value.id, 120);
  const topic = clean(value.topic, 200);
  if (!id || !topic) return undefined;
  const positions = Array.isArray(value.positions)
    ? value.positions.flatMap((item) => {
      const p = recordOf(item);
      if (!p) return [];
      const participantId = clean(p.participantId, 120);
      const text = clean(p.text, 3_000);
      return participantId && text ? [{ participantId, text }] : [];
    }).slice(0, 20)
    : [];
  return {
    id,
    round: Math.max(1, Math.round(num(value.round, 1))),
    topic,
    severity: oneOf(value.severity, ['baixa', 'media', 'alta'] as const, 'media'),
    positions,
    ...(textOf(value.resolution, 2_000) ? { resolution: textOf(value.resolution, 2_000)! } : {}),
    ...(value.resolvedBy === 'human' ? { resolvedBy: 'human' as const } : {}),
    ...(optionalNum(value.resolvedAt) !== undefined ? { resolvedAt: optionalNum(value.resolvedAt) } : {}),
  };
}

function sanitizeDecision(raw: unknown): MeetingDecision | undefined {
  const value = recordOf(raw);
  if (!value) return undefined;
  const id = clean(value.id, 120);
  const title = clean(value.title, 200);
  const text = clean(value.text, 4_000);
  if (!id || !title || !text) return undefined;
  const proposalIds = Array.isArray(value.proposalIds) ? value.proposalIds.filter((x): x is string => typeof x === 'string').slice(0, 20) : undefined;
  const citations = Array.isArray(value.citations) ? value.citations.filter((x): x is string => typeof x === 'string').slice(0, 20) : undefined;
  return {
    id,
    title,
    text,
    ...(textOf(value.rationale, 2_000) ? { rationale: textOf(value.rationale, 2_000)! } : {}),
    ...(proposalIds?.length ? { proposalIds } : {}),
    ...(citations?.length ? { citations } : {}),
    status: oneOf(value.status, ['proposed', 'approved', 'rejected'] as const, 'proposed'),
    requiresHumanApproval: value.requiresHumanApproval !== false,
    ...(textOf(value.approvedBy, 200) ? { approvedBy: textOf(value.approvedBy, 200)! } : {}),
    ...(optionalNum(value.approvedAt) !== undefined ? { approvedAt: optionalNum(value.approvedAt) } : {}),
  };
}

function sanitizeAction(raw: unknown): MeetingAction | undefined {
  const value = recordOf(raw);
  if (!value) return undefined;
  const id = clean(value.id, 120);
  const title = clean(value.title, 200);
  const description = clean(value.description, 2_000);
  if (!id || !title || !description) return undefined;
  return {
    id,
    ...(textOf(value.decisionId, 120) ? { decisionId: textOf(value.decisionId, 120)! } : {}),
    title,
    description,
    ownerDirectorId: clean(value.ownerDirectorId, 120),
    pc: clean(value.pc, 120),
    project: clean(value.project, 2_000),
    mode: oneOf(value.mode, ['plan', 'build'] as const, 'plan'),
    priority: oneOf(value.priority, ['low', 'medium', 'high'] as const, 'medium'),
    requiresAuthorization: value.requiresAuthorization === true,
    status: oneOf(value.status, ['proposed', 'approved', 'handed-off', 'accepted', 'done', 'cancelled'] as const, 'proposed'),
    ...(textOf(value.approvalId, 120) ? { approvalId: textOf(value.approvalId, 120)! } : {}),
    ...(textOf(value.directorMessageRef, 200) ? { directorMessageRef: textOf(value.directorMessageRef, 200)! } : {}),
    ...(textOf(value.delegationId, 120) ? { delegationId: textOf(value.delegationId, 120)! } : {}),
    createdAt: num(value.createdAt, Date.now()),
    ...(optionalNum(value.handedOffAt) !== undefined ? { handedOffAt: optionalNum(value.handedOffAt) } : {}),
  };
}

function sanitizeApproval(raw: unknown, meetingId: string): MeetingApproval | undefined {
  const value = recordOf(raw);
  if (!value) return undefined;
  const id = clean(value.id, 120);
  const subject = clean(value.subject, 200);
  if (!id || !subject) return undefined;
  return {
    id,
    meetingId,
    kind: oneOf(value.kind, ['paid-model', 'codex-plan', 'action', 'external-write', 'scope'] as const, 'action'),
    subject,
    details: clean(value.details, 2_000),
    status: oneOf(value.status, ['pending', 'approved', 'denied', 'expired'] as const, 'pending'),
    requestedAt: num(value.requestedAt, Date.now()),
    ...(optionalNum(value.decidedAt) !== undefined ? { decidedAt: optionalNum(value.decidedAt) } : {}),
    ...(textOf(value.decidedBy, 200) ? { decidedBy: textOf(value.decidedBy, 200)! } : {}),
  };
}

function sanitizeCost(raw: unknown, participants: readonly MeetingParticipant[]): MeetingCostSummary {
  const value = recordOf(raw);
  if (!value) return computeMeetingCost(participants);
  const byParticipant = Array.isArray(value.byParticipant)
    ? value.byParticipant.flatMap((item) => {
      const p = recordOf(item);
      if (!p) return [];
      const participantId = clean(p.participantId, 120);
      if (!participantId) return [];
      const entry: { participantId: string; cost?: number; tokensIn?: number; tokensOut?: number } = { participantId };
      const cost = optionalNum(p.cost); if (cost !== undefined) entry.cost = cost;
      const tokensIn = optionalNum(p.tokensIn); if (tokensIn !== undefined) entry.tokensIn = tokensIn;
      const tokensOut = optionalNum(p.tokensOut); if (tokensOut !== undefined) entry.tokensOut = tokensOut;
      return [entry];
    })
    : [];
  const totalCost = optionalNum(value.totalCost);
  const tokensIn = optionalNum(value.tokensIn);
  const tokensOut = optionalNum(value.tokensOut);
  return {
    ...(totalCost !== undefined ? { totalCost } : {}),
    ...(tokensIn !== undefined ? { tokensIn } : {}),
    ...(tokensOut !== undefined ? { tokensOut } : {}),
    byParticipant,
    source: oneOf(value.source, ['reported', 'partial', 'not-informed'] as const, 'not-informed'),
  };
}

function sanitizeContextRequests(raw: unknown): MeetingContextRequest[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const value = recordOf(item);
    if (!value) return [];
    const project = clean(value.project, 2_000);
    const computer = clean(value.computer, 120);
    if (!project || !computer) return [];
    const query = clean(value.query, 2_000);
    return [{ project, computer, ...(query ? { query } : {}) }];
  }).slice(0, 12);
}

function sanitizeContextSnapshot(raw: unknown): MeetingContextSnapshot | undefined {
  const value = recordOf(raw);
  if (!value) return undefined;
  const citations = Array.isArray(value.citations)
    ? value.citations.flatMap((item) => {
      const c = recordOf(item);
      if (!c) return [];
      const path = clean(c.path, 500);
      if (!path) return [];
      return [{
        path,
        ...(textOf(c.project, 200) ? { project: textOf(c.project, 200)! } : {}),
        ...(textOf(c.computer, 120) ? { computer: textOf(c.computer, 120)! } : {}),
      }];
    }).slice(0, 50)
    : [];
  return {
    available: value.available === true,
    ...(textOf(value.reason, 200) ? { reason: textOf(value.reason, 200)! } : {}),
    citations,
    text: clean(value.text, 20_000),
    truncated: value.truncated === true,
  };
}

function sanitizeSummary(raw: unknown): MeetingSummary | undefined {
  const value = recordOf(raw);
  if (!value) return undefined;
  const text = clean(value.text, MAX_TEXT);
  if (!text) return undefined;
  return {
    text,
    decisions: Array.isArray(value.decisions) ? value.decisions.filter((x): x is string => typeof x === 'string').slice(0, 50) : [],
    nextSteps: Array.isArray(value.nextSteps) ? value.nextSteps.filter((x): x is string => typeof x === 'string').slice(0, 50) : [],
    closingReason: oneOf(value.closingReason, ['criteria-met', 'max-rounds', 'timeout', 'budget', 'user-stopped', 'error'] as const, 'criteria-met'),
  };
}

export function sanitizeMeeting(raw: unknown): MeetingRecord | undefined {
  const value = recordOf(raw);
  if (!value) return undefined;
  const id = clean(value.id, 120);
  const title = clean(value.title, 200);
  if (!id || !title) return undefined;
  const agendaResult = validateMeetingAgenda(value.agenda);
  if (!agendaResult.ok) return undefined;
  const participants = Array.isArray(value.participants)
    ? value.participants.flatMap((item) => { const p = sanitizeParticipant(item); return p ? [p] : []; })
    : [];
  const messages = (Array.isArray(value.messages) ? value.messages : [])
    .flatMap((item) => { const m = sanitizeMessage(item, id); return m ? [m] : []; })
    .slice(-MEETING_MAX_MESSAGES);
  const proposals = Array.isArray(value.proposals) ? value.proposals.flatMap((item) => { const p = sanitizeProposal(item); return p ? [p] : []; }) : [];
  const divergences = Array.isArray(value.divergences) ? value.divergences.flatMap((item) => { const d = sanitizeDivergence(item); return d ? [d] : []; }) : [];
  const decisions = Array.isArray(value.decisions) ? value.decisions.flatMap((item) => { const d = sanitizeDecision(item); return d ? [d] : []; }) : [];
  const actions = Array.isArray(value.actions) ? value.actions.flatMap((item) => { const a = sanitizeAction(item); return a ? [a] : []; }) : [];
  const approvals = Array.isArray(value.approvals) ? value.approvals.flatMap((item) => { const a = sanitizeApproval(item, id); return a ? [a] : []; }) : [];
  const status = oneOf(value.status, ['draft', 'ready', 'running', 'paused', 'awaiting-approval', 'closing', 'closed', 'cancelled', 'failed'] as const, 'draft');
  const phase = oneOf(value.phase, ['opening', 'round', 'rebuttal', 'closing', 'done'] as const, status === 'closed' ? 'done' : status === 'draft' ? 'opening' : 'round');
  const createdBy = value.createdBy === 'director' ? 'director' : 'human';
  const startedAt = optionalNum(value.startedAt);
  const pausedAt = optionalNum(value.pausedAt);
  const finishedAt = optionalNum(value.finishedAt);
  const closedAt = optionalNum(value.closedAt);
  const archivedAt = optionalNum(value.archivedAt);
  const closingRequestedAt = optionalNum(value.closingRequestedAt);
  const closingReason = value.closingReason === 'criteria-met' || value.closingReason === 'max-rounds' || value.closingReason === 'timeout'
    || value.closingReason === 'budget' || value.closingReason === 'user-stopped' || value.closingReason === 'error'
    ? value.closingReason : undefined;
  return {
    version: MEETING_FILE_VERSION,
    id,
    title,
    createdBy,
    ...(value.discussionKind === 'new-product' || value.discussionKind === 'existing-project' ? { discussionKind: value.discussionKind } : {}),
    ...(textOf(value.requestedByDirectorId, 120) ? { requestedByDirectorId: textOf(value.requestedByDirectorId, 120)! } : {}),
    ...(textOf(value.projectId, 120) ? { projectId: textOf(value.projectId, 120)! } : {}),
    ...(textOf(value.projectName, 200) ? { projectName: textOf(value.projectName, 200)! } : {}),
    ...(textOf(value.projectPath, 2_000) ? { projectPath: textOf(value.projectPath, 2_000)! } : {}),
    ...(textOf(value.locationId, 120) ? { locationId: textOf(value.locationId, 120)! } : {}),
    ...(textOf(value.computerId, 120) ? { computerId: textOf(value.computerId, 120)! } : {}),
    ...(value.integrationMode === 'catalog' || value.integrationMode === 'legacy' ? { integrationMode: value.integrationMode } : {}),
    createdAt: num(value.createdAt, Date.now()),
    updatedAt: num(value.updatedAt, num(value.createdAt, Date.now())),
    status,
    phase,
    currentRound: Math.max(0, Math.min(100, Math.round(num(value.currentRound, 0)))),
    ...(startedAt !== undefined ? { startedAt } : {}),
    ...(pausedAt !== undefined ? { pausedAt } : {}),
    ...(finishedAt !== undefined ? { finishedAt } : {}),
    ...(closedAt !== undefined ? { closedAt } : {}),
    ...(archivedAt !== undefined ? { archivedAt } : {}),
    ...(textOf(value.error, 2_000) ? { error: textOf(value.error, 2_000)! } : {}),
    ...(typeof value.executionPending === 'boolean' ? { executionPending: value.executionPending } : {}),
    ...(textOf(value.pendingReason, 200) ? { pendingReason: textOf(value.pendingReason, 200)! } : {}),
    ...(closingRequestedAt !== undefined ? { closingRequestedAt } : {}),
    ...(closingReason ? { closingReason } : {}),
    agenda: agendaResult.agenda,
    limits: normalizeStoredLimits(value.limits),
    costPolicy: normalizeCostPolicy(value.costPolicy),
    participants,
    contextRequests: sanitizeContextRequests(value.contextRequests),
    ...(sanitizeContextSnapshot(value.contextSnapshot) ? { contextSnapshot: sanitizeContextSnapshot(value.contextSnapshot)! } : {}),
    messages,
    proposals,
    divergences,
    decisions,
    actions,
    approvals,
    cost: sanitizeCost(value.cost, participants),
    ...(sanitizeSummary(value.summary) ? { summary: sanitizeSummary(value.summary)! } : {}),
  };
}

export class MeetingStore {
  private readonly meetings = new Map<string, MeetingRecord>();

  constructor(private readonly file?: string, private readonly audit?: AuditSink, private readonly complete?: CompletionSink) {
    this.load();
  }

  list(options: { status?: string; q?: string; includeArchived?: boolean; limit?: number } = {}): MeetingListItem[] {
    const query = options.q?.trim().toLowerCase() ?? '';
    const status = options.status?.trim() ?? '';
    const limit = Math.max(1, Math.min(500, Math.trunc(options.limit ?? 200)));
    const rows = [...this.meetings.values()]
      .filter((m) => options.includeArchived === true || m.archivedAt === undefined)
      .filter((m) => !status || m.status === status)
      .filter((m) => !query || `${m.title} ${m.agenda.objective} ${m.participants.map((p) => p.name).join(' ')}`.toLowerCase().includes(query))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit);
    return rows.map(meetingSummaryOf);
  }

  all(): MeetingRecord[] {
    return [...this.meetings.values()].sort((a, b) => b.updatedAt - a.updatedAt).map((m) => structuredClone(m));
  }

  get(id: string): MeetingRecord | undefined {
    const found = this.meetings.get(id);
    return found ? structuredClone(found) : undefined;
  }

  count(includeArchived = true): number {
    if (includeArchived) return this.meetings.size;
    let n = 0;
    for (const m of this.meetings.values()) if (m.archivedAt === undefined) n += 1;
    return n;
  }

  activeCount(): number {
    let n = 0;
    for (const m of this.meetings.values()) {
      if (['running', 'paused', 'awaiting-approval', 'closing'].includes(m.status) || m.executionPending === true || m.participants.some((p) => p.executionPending === true)) n += 1;
    }
    return n;
  }

  add(record: MeetingRecord): MeetingRecord {
    if (this.meetings.has(record.id)) throw new MeetingError(409, 'Reunião já registrada.');
    const active = [...this.meetings.values()].filter((m) => m.archivedAt === undefined);
    if (active.length >= MEETING_MAX_MEETINGS) {
      const oldestClosed = active
        .filter((m) => ['closed', 'cancelled', 'failed'].includes(m.status))
        .sort((a, b) => (a.closedAt ?? a.updatedAt) - (b.closedAt ?? b.updatedAt))[0];
      if (!oldestClosed) throw new MeetingError(409, 'Limite de reuniões atingido. Encerre ou arquive uma reunião antes.');
      oldestClosed.archivedAt = Date.now();
      oldestClosed.updatedAt = Date.now();
    }
    const sanitized = sanitizeMeeting(record);
    if (!sanitized) throw new MeetingError(400, 'Reunião inválida.');
    this.meetings.set(sanitized.id, sanitized);
    this.persist();
    this.audit?.({ area: 'meeting', kind: 'requested', reference: sanitized.id,
      project: sanitized.projectId || sanitized.projectPath, actor: sanitized.requestedByDirectorId || sanitized.createdBy,
      summary: sanitized.title });
    return structuredClone(sanitized);
  }

  update(record: MeetingRecord): MeetingRecord {
    if (!this.meetings.has(record.id)) throw new MeetingError(404, 'Reunião não encontrada.');
    const sanitized = sanitizeMeeting(record);
    if (!sanitized) throw new MeetingError(400, 'Reunião inválida.');
    const previous = this.meetings.get(sanitized.id)!;
    this.meetings.set(sanitized.id, sanitized);
    this.persist();
    if (previous.status !== sanitized.status) {
      if (sanitized.status === 'closed') this.complete?.('meeting:' + sanitized.id);
      const kinds: Record<string, AuditKind | undefined> = { running: 'started', closed: 'reported', failed: 'failed', cancelled: 'cancelled' };
      const kind = kinds[sanitized.status];
      if (kind) this.audit?.({ area: 'meeting', kind, reference: sanitized.id,
        project: sanitized.projectId || sanitized.projectPath, actor: sanitized.requestedByDirectorId || sanitized.createdBy,
        summary: kind === 'reported' ? sanitized.summary?.text || sanitized.title : undefined,
        reason: kind === 'failed' ? 'meeting-failed' : undefined });
    }
    return structuredClone(sanitized);
  }

  archive(id: string, at = Date.now()): MeetingRecord | undefined {
    const current = this.meetings.get(id);
    if (!current) return undefined;
    current.archivedAt = at;
    current.updatedAt = at;
    this.persist();
    return structuredClone(current);
  }

  private load(): void {
    if (!this.file) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8').replace(/^\uFEFF/, '')) as { meetings?: unknown[] };
      for (const raw of parsed.meetings ?? []) {
        const meeting = sanitizeMeeting(raw);
        if (meeting) this.meetings.set(meeting.id, meeting);
      }
    } catch { /* arquivo novo ou inválido: começa vazio sem derrubar o servidor */ }
  }

  private persist(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = `${this.file}.${process.pid}.tmp`;
      const data = { version: MEETING_FILE_VERSION, meetings: [...this.meetings.values()].sort((a, b) => a.createdAt - b.createdAt) };
      writeFileSync(temp, JSON.stringify(data, null, 2), 'utf8');
      renameSync(temp, this.file);
    } catch (error) {
      throw new MeetingError(500, `Não foi possível gravar as reuniões: ${error instanceof Error ? error.message : 'erro desconhecido'}`);
    }
  }
}
import type { CompletionSink } from '../notifications/completion-sound';
import type { AuditSink, AuditKind } from '../audit/journal';
