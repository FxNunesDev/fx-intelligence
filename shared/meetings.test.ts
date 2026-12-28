import { describe, expect, it } from 'vitest';
import {
  MEETING_LIMITS_DEFAULT,
  MEETING_LIMITS_HARD,
  buildMeetingSummary,
  computeMeetingCost,
  meetingCostKindFor,
  parseMeetingRequestBlock,
  parseMeetingTurn,
  resolveCatalogPrice,
  validateMeetingAgenda,
  validateMeetingLimits,
  type MeetingParticipant,
  type MeetingRecord,
} from './meetings';

describe('Sala de Reunião — contratos e parser', () => {
  it('MR-S01: limites padrão e tetos rígidos', () => {
    const defaults = validateMeetingLimits(undefined);
    expect(defaults.ok).toBe(true);
    if (defaults.ok) {
      expect(defaults.limits.maxParticipants).toBe(MEETING_LIMITS_DEFAULT.maxParticipants);
      expect(defaults.limits.maxRounds).toBe(3);
      expect(defaults.limits.maxDurationMs).toBe(10 * 60_000);
      expect(defaults.limits.maxParallel).toBe(1);
    }
    const overRounds = validateMeetingLimits({ maxRounds: MEETING_LIMITS_HARD.maxRounds + 1 });
    expect(overRounds.ok).toBe(false);
    const overPeople = validateMeetingLimits({ maxParticipants: MEETING_LIMITS_HARD.maxParticipants + 1 });
    expect(overPeople.ok).toBe(false);
    const bad = validateMeetingLimits({ maxRounds: 0 });
    expect(bad.ok).toBe(false);
    const custom = validateMeetingLimits({ maxRounds: 2, maxDurationMs: 20 * 60_000, maxCostUsd: 0.5 });
    expect(custom).toMatchObject({ ok: true, limits: { maxRounds: 2, maxDurationMs: 20 * 60_000, maxCostUsd: 0.5 } });
  });

  it('MR-S02: agenda exige objetivo e pauta e normaliza listas', () => {
    expect(validateMeetingAgenda({ objective: 'Objetivo' }).ok).toBe(false);
    expect(validateMeetingAgenda({ objective: 'Objetivo', topics: [] }).ok).toBe(false);
    const ok = validateMeetingAgenda({
      objective: '  Planejar X ',
      topics: 'Tópico 1\n- Tópico 2',
      requiredOutputs: ['propostas', 'decisoes', 'invalido'],
    });
    expect(ok).toMatchObject({
      ok: true,
      agenda: { objective: 'Planejar X', topics: ['Tópico 1', 'Tópico 2'], requiredOutputs: ['propostas', 'decisoes'] },
    });
  });

  it('MR-S03: parser extrai bloco estruturado e faz fallback para texto puro', () => {
    const raw = [
      'Minha fala curta.',
      '```reuniao',
      JSON.stringify({
        fala: 'Fala estruturada',
        propostas: [{ titulo: 'P1', texto: 'Texto P1', justificativa: 'Porque sim' }],
        divergencias: [{ topico: 'Prazo', posicao: 'curto', severidade: 'alta' }],
        evidencias: ['notas/projeto.md', 'C:\\segredo\\arquivo.txt', '\\\\servidor\\share\\x'],
        decisoes: [{ titulo: 'D1', texto: 'Aprovar' }],
        tarefas: [{ titulo: 'T1', descricao: 'Fazer', diretorId: 'local', modo: 'build', prioridade: 'high', requerAutorizacao: true }],
        voto: { propostaRef: 'P1', valor: 'sim' },
      }),
      '```',
    ].join('\n');
    const parsed = parseMeetingTurn(raw);
    expect(parsed.parse).toBe('structured');
    expect(parsed.structured.fala).toBe('Fala estruturada');
    expect(parsed.structured.propostas[0]).toMatchObject({ titulo: 'P1', texto: 'Texto P1' });
    expect(parsed.structured.divergencias[0]).toMatchObject({ topico: 'Prazo', severidade: 'alta' });
    // Evidências absolutas/UNC são descartadas; relativas ficam.
    expect(parsed.structured.evidencias).toEqual(['notas/projeto.md']);
    expect(parsed.structured.decisoes[0]).toMatchObject({ titulo: 'D1' });
    expect(parsed.structured.tarefas[0]).toMatchObject({ titulo: 'T1', modo: 'build', prioridade: 'high' });
    expect(parsed.structured.voto).toEqual({ propostaRef: 'P1', valor: 'sim' });

    const fallback = parseMeetingTurn('Só texto livre, sem bloco.');
    expect(fallback.parse).toBe('fallback');
    expect(fallback.structured.fala).toContain('texto livre');
    expect(fallback.structured.propostas).toEqual([]);

    const invalidBlock = parseMeetingTurn('Fala\n```reuniao\n{ json quebrado }\n```');
    expect(invalidBlock.parse).toBe('fallback');

    // Tarefa sem modo explícito default é plan (somente leitura).
    const planDefault = parseMeetingTurn('```reuniao\n{"fala":"x","tarefas":[{"titulo":"Ler","descricao":"Ler docs"}]}\n```');
    expect(planDefault.structured.tarefas[0]).toMatchObject({ modo: 'plan', prioridade: 'medium' });
  });

  it('MR-S04: pedido de reunião proposto por diretor', () => {
    const reply = [
      'Posso organizar uma reunião.',
      '```reuniao',
      JSON.stringify({ titulo: 'Alinhamento', objetivo: 'Decidir prioridade', pauta: ['Prazo', 'Custo'], participantes: ['ATLAS', { kind: 'specialist', refId: 'esp-free' }] }),
      '```',
    ].join('\n');
    const parsed = parseMeetingRequestBlock(reply);
    expect(parsed.rest).toBe('Posso organizar uma reunião.');
    expect(parsed.request).toMatchObject({ title: 'Alinhamento', objective: 'Decidir prioridade', topics: ['Prazo', 'Custo'] });
    expect(parsed.request?.participants).toHaveLength(2);
    expect(parseMeetingRequestBlock('Sem bloco').request).toBeUndefined();
  });

  it('MR-S05: custo classifica grátis/pago/Codex/desconhecido sem inventar zero', () => {
    expect(resolveCatalogPrice({ price: 'free' })).toBe('free');
    expect(resolveCatalogPrice({ free: true, cost: { input: 0, output: 0 } })).toBe('free');
    expect(resolveCatalogPrice({ cost: { input: 1, output: 2 } })).toBe('paid');
    expect(resolveCatalogPrice({ free: false })).toBe('paid');
    expect(resolveCatalogPrice({})).toBe('unknown');
    expect(meetingCostKindFor('opencode', 'free')).toBe('free');
    expect(meetingCostKindFor('opencode', 'paid')).toBe('paid');
    expect(meetingCostKindFor('opencode', 'unknown')).toBe('unknown');
    expect(meetingCostKindFor('codex', 'unknown')).toBe('codex-plan');

    const participants = [
      { id: 'p1', cost: 0.25, tokensIn: 10, tokensOut: 4, status: 'spoke', costReported: true },
      { id: 'p2', status: 'spoke', costReported: false },
      { id: 'p3', status: 'ready' },
    ] as unknown as MeetingParticipant[];
    const partial = computeMeetingCost(participants);
    expect(partial).toMatchObject({ totalCost: 0.25, tokensIn: 10, tokensOut: 4, source: 'partial' });
    expect(computeMeetingCost([participants[2]])).toMatchObject({ source: 'not-informed' });
    expect(computeMeetingCost([])).toMatchObject({ source: 'not-informed' });
    // Grátis sem custo informado não vira zero.
    expect(computeMeetingCost([{ ...participants[0], cost: undefined, tokensIn: undefined, tokensOut: undefined, costReported: false }])).toMatchObject({ source: 'not-informed' });
  });

  it('MR-S06: ata determinística lista participantes, propostas, divergências, decisões, tarefas e consumo', () => {
    const record = {
      title: 'Reunião X',
      status: 'closed',
      agenda: { objective: 'Objetivo', topics: ['T1'], successCriteria: [], constraints: [], requiredOutputs: ['propostas'] },
      participants: [
        { id: 'p1', name: 'Ana', pcName: 'NOTEBOOK', engine: 'codex', modelID: 'gpt', costKind: 'codex-plan', status: 'spoke', cost: 0.5, tokensIn: 5, tokensOut: 2 },
      ],
      proposals: [{ id: 'pr1', round: 1, authorParticipantId: 'p1', title: 'Proposta', text: 'Fazer X', status: 'accepted' }],
      divergences: [{ id: 'd1', round: 1, topic: 'Prazo', severity: 'alta', positions: [{ participantId: 'p1', text: 'curto' }] }],
      decisions: [{ id: 'dec1', title: 'Decisão 1', text: 'Aprovada', status: 'approved', requiresHumanApproval: true, approvedBy: 'ceo-local' }],
      actions: [{ id: 'a1', title: 'Tarefa 1', description: 'Desc', ownerDirectorId: 'local', pc: 'local', project: 'C:/p', mode: 'plan', priority: 'low', requiresAuthorization: false, status: 'proposed', createdAt: 1 }],
      cost: { totalCost: 0.5, tokensIn: 5, tokensOut: 2, byParticipant: [{ participantId: 'p1', cost: 0.5, tokensIn: 5, tokensOut: 2 }], source: 'partial' },
      contextSnapshot: { available: true, citations: [{ path: 'notas/x.md', project: 'P' }], text: 'ctx', truncated: false },
    } as unknown as MeetingRecord;
    const summary = buildMeetingSummary({ ...record, closingReason: 'criteria-met' });
    expect(summary.closingReason).toBe('criteria-met');
    expect(summary.text).toContain('# Reunião: Reunião X');
    expect(summary.text).toContain('Ana');
    expect(summary.text).toContain('Proposta');
    expect(summary.text).toContain('Prazo');
    expect(summary.text).toContain('Decisão 1');
    expect(summary.text).toContain('Tarefa 1');
    expect(summary.text).toContain('Fonte: partial');
    expect(summary.decisions).toEqual(['approved: Decisão 1']);
    expect(summary.nextSteps[0]).toContain('Tarefa 1');
  });
});
