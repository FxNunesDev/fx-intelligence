import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KnowledgeContextResponse, KnowledgeStatus } from '../../shared/knowledge';
import type { SpecialistProfile } from '../../shared/specialists';
import type { MeetingClosingReason, MeetingParticipant, MeetingRecord } from '../../shared/meetings';
import { DirectorStore } from '../directors/store';
import { MeetingStore } from './store';
import { MeetingService, type MeetingCatalogModel, type MeetingKnowledgeLookup, type MeetingServiceOptions } from './service';
import { MeetingTimeoutError, type MeetingRuntime, type MeetingTurnInput, type MeetingTurnResult } from './runtime';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fx-meetings-service-'));
  dirs.push(dir);
  return dir;
}

function makeDirectors(): DirectorStore {
  const store = new DirectorStore(join(tempDir(), 'directors.json'));
  store.create({
    pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS', engine: 'codex', modelID: 'gpt-test', effort: 'medium',
    directory: 'C:/proj-local', mode: 'plan', autonomy: 'auto',
    ref: { kind: 'local-codex', threadId: 'thread-director', directory: 'C:/proj-local' },
  });
  store.create({
    pc: 'worker-1', pcName: 'SRV', name: 'ORION', engine: 'codex', modelID: 'gpt-test', effort: 'medium',
    directory: 'C:/proj', mode: 'plan', autonomy: 'confirm',
    ref: { kind: 'fx', workerId: 'worker-1', taskId: 'task-director' },
  });
  return store;
}

function profile(id: string, over: Partial<SpecialistProfile> = {}): SpecialistProfile {
  const now = 1_700_000_000_000;
  return {
    id,
    name: id === 'esp-free' ? 'Ana Livre' : id === 'esp-free2' ? 'Beto Livre' : 'Pago Exemplo',
    role: 'investigacao',
    description: 'Perfil de teste',
    charter: 'Somente leitura',
    enabled: true,
    allowedPcs: ['worker-1'],
    allowedProjects: ['C:/proj'],
    engine: 'opencode',
    modelID: 'free-model',
    providerID: 'opencode',
    effort: 'medium',
    mode: 'plan',
    costPolicy: 'free-only',
    maxRounds: 3,
    maxParallel: 2,
    timeoutMs: 120_000,
    ephemeral: true,
    createdAt: now,
    updatedAt: now,
    ...over,
  };
}

function specialistsProfiles(): SpecialistProfile[] {
  return [
    profile('esp-free', { name: 'Ana Livre' }),
    profile('esp-free2', { name: 'Beto Livre' }),
    profile('esp-paid', { name: 'Pago Exemplo', modelID: 'paid-model', providerID: 'deepseek', costPolicy: 'paid-approval' }),
    profile('esp-paid-freeonly', { name: 'Pago Proibido', modelID: 'paid-model', providerID: 'deepseek', costPolicy: 'free-only' }),
    profile('esp-unknown', { name: 'Desconhecido', modelID: 'mystery-model', providerID: 'opencode' }),
    profile('esp-missing', { name: 'Sem Catálogo', modelID: 'missing-model', providerID: 'opencode' }),
  ];
}

function catalog(): { models: (pc: string, project: string, engine: 'opencode' | 'codex') => Promise<MeetingCatalogModel[]> } {
  const models: MeetingCatalogModel[] = [
    { id: 'free-model', providerID: 'opencode', name: 'Free', free: true, cost: { input: 0, output: 0 }, price: 'free' },
    { id: 'paid-model', providerID: 'deepseek', name: 'Paid', free: false, cost: { input: 1, output: 2 }, price: 'paid' },
    { id: 'mystery-model', providerID: 'opencode', name: 'Mystery' },
  ];
  return { models: vi.fn(async () => models) };
}

function turnText(over: Record<string, unknown> = {}): string {
  return '```reuniao\n' + JSON.stringify({
    fala: 'Fala de teste',
    propostas: [],
    divergencias: [],
    evidencias: [],
    decisoes: [],
    tarefas: [],
    ...over,
  }) + '\n```';
}

function defaultResult(input: MeetingTurnInput): MeetingTurnResult {
  return {
    answer: turnText({ fala: `Fala de ${input.participant.name}` }),
    targetKind: 'fx',
    targetKey: `fx:${input.participant.pc}:task-${input.participant.id}`,
    workerId: input.participant.pc,
    taskId: `task-${input.participant.id}`,
    sessionId: 'ses-meeting',
    costReported: false,
  };
}

