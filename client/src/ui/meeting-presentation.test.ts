import { describe, expect, it } from 'vitest';
import type { MeetingAction, MeetingRecord } from '../../../shared/meetings';
import {
  meetingActionBlockReason,
  meetingAtaText,
  meetingCanHandOff,
  meetingOptionCostLabel,
  meetingOverview,
  meetingStatusLabel,
  meetingUiActions,
} from './meeting-presentation';

function action(patch: Partial<MeetingAction> = {}): MeetingAction {
  return {
    id: 'mt_1_act1',
    title: 'Revisar proposta',
    description: 'Levar a proposta ao diretor',
    ownerDirectorId: 'local',
    pc: 'local',
    project: 'C:\\Projetos\\portal_gestor',
    mode: 'plan',
    priority: 'low',
    requiresAuthorization: false,
    status: 'proposed',
    createdAt: 1,
    ...patch,
  };
}

function meeting(patch: Partial<MeetingRecord> = {}): MeetingRecord {
  return {
    version: 1,
    id: 'mt_1',
    title: 'Piloto Portal',
    createdBy: 'human',
    integrationMode: 'catalog',
    projectId: 'prj_00000000-0000-4000-8000-0000000000b1',
    projectName: 'Portal Gestor',
    createdAt: 1,
    updatedAt: 2,
    status: 'running',
    phase: 'round',
    currentRound: 1,
    agenda: { objective: 'Testar', topics: ['T1'], successCriteria: [], constraints: [], requiredOutputs: ['propostas'] },
    limits: {
      maxRounds: 2, speechTimeoutMs: 120_000, maxDurationMs: 480_000, maxParticipants: 2,
      maxSpeechChars: 2_000, maxContextChars: 2_500, maxParallel: 1,
    },
    costPolicy: 'free-only',
    participants: [
      {
        id: 'p1', kind: 'specialist', refId: 'investigacao', name: 'Investigadora', pc: 'local', pcName: 'NOTEBOOK',
        role: 'participant', project: 'C:\\Portal', engine: 'opencode', modelID: 'deepseek-v4.1-flash-free',
        providerID: 'opencode', effort: 'default', costPolicy: 'free-only', costKind: 'free', status: 'spoke', ephemeral: true,
      },
      {
        id: 'p2', kind: 'specialist', refId: 'revisao', name: 'Revisora', pc: 'local', pcName: 'NOTEBOOK',
        role: 'participant', project: 'C:\\Portal', engine: 'opencode', modelID: 'muse-ember-1.1-free',
        providerID: 'opencode', effort: 'default', costPolicy: 'free-only', costKind: 'free', status: 'ready', ephemeral: true,
      },
    ],
    contextRequests: [],
    messages: [
      { id: 'm1', meetingId: 'mt_1', round: 1, phase: 'round', participantId: 'p1', role: 'participant', kind: 'argument', text: 'Fala 1', at: 1, costKind: 'free', cost: 0 },
    ],
    proposals: [{ id: 'pr1', round: 1, authorParticipantId: 'p1', title: 'Proposta', text: 'Texto', status: 'open' }],
    divergences: [],
    decisions: [{ id: 'd1', title: 'Aprovar', text: 'Texto', status: 'proposed', requiresHumanApproval: true }],
    actions: [action({ decisionId: 'd1', priority: 'high', requiresAuthorization: true })],
    approvals: [{ id: 'a1', meetingId: 'mt_1', kind: 'action', subject: 'mt_1_act1', details: 'Ação', status: 'pending', requestedAt: 1 }],
    cost: { totalCost: 0, tokensIn: 10, tokensOut: 5, byParticipant: [], source: 'reported' },
    ...patch,
  };
}

