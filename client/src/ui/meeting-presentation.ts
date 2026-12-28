// Apresentação pura da SL REUNIÃO: estado, rodada, participantes, custos, ata e decisões.
// Não chama API nem executa modelos; o painel apenas exibe o estado persistido pelo servidor.
import type { MeetingAction, MeetingRecord, MeetingStatus } from '../../../shared/meetings';
import { tr } from '../../../shared/i18n';

export type MeetingUiAction = 'start' | 'edit' | 'cancel' | 'pause' | 'resume' | 'stop' | 'archive';

export function meetingStatusLabel(status: MeetingStatus): string {
  switch (status) {
    case 'draft': return tr('rascunho');
    case 'ready': return tr('pronta');
    case 'running': return tr('em andamento');
    case 'paused': return tr('pausada');
    case 'awaiting-approval': return tr('aguardando aprovação');
    case 'closing': return tr('encerrando');
    case 'closed': return tr('encerrada');
    case 'cancelled': return tr('cancelada');
    case 'failed': return tr('falhou');
    default: return status;
  }
}

export function meetingClosingReasonLabel(reason?: MeetingRecord['closingReason']): string | undefined {
  if (!reason) return undefined;
  switch (reason) {
    case 'criteria-met': return tr('critérios atendidos');
    case 'max-rounds': return tr('máximo de rodadas');
    case 'timeout': return tr('tempo limite');
    case 'budget': return tr('orçamento');
    case 'user-stopped': return tr('encerrada pelo operador');
    case 'error': return tr('erro');
    default: return reason;
  }
}

export function meetingCostKindLabel(kind: string): string {
  if (kind === 'free') return tr('gratuito confirmado');
  if (kind === 'paid') return tr('pago');
  if (kind === 'codex-plan') return tr('Codex do plano');
  return tr('preço desconhecido');
}

/** Rótulo de custo de uma opção do formulário; perfis OpenCode validam o preço ao adicionar. */
export function meetingOptionCostLabel(option: { kind: 'director' | 'specialist'; engine: string; costKind: string; costPolicy?: string }): string {
  if (option.kind === 'specialist' && option.engine === 'opencode' && option.costKind === 'unknown') {
    return tr('política {0} · preço validado ao adicionar', [option.costPolicy || 'free-only']);
  }
  return meetingCostKindLabel(option.costKind);
}

export interface MeetingOverview {
  status: string;
  statusDetail?: string;
  closingReason?: string;
  round: number;
  maxRounds: number;
  roundText: string;
  participantsTotal: number;
  participantsSpokeCurrentRound: number;
  participantsText: string;
  costText: string;
  tokensText: string;
  proposalsCount: number;
  divergencesCount: number;
  decisionsCount: number;
  pendingDecisions: number;
  actionsCount: number;
  pendingApprovals: number;
  ataReady: boolean;
  executionPending: boolean;
  paused: boolean;
  closing: boolean;
}

export function meetingOverview(meeting: MeetingRecord): MeetingOverview {
  const participants = meeting.participants.filter((p) => p.role !== 'observer');
  const round = Math.max(1, meeting.currentRound);
  const spokeIds = new Set(
    meeting.messages
      .filter((m) => m.role === 'participant' && m.round === round && typeof m.participantId === 'string')
      .map((m) => m.participantId as string),
  );
  const spoke = participants.filter((p) => spokeIds.has(p.id)).length;
  const source = meeting.cost.source;
  const costText = meeting.cost.totalCost !== undefined
    ? `US$ ${meeting.cost.totalCost.toFixed(4)} · ${source}`
    : `${tr('não informado')} · ${source}`;
  const tokensText = meeting.cost.tokensIn !== undefined || meeting.cost.tokensOut !== undefined
    ? `${meeting.cost.tokensIn ?? '?'}/${meeting.cost.tokensOut ?? '?'}`
    : tr('não informado');
  const pendingDecisions = meeting.decisions.filter((d) => d.status === 'proposed').length;
  const closingReason = meetingClosingReasonLabel(meeting.closingReason);
  const executionPending = meeting.executionPending === true || meeting.participants.some((p) => p.executionPending === true);
  return {
    status: meetingStatusLabel(meeting.status),
    ...(closingReason ? { closingReason } : {}),
    ...(meeting.status === 'paused' ? { statusDetail: tr('retome ou encerre para gerar a ata') } : {}),
    ...(executionPending ? { statusDetail: tr('aguardando confirmação de encerramento da execução pendente') } : {}),
    round,
    maxRounds: meeting.limits.maxRounds,
    roundText: `${Math.max(0, meeting.currentRound)}/${meeting.limits.maxRounds}`,
    participantsTotal: participants.length,
    participantsSpokeCurrentRound: spoke,
    participantsText: `${participants.length} · ${tr('falaram nesta rodada')} ${spoke}/${participants.length}`,
    costText,
    tokensText,
    proposalsCount: meeting.proposals.length,
    divergencesCount: meeting.divergences.length,
    decisionsCount: meeting.decisions.length,
    pendingDecisions,
    actionsCount: meeting.actions.length,
    pendingApprovals: meeting.approvals.filter((a) => a.status === 'pending').length,
    ataReady: Boolean(meeting.summary?.text?.trim()),
    executionPending,
    paused: meeting.status === 'paused',
    closing: meeting.status === 'closing',
  };
}

export function meetingAtaText(meeting: MeetingRecord): string {
  return meeting.summary?.text?.trim() || '';
}

/** Ações disponíveis no cabeçalho conforme o estado persistido (sem executar nada por conta própria). */
export function meetingUiActions(meeting: Pick<MeetingRecord, 'status' | 'archivedAt'>): MeetingUiAction[] {
  if (['draft', 'ready', 'awaiting-approval'].includes(meeting.status)) return ['start', 'edit', 'cancel'];
  if (meeting.status === 'running') return ['pause', 'stop'];
  if (meeting.status === 'paused') return ['resume', 'stop'];
  if (['closed', 'cancelled', 'failed'].includes(meeting.status) && !meeting.archivedAt) return ['archive'];
  return [];
}

/** Motivo pelo qual uma tarefa ainda não pode ser encaminhada ao diretor (undefined = liberada). */
export function meetingActionBlockReason(meeting: MeetingRecord, action: MeetingAction): string | undefined {
  if (action.status === 'handed-off') return undefined;
  if (!action.ownerDirectorId) return tr('Tarefa sem diretor responsável definido.');
  if (meeting.status !== 'closed' || meeting.executionPending === true || meeting.participants.some((p) => p.executionPending === true)) {
    return tr('A reunião precisa estar encerrada sem execução pendente.');
  }
  if (action.requiresAuthorization) {
    const approval = meeting.approvals.find((a) => a.kind === 'action' && a.subject === action.id)
      ?? (action.approvalId ? meeting.approvals.find((a) => a.id === action.approvalId) : undefined);
    if (!approval) return tr('Aguardando registro de aprovação da ação.');
    if (approval.status === 'pending') return tr('Aguardando aprovação da ação.');
    if (approval.status !== 'approved') return tr('Aprovação da ação recusada.');
  }
  if (action.decisionId) {
    const decision = meeting.decisions.find((d) => d.id === action.decisionId);
    if (decision?.status === 'proposed') return tr('Aguardando aprovação da decisão vinculada.');
    if (decision?.status === 'rejected') return tr('Decisão vinculada rejeitada.');
  }
  return undefined;
}

export function meetingCanHandOff(meeting: MeetingRecord, action: MeetingAction): boolean {
  return meetingActionBlockReason(meeting, action) === undefined;
}