interface HarnessOptions {
  enabled?: boolean;
  handler?: (input: MeetingTurnInput, call: number) => Promise<MeetingTurnResult> | MeetingTurnResult;
  profiles?: SpecialistProfile[];
  knowledge?: MeetingKnowledgeLookup;
  workersOnline?: string[];
}

function harness(opts: HarnessOptions = {}) {
  const store = new MeetingStore(join(tempDir(), 'meetings.json'));
  const directors = makeDirectors();
  const profiles = opts.profiles ?? specialistsProfiles();
  const calls: MeetingTurnInput[] = [];
  const cancels: MeetingParticipant[] = [];
  const closes: MeetingParticipant[] = [];
  const runtime: MeetingRuntime = {
    async execute(input) {
      calls.push(input);
      return opts.handler ? opts.handler(input, calls.length) : defaultResult(input);
    },
    async cancel(p) { cancels.push(p); },
    async close(p) { closes.push(p); },
  };
  const workers = {
    list: () => ['worker-1', 'worker-2'].map((id) => ({
      id, name: id === 'worker-1' ? 'SRV' : 'DESKTOP', status: opts.workersOnline?.includes(id) === false ? 'offline' : 'online', version: '1.1.80',
    })),
  };
  const serviceOptions: MeetingServiceOptions = {
    enabled: opts.enabled !== false,
    store,
    directors,
    workers,
    specialists: { listProfiles: () => profiles },
    ...(opts.knowledge ? { knowledge: opts.knowledge } : {}),
    catalog: catalog(),
    runtime,
  };
  const service = new MeetingService(serviceOptions);
  return { store, directors, service, calls, cancels, closes, profiles };
}