describe('apresentação operacional da SL REUNIÃO', () => {
  it('resume estado, rodada atual, participantes, custos e pendências sem esconder dados', () => {
    const overview = meetingOverview(meeting());
    expect(overview).toMatchObject({
      status: 'em andamento', round: 1, maxRounds: 2, roundText: '1/2',
      participantsTotal: 2, participantsSpokeCurrentRound: 1,
      proposalsCount: 1, decisionsCount: 1, pendingDecisions: 1,
      actionsCount: 1, pendingApprovals: 1, ataReady: false, paused: false,
    });
    expect(overview.participantsText).toContain('falaram nesta rodada 1/2');
    expect(overview.costText).toContain('US$ 0.0000');
    expect(overview.tokensText).toBe('10/5');
    expect(meetingStatusLabel('paused')).toBe('pausada');
  });

  it('destaca pausa, encerramento pendente, ata disponível e motivo de encerramento', () => {
    const paused = meetingOverview(meeting({ status: 'paused' }));
    expect(paused.paused).toBe(true);
    expect(paused.statusDetail).toMatch(/retome ou encerre/i);
    const closing = meetingOverview(meeting({
      status: 'closing', closingReason: 'user-stopped', executionPending: true,
      cost: { byParticipant: [], source: 'not-informed' },
    }));
    expect(closing.closing).toBe(true);
    expect(closing.executionPending).toBe(true);
    expect(closing.closingReason).toBe('encerrada pelo operador');
    expect(closing.costText).toContain('not-informed');
    const closed = meeting({ status: 'closed', summary: { text: '# Ata\nDecisão aprovada', decisions: [], nextSteps: [], closingReason: 'criteria-met' } });
    expect(meetingOverview(closed).ataReady).toBe(true);
    expect(meetingAtaText(closed)).toContain('Decisão aprovada');
    expect(meetingAtaText(meeting())).toBe('');
  });

  it('lista ações conforme o estado: iniciar/editar/cancelar, pausar/retomar/encerrar e arquivar', () => {
    expect(meetingUiActions({ status: 'draft' })).toEqual(['start', 'edit', 'cancel']);
    expect(meetingUiActions({ status: 'running' })).toEqual(['pause', 'stop']);
    expect(meetingUiActions({ status: 'paused' })).toEqual(['resume', 'stop']);
    expect(meetingUiActions({ status: 'closed' })).toEqual(['archive']);
    expect(meetingUiActions({ status: 'closed', archivedAt: 10 })).toEqual([]);
    expect(meetingUiActions({ status: 'closing' })).toEqual([]);
  });

  it('bloqueia encaminhamento até aprovar ação e decisão vinculada e libera após aprovação', () => {
    const m = meeting({ status: 'closed' });
    const a = m.actions[0];
    expect(meetingCanHandOff(m, a)).toBe(false);
    expect(meetingActionBlockReason(m, a)).toMatch(/Aguardando aprovação da ação/);
    const actionApproved: MeetingRecord = {
      ...m,
      approvals: [{ ...m.approvals[0], status: 'approved', decidedAt: 2, decidedBy: 'ceo' }],
    };
    expect(meetingActionBlockReason(actionApproved, a)).toMatch(/Aguardando aprovação da decisão vinculada/);
    const allApproved: MeetingRecord = {
      ...actionApproved,
      decisions: actionApproved.decisions.map((d) => ({ ...d, status: 'approved', approvedBy: 'ceo', approvedAt: 3 })),
    };
    expect(meetingCanHandOff(allApproved, a)).toBe(true);
    expect(meetingCanHandOff(allApproved, { ...a, status: 'handed-off', handedOffAt: 4 })).toBe(true);
  });

  it('mostra política do perfil em vez de preço desconhecido quando o preço é validado ao adicionar', () => {
    expect(meetingOptionCostLabel({ kind: 'specialist', engine: 'opencode', costKind: 'unknown', costPolicy: 'free-only' }))
      .toContain('free-only');
    expect(meetingOptionCostLabel({ kind: 'specialist', engine: 'opencode', costKind: 'free' })).toBe('gratuito confirmado');
    expect(meetingOptionCostLabel({ kind: 'director', engine: 'codex', costKind: 'codex-plan' })).toBe('Codex do plano');
    expect(meetingOptionCostLabel({ kind: 'specialist', engine: 'opencode', costKind: 'paid' })).toBe('pago');
  });
});