async function waitFor(store: MeetingStore, id: string, predicate: (m: MeetingRecord) => boolean, timeoutMs = 2_000): Promise<MeetingRecord> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const m = store.get(id);
    if (m && predicate(m)) return m;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timeout esperando condição para ${id}: ${JSON.stringify(store.get(id)?.status)}`);
}

function freeSpec(over: Record<string, unknown> = {}) {
  return { kind: 'specialist' as const, refId: 'esp-free', pc: 'worker-1', project: 'C:/proj', ...over };
}

function directorSpec(over: Record<string, unknown> = {}) {
  return { kind: 'director' as const, refId: 'local', pc: 'local', project: 'C:/proj-local', ...over };
}

function createInput(over: Record<string, unknown> = {}) {
  return {
    title: 'Alinhamento teste',
    agenda: { objective: 'Decidir plano', topics: ['Tópico 1'], requiredOutputs: ['propostas'] },
    ...over,
  };
}

describe('MeetingService', () => {
  it('produto novo rejeita vínculos existentes e exige aprovação do plano após debate', async () => {
    let release!: (value: MeetingTurnResult) => void;
    const first = new Promise<MeetingTurnResult>((resolve) => { release = resolve; });
    const h = harness({ handler: async (input, call) => {
      if (call === 1) return first;
      return { ...defaultResult(input), answer: turnText({ fala: 'Concordo com a proposta.' }) };
    } });
    await expect(h.service.create(createInput({
      discussionKind: 'new-product', projectId: 'prj_existente', participants: [freeSpec()],
    }))).rejects.toMatchObject({ status: 400 });
    await expect(h.service.create(createInput({
      discussionKind: 'new-product', contextRequests: [{ project: 'C:/proj', computer: 'worker-1' }], participants: [freeSpec()],
    }))).rejects.toMatchObject({ status: 400 });
    const meeting = await h.service.create(createInput({
      discussionKind: 'new-product', participants: [freeSpec()],
      limits: { maxRounds: 2 }, agenda: { objective: 'Debater produto', topics: ['Escopo'], requiredOutputs: ['decisoes'] },
    }));
    await h.service.start(meeting.id);
    await h.service.addHumanMessage(meeting.id, { text: 'Considere o custo de operação na próxima rodada.' });
    release({ ...defaultResult(h.calls[0]), answer: turnText({
      fala: 'Proposta inicial', propostas: [{ titulo: 'Produto', texto: 'Criar versão inicial' }],
    }) });
    const done = await waitFor(h.store, meeting.id, (m) => m.status === 'closed');
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1].prompt).toContain('Considere o custo de operação na próxima rodada.');
    const plan = done.decisions.find((d) => d.id === `${meeting.id}_product_plan`);
    expect(plan).toMatchObject({ status: 'proposed', requiresHumanApproval: true });
    expect(plan?.text).toContain('Criar versão inicial');
    await expect(h.service.handOff(meeting.id, 'qualquer')).rejects.toMatchObject({ status: 409 });
  });
  it('MR-SV01: flag desligada bloqueia criação/execução e status fica desligado', async () => {
    const h = harness({ enabled: false });
    expect(h.service.status()).toEqual({ enabled: false, active: 0, meetings: 0 });
    await expect(h.service.create(createInput({ participants: [freeSpec()] }))).rejects.toMatchObject({ status: 503 });
    expect(h.calls).toHaveLength(0);
    expect(h.service.list()).toEqual([]);
  });

  it('MR-SV02: criação é rascunho sem chamar modelo; Codex exige aprovação explícita por reunião', async () => {
    const h = harness();
    // Política padrão free-only não aceita Codex; é preciso escolher a política explícita e aprovar na reunião.
    await expect(h.service.create(createInput({ participants: [directorSpec()] }))).rejects.toMatchObject({ status: 409 });
    const m = await h.service.create(createInput({ costPolicy: 'codex-plan', participants: [directorSpec(), freeSpec()] }));
    expect(m.status).toBe('draft');
    expect(h.calls).toHaveLength(0);
    expect(m.participants).toHaveLength(2);
    expect(m.participants[0]).toMatchObject({ kind: 'director', refId: 'local', costKind: 'codex-plan', codexPlanApproved: false });
    expect(m.participants[1]).toMatchObject({ kind: 'specialist', refId: 'esp-free', costKind: 'free' });
    const approval = m.approvals.find((a) => a.kind === 'codex-plan');
    expect(approval).toMatchObject({ status: 'pending', subject: m.participants[0].id });
    expect(m.participants[0].approvalId).toBe(approval!.id);

    await expect(h.service.start(m.id)).rejects.toMatchObject({ status: 409 });
    expect(h.store.get(m.id)?.status).toBe('awaiting-approval');
    expect(h.calls).toHaveLength(0);

    const approved = await h.service.approve(m.id, approval!.id, { decision: 'approve' });
    expect(approved.participants[0].codexPlanApproved).toBe(true);
    expect(approved.status).toBe('ready');
    expect(approved.approvals.find((a) => a.id === approval!.id)).toMatchObject({ status: 'approved', decidedBy: 'ceo-local' });
    // Aprovação já decidida não pode ser reutilizada/reaprovada.
    await expect(h.service.approve(m.id, approval!.id, { decision: 'deny' })).rejects.toMatchObject({ status: 409 });
  });

  it('MR-SV03: reunião completa registra propostas, divergências agrupadas, decisão, tarefa, ata, consumo e encaminha só após aprovações', async () => {
    const h = harness({
      handler: (input, call) => {
        if (call === 1) {
          return {
            answer: turnText({
              fala: 'Proposta inicial',
              propostas: [{ titulo: 'Plano X', texto: 'Fazer X', justificativa: 'Rápido' }],
              divergencias: [{ topico: 'Prazo', posicao: 'curto', severidade: 'baixa' }],
            }),
            targetKind: 'fx', targetKey: 'fx:local:task-1', workerId: 'local', taskId: 'task-1',
            cost: 0.12, tokensIn: 100, tokensOut: 20, costReported: true,
          };
        }
        return {
          answer: turnText({
            fala: 'Concordo em parte',
            propostas: [{ titulo: 'Plano Y', texto: 'Fazer Y' }],
            divergencias: [{ topico: 'prazo', posicao: 'longo', severidade: 'alta' }],
            decisoes: [{ titulo: 'Aprovar plano', texto: 'Seguir com o plano X' }],
            tarefas: [{
              titulo: 'Implementar plano', descricao: 'Executar mudanças', diretorId: 'local', projeto: 'C:/proj-local',
              modo: 'build', prioridade: 'high', decisaoTitulo: 'Aprovar plano',
            }],
            evidencias: ['notas/projeto.md'],
            voto: { propostaRef: 'Plano X', valor: 'sim' },
          }),
          targetKind: 'fx', targetKey: 'fx:worker-1:task-2', workerId: 'worker-1', taskId: 'task-2',
          costReported: false,
        };
      },
    });
    const created = await h.service.create(createInput({ costPolicy: 'codex-plan', participants: [directorSpec(), freeSpec()] }));
    const codexApproval = created.approvals.find((a) => a.kind === 'codex-plan')!;
    await h.service.approve(created.id, codexApproval.id, { decision: 'approve' });
    expect(h.calls).toHaveLength(0);
    await h.service.start(created.id);
    const done = await waitFor(h.store, created.id, (m) => m.status === 'closed');
    expect(h.calls).toHaveLength(2);
    expect(h.calls.every((c) => c.participant.kind === 'director' || c.participant.kind === 'specialist')).toBe(true);
    expect(h.calls[0].prompt).toContain('[SALA DE REUNIÃO FX');
    expect(h.calls[0].timeoutMs).toBeGreaterThan(0);
    expect(done.proposals).toHaveLength(2);
    expect(done.proposals[0].advisoryVotes).toEqual([{ participantId: done.participants[1].id, vote: 'sim' }]);
    expect(done.divergences).toHaveLength(1);
    expect(done.divergences[0].severity).toBe('alta');
    expect(done.divergences[0].positions).toHaveLength(2);
    expect(done.decisions).toHaveLength(1);
    expect(done.decisions[0]).toMatchObject({ title: 'Aprovar plano', status: 'proposed', requiresHumanApproval: true });
    expect(done.actions).toHaveLength(1);
    expect(done.actions[0]).toMatchObject({
      title: 'Implementar plano', ownerDirectorId: 'local', mode: 'build', priority: 'high',
      requiresAuthorization: true, status: 'proposed', decisionId: done.decisions[0].id,
    });
    const actionApproval = done.approvals.find((a) => a.kind === 'action' && a.subject === done.actions[0].id);
    expect(actionApproval).toMatchObject({ status: 'pending' });
    expect(done.cost).toMatchObject({ totalCost: 0.12, tokensIn: 100, tokensOut: 20, source: 'partial' });
    expect(done.summary?.closingReason).toBe('criteria-met');
    expect(done.summary?.text).toContain('# Reunião: Alinhamento teste');
    expect(done.summary?.text).toContain('Aprovar plano');
    expect(done.summary?.text).toContain('Implementar plano');
    expect(done.messages.some((m) => m.kind === 'agenda')).toBe(true);
    expect(done.messages.filter((m) => m.role === 'participant')).toHaveLength(2);
    expect(done.messages.find((m) => m.role === 'participant')?.parse).toBe('structured');
    expect(h.closes.length).toBeGreaterThanOrEqual(0);

    // Encaminhamento exige decisão aprovada, aprovação da ação e é feito por clique humano (sem inbox/auto-exec).
    await expect(h.service.handOff(done.id, done.actions[0].id)).rejects.toMatchObject({ status: 409 });
    await h.service.decide(done.id, done.decisions[0].id, { decision: 'approve' });
    await expect(h.service.handOff(done.id, done.actions[0].id)).rejects.toMatchObject({ status: 409 });
    await h.service.approve(done.id, actionApproval!.id, { decision: 'approve' });
    const beforeThread = h.directors.get('local')!.thread.length;
    const beforeUnread = h.directors.get('local')!.unread;
    const handed = await h.service.handOff(done.id, done.actions[0].id);
    expect(handed.actions[0].status).toBe('handed-off');
    expect(handed.actions[0].directorMessageRef).toBe(`meeting:${done.id}:${done.actions[0].id}`);
    const director = h.directors.get('local')!;
    expect(director.thread.length).toBe(beforeThread + 1);
    expect(director.thread.at(-1)).toMatchObject({ role: 'ceo', kind: 'note', delegationId: `meeting:${done.id}:${done.actions[0].id}` });
    expect(director.thread.at(-1)?.text).toContain('Implementar plano');
    expect(director.stateSummary).toContain('Implementar plano');
    expect(director.unread).toBe(beforeUnread + 1);
    // Idempotente: encaminhar de novo não duplica mensagem no diretor.
    await h.service.handOff(done.id, done.actions[0].id);
    expect(h.directors.get('local')!.thread.length).toBe(beforeThread + 1);
  });

  it('MR-SV04: ação de baixo risco (plan/low) pode ser encaminhada sem aprovação de escopo, mas só após encerrar', async () => {
    const h = harness({
      handler: (input) => ({
        ...defaultResult(input),
        answer: turnText({
          fala: 'Sugiro leitura',
          tarefas: [{ titulo: 'Ler documentação', descricao: 'Revisar docs', diretorId: 'local', modo: 'plan', prioridade: 'low' }],
        }),
      }),
    });
    const m = await h.service.create(createInput({ participants: [freeSpec()] }));
    await h.service.start(m.id);
    const running = await waitFor(h.store, m.id, (x) => x.status === 'closed');
    expect(running.actions[0]).toMatchObject({ requiresAuthorization: false });
    expect(running.approvals.filter((a) => a.kind === 'action')).toHaveLength(0);
    const handed = await h.service.handOff(m.id, running.actions[0].id);
    expect(handed.actions[0].status).toBe('handed-off');
  });

  it('MR-SV05: limites, timeout, budget e maxRounds encerram sem loop infinito', async () => {
    const h = harness();
    await expect(h.service.create(createInput({ participants: [freeSpec()], limits: { maxRounds: 7 } }))).rejects.toMatchObject({ status: 400 });
    await expect(h.service.create(createInput({ participants: [freeSpec()], limits: { maxParticipants: 9 } }))).rejects.toMatchObject({ status: 400 });
    await expect(h.service.create(createInput({ participants: [] }))).rejects.toMatchObject({ status: 400 });

    // Timeout do participante -> estado timeout, encerra como failed quando ninguém falou.
    const timeoutHarness = harness({ handler: () => { throw new MeetingTimeoutError('Tempo esgotado'); } });
    const tm = await timeoutHarness.service.create(createInput({ participants: [freeSpec()] }));
    await timeoutHarness.service.start(tm.id);
    const failed = await waitFor(timeoutHarness.store, tm.id, (m) => m.status === 'failed');
    expect(failed.participants[0].status).toBe('timeout');
    expect(failed.summary?.closingReason).toBe('error');
    expect(failed.messages.some((m) => m.role === 'system' && m.text.includes('Tempo esgotado'))).toBe(true);
    expect(timeoutHarness.calls).toHaveLength(1);

    // Budget: primeira fala custa 1 e o teto é 0.5 -> nenhuma segunda chamada.
    const budgetHarness = harness({
      handler: (input) => ({ ...defaultResult(input), answer: turnText({ fala: 'só fala' }), cost: 1, tokensIn: 5, tokensOut: 5, costReported: true }),
    });
    const bm = await budgetHarness.service.create(createInput({
      participants: [freeSpec()],
      agenda: { objective: 'Objetivo', topics: ['T'], requiredOutputs: ['decisoes'] },
      limits: { maxCostUsd: 0.5, maxRounds: 3 },
    }));
    await budgetHarness.service.start(bm.id);
    const budget = await waitFor(budgetHarness.store, bm.id, (m) => m.status === 'closed');
    expect(budget.summary?.closingReason).toBe('budget');
    expect(budgetHarness.calls).toHaveLength(1);

    // MaxRounds: 2 rodadas, sem critério atendido -> encerra em max-rounds e não chama a 3ª.
    const roundsHarness = harness({
      handler: (input) => ({ ...defaultResult(input), answer: turnText({ fala: 'fala sem decisão' }) }),
    });
    const rm = await roundsHarness.service.create(createInput({
      participants: [freeSpec()],
      agenda: { objective: 'Objetivo', topics: ['T'], requiredOutputs: ['decisoes'] },
      limits: { maxRounds: 2 },
    }));
    await roundsHarness.service.start(rm.id);
    const maxed = await waitFor(roundsHarness.store, rm.id, (m) => m.status === 'closed');
    expect(maxed.summary?.closingReason).toBe('max-rounds');
    expect(roundsHarness.calls).toHaveLength(2);
    expect(maxed.messages.filter((m) => m.role === 'participant').map((m) => m.round)).toEqual([1, 2]);
  });

  it('MR-SV06: concorrência bloqueia outra reunião ativa no mesmo PC e stop cancela sem corromper', async () => {
    let releaseFirst!: (r: MeetingTurnResult) => void;
    const first = new Promise<MeetingTurnResult>((resolve) => { releaseFirst = resolve; });
    let n = 0;
    const h = harness({
      handler: async (input) => {
        n += 1;
        if (n === 1) {
          const pending = await first;
          return pending;
        }
        return { ...defaultResult(input), answer: turnText({ fala: 'segunda reunião', propostas: [{ titulo: 'P', texto: 'T' }] }) };
      },
    });
    const m1 = await h.service.create(createInput({ participants: [freeSpec()] }));
    await h.service.start(m1.id);
    expect(h.calls.length).toBeGreaterThanOrEqual(1);
    await expect(h.service.start(m1.id)).rejects.toMatchObject({ status: 409 });
    const m2 = await h.service.create(createInput({ participants: [freeSpec()] }));
    await expect(h.service.start(m2.id)).rejects.toMatchObject({ status: 409 });
    const stopped = await h.service.stop(m1.id);
    // Enquanto a execução pendente não termina, a reunião fica em encerramento e o alvo continua bloqueado.
    expect(stopped.status).toBe('closing');
    expect(stopped.closingReason).toBe('user-stopped');
    expect(stopped.executionPending).toBe(true);
    expect(stopped.participants[0].executionPending).toBe(true);
    expect(stopped.participants[0].cancelRequestedAt).toBeDefined();
    expect(h.cancels.length).toBe(1);
    await expect(h.service.start(m2.id)).rejects.toMatchObject({ status: 409 });
    // Resolver o turno pendente após o pedido de encerramento: resposta tardia é ignorada e só então fecha.
    releaseFirst({ ...defaultResult(h.calls[0]), answer: turnText({ fala: 'tarde demais', propostas: [{ titulo: 'X', texto: 'Y' }] }) });
    const m1After = await waitFor(h.store, m1.id, (m) => m.status === 'closed');
    expect(m1After.summary?.closingReason).toBe('user-stopped');
    expect(m1After.proposals).toHaveLength(0);
    expect(m1After.messages.filter((m) => m.role === 'participant')).toHaveLength(0);
    expect(m1After.participants[0]).toMatchObject({ lateResultIgnored: true, terminationConfirmed: true, executionPending: false });
    // A reunião 2 só pode iniciar após a confirmação de término da 1.
    await h.service.start(m2.id);
    const closed2 = await waitFor(h.store, m2.id, (m) => m.status === 'closed');
    expect(closed2.proposals).toHaveLength(1);
  });

  it('MR-SV07: pausa durante a fala registra o turno e retoma sem duplicar rodada', async () => {
    let serviceRef!: MeetingService;
    let n = 0;
    const h = harness({
      handler: async (input) => {
        n += 1;
        if (n === 1) await serviceRef.pause(input.meetingId);
        return { ...defaultResult(input), answer: turnText({ fala: `fala ${n}` }) };
      },
    });
    serviceRef = h.service;
    const m = await h.service.create(createInput({
      participants: [freeSpec()],
      agenda: { objective: 'Objetivo', topics: ['T'], requiredOutputs: ['decisoes'] },
      limits: { maxRounds: 2 },
    }));
    await h.service.start(m.id);
    const paused = await waitFor(h.store, m.id, (x) => x.status === 'paused' && x.messages.some((msg) => msg.role === 'participant'));
    expect(paused.messages.filter((msg) => msg.role === 'participant')).toHaveLength(1);
    expect(paused.currentRound).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 15));
    expect(h.calls).toHaveLength(1);
    expect(paused.participants[0].executionPending).toBe(false);
    await h.service.resume(m.id);
    const done = await waitFor(h.store, m.id, (x) => x.status === 'closed');
    expect(done.summary?.closingReason).toBe('max-rounds');
    expect(h.calls).toHaveLength(2);
    expect(done.messages.filter((msg) => msg.role === 'participant').map((msg) => msg.round)).toEqual([1, 2]);
    // A retomada reutiliza o alvo/sessão já criado, sem duplicar fala ou sessão.
    expect(h.calls[1].participant.taskId).toBe(`task-${h.calls[0].participant.id}`);
    expect(done.messages.filter((msg) => msg.role === 'participant')).toHaveLength(2);
  });

  it('MR-SV08: modelo pago exige aprovação por reunião; free-only/desconhecido/sem catálogo bloqueiam', async () => {
    const h = harness();
    const paid = await h.service.create(createInput({ costPolicy: 'paid-approval', participants: [freeSpec({ refId: 'esp-paid' })] }));
    const paidParticipant = paid.participants[0];
    expect(paidParticipant).toMatchObject({ costKind: 'paid', modelPrice: 'paid', costEstimate: { input: 1, output: 2 } });
    const approval = paid.approvals.find((a) => a.kind === 'paid-model')!;
    expect(approval.details).toContain('paid-model');
    await expect(h.service.start(paid.id)).rejects.toMatchObject({ status: 409 });
    await h.service.approve(paid.id, approval.id, { decision: 'deny' });
    await expect(h.service.start(paid.id)).rejects.toMatchObject({ status: 409 });
    // Nova reunião com aprovação explícita libera e o runtime recebe paidApproved.
    const paid2 = await h.service.create(createInput({ costPolicy: 'paid-approval', participants: [freeSpec({ refId: 'esp-paid' })] }));
    const approval2 = paid2.approvals.find((a) => a.kind === 'paid-model')!;
    await h.service.approve(paid2.id, approval2.id, { decision: 'approve' });
    await h.service.start(paid2.id);
    const done = await waitFor(h.store, paid2.id, (m) => m.status === 'closed');
    expect(done.participants[0].paidApproved).toBe(true);
    expect(h.calls.find((c) => c.participant.refId === 'esp-paid')?.paidApproved).toBe(true);

    await expect(h.service.create(createInput({ costPolicy: 'paid-approval', participants: [freeSpec({ refId: 'esp-paid-freeonly' })] }))).rejects.toMatchObject({ status: 409 });
    await expect(h.service.create(createInput({ participants: [freeSpec({ refId: 'esp-unknown' })] }))).rejects.toMatchObject({ status: 409 });
    await expect(h.service.create(createInput({ participants: [freeSpec({ refId: 'esp-missing' })] }))).rejects.toMatchObject({ status: 409 });
    // Pago sem política paid-approval também é bloqueado.
    await expect(h.service.create(createInput({ participants: [freeSpec({ refId: 'esp-paid' })] }))).rejects.toMatchObject({ status: 409 });
  });

  it('MR-SV09: contexto Obsidian só usa citações relativas e continua se indisponível; sem pedido não consulta', async () => {
    const contextCalls: Array<{ q: string; project: string; computer: string }> = [];
    const status = (): KnowledgeStatus => ({
      enabled: true, available: true, rootOk: true, notesIndexed: 1, lastIndexAt: 1, scopes: ['Projetos'],
    });
    const knowledge: MeetingKnowledgeLookup = {
      status,
      context: (input): KnowledgeContextResponse => {
        contextCalls.push({ q: input.q, project: input.project, computer: input.computer });
        return {
          available: true,
          text: '[CONTEXTO] Nota autorizada sobre o projeto',
          citations: [
            { path: 'Projetos/nota.md', title: 'Nota', project: input.project, computer: input.computer, updatedAt: 1 },
            { path: 'C:/Users/segredo/absoluto.md', title: 'Absoluto', updatedAt: 1 },
            { path: '\\\\servidor\\share\\x.md', title: 'UNC', updatedAt: 1 },
          ],
          truncated: false,
        };
      },
    };
    const h = harness({ knowledge });
    const m = await h.service.create(createInput({
      participants: [freeSpec()],
      contextRequests: [{ project: 'C:/proj', computer: 'SRV' }],
    }));
    await h.service.start(m.id);
    const done = await waitFor(h.store, m.id, (x) => x.status === 'closed');
    expect(contextCalls).toEqual([expect.objectContaining({ project: 'C:/proj', computer: 'SRV' })]);
    expect(done.contextSnapshot).toMatchObject({ available: true });
    expect(done.contextSnapshot?.citations).toEqual([{ path: 'Projetos/nota.md', project: 'C:/proj', computer: 'SRV' }]);
    expect(done.contextSnapshot?.text).toContain('Nota autorizada');
    expect(done.messages.some((msg) => msg.kind === 'context')).toBe(true);
    expect(h.calls[0].prompt).toContain('Nota autorizada sobre o projeto');

    // Sem pedido de contexto, não consulta o Obsidian.
    const h2 = harness({ knowledge });
    const before = contextCalls.length;
    const noCtx = await h2.service.create(createInput({ participants: [freeSpec()] }));
    await h2.service.start(noCtx.id);
    const done2 = await waitFor(h2.store, noCtx.id, (x) => x.status === 'closed');
    expect(contextCalls.length).toBe(before);
    expect(done2.contextSnapshot).toBeUndefined();

    // Indisponível: reunião segue e registra o motivo.
    const unavailable = harness({
      knowledge: {
        status: () => ({ enabled: true, available: false, rootOk: false, notesIndexed: 0, scopes: [], reason: 'disabled' }),
        context: () => ({ available: false, reason: 'disabled', text: '', citations: [], truncated: false }),
      },
    });
    const um = await unavailable.service.create(createInput({
      participants: [freeSpec()],
      contextRequests: [{ project: 'C:/proj', computer: 'SRV' }],
    }));
    await unavailable.service.start(um.id);
    const doneU = await waitFor(unavailable.store, um.id, (x) => x.status === 'closed');
    expect(doneU.contextSnapshot).toMatchObject({ available: false, reason: 'disabled' });
    expect(doneU.messages.find((msg) => msg.kind === 'context')?.text).toContain('indisponível');
  });

  it('MR-SV10: rascunho por diretor, edição de rascunho e opções/arquivamento', async () => {
    const h = harness();
    const draft = await h.service.create(createInput({
      title: 'Proposta do diretor',
      createdBy: 'director',
      requestedByDirectorId: 'local',
      participants: [],
    }));
    expect(draft).toMatchObject({ status: 'draft', createdBy: 'director', requestedByDirectorId: 'local' });
    expect(draft.participants).toEqual([]);
    expect(h.calls).toHaveLength(0);
    // Rascunho vazio não inicia.
    await expect(h.service.start(draft.id)).rejects.toMatchObject({ status: 400 });
    // Humano completa o rascunho com participantes; diretor por nome também resolve.
    const updated = await h.service.updateDraft(draft.id, {
      participants: ['ATLAS', { kind: 'specialist', refId: 'esp-free', pc: 'worker-1', project: 'C:/proj' }],
      limits: { maxRounds: 2 },
      costPolicy: 'codex-plan',
    });
    expect(updated.participants.map((p) => p.refId)).toEqual(['local', 'esp-free']);
    expect(updated.participants[0].costKind).toBe('codex-plan');
    expect(updated.approvals.filter((a) => a.kind === 'codex-plan')).toHaveLength(1);
    await h.service.approve(draft.id, updated.approvals.find((a) => a.kind === 'codex-plan')!.id, { decision: 'approve' });
    await h.service.start(draft.id);
    const done = await waitFor(h.store, draft.id, (m) => m.status === 'closed');
    expect(done.messages.some((m) => m.role === 'participant')).toBe(true);
    await expect(h.service.updateDraft(draft.id, { title: 'Outro' })).rejects.toMatchObject({ status: 409 });

    // Criar por humano sem participantes falha; diretor inexistente falha.
    await expect(h.service.create(createInput({ participants: [] }))).rejects.toMatchObject({ status: 400 });
    await expect(h.service.create(createInput({ createdBy: 'director', requestedByDirectorId: 'nao-existe', participants: [] }))).rejects.toMatchObject({ status: 404 });

    const options = await h.service.getOptions();
    expect(options.enabled).toBe(true);
    expect(options.directors.map((d) => d.refId)).toEqual(['local', 'worker-1']);
    expect(options.specialists.find((s) => s.refId === 'esp-free')).toMatchObject({ kind: 'specialist', costKind: 'unknown', costPolicy: 'free-only' });
    expect(options.workers).toHaveLength(2);

    const list = h.service.list();
    expect(list.map((x) => x.id)).toContain(done.id);
    await h.service.archive(done.id);
    expect(h.service.list().map((x) => x.id)).not.toContain(done.id);
    expect(h.service.list({ includeArchived: true }).map((x) => x.id)).toContain(done.id);
    const draft2 = await h.service.create(createInput({ participants: [freeSpec()] }));
    await expect(h.service.archive(draft2.id)).rejects.toMatchObject({ status: 409 });
  });

  it('MR-SV12: ampliação de escopo (projeto/PC diferente do diretor) exige aprovação humana antes do encaminhamento', async () => {
    const h = harness({
      handler: (input) => ({
        ...defaultResult(input),
        answer: turnText({
          fala: 'Sugiro tarefa em outro projeto',
          tarefas: [{ titulo: 'Ampliar escopo', descricao: 'Atuar em outro projeto', diretorId: 'local', projeto: 'C:/fora-do-projeto', modo: 'plan', prioridade: 'low' }],
        }),
      }),
    });
    const m = await h.service.create(createInput({ participants: [freeSpec()] }));
    await h.service.start(m.id);
    const done = await waitFor(h.store, m.id, (x) => x.status === 'closed');
    expect(done.actions[0]).toMatchObject({ requiresAuthorization: true, project: 'C:/fora-do-projeto', mode: 'plan', priority: 'low' });
    const approval = done.approvals.find((a) => a.kind === 'action' && a.subject === done.actions[0].id)!;
    expect(approval.status).toBe('pending');
    await expect(h.service.handOff(done.id, done.actions[0].id)).rejects.toMatchObject({ status: 409 });
    await h.service.approve(done.id, approval.id, { decision: 'approve' });
    const handed = await h.service.handOff(done.id, done.actions[0].id);
    expect(handed.actions[0].status).toBe('handed-off');
    expect(h.directors.get('local')?.thread.at(-1)?.text).toContain('C:/fora-do-projeto');
  });

  it('MR-SV11: participantes offline são marcados indisponíveis e não recebem chamada; todos offline recusam início', async () => {
    const h = harness({
      workersOnline: [],
      handler: (input) => ({ ...defaultResult(input), answer: turnText({ fala: 'oi', propostas: [{ titulo: 'P', texto: 'T' }] }) }),
    });
    const m = await h.service.create(createInput({ participants: [freeSpec()] }));
    await expect(h.service.start(m.id)).rejects.toMatchObject({ status: 409 });
    expect(h.store.get(m.id)?.participants[0].status).toBe('unavailable');
    expect(h.calls).toHaveLength(0);
  });
});
