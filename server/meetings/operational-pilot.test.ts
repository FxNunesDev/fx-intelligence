// Piloto operacional da SL REUNIÃO: fluxo completo com modelos simulados.
// Usa somente stores temporários e runtime fake; nenhum modelo real, Worker ou dado de produção é acionado.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorStore } from '../directors/store';
import { ProjectCatalogStore } from '../projects/catalog-store';
import { ProjectIntegrationService, createProjectForwardingClassifier, createProjectForwardingResolver } from '../projects/integration';
import { SpecialistStore } from '../specialists/store';
import { tempDir } from '../test/fixtures';
import type { MeetingTurnInput, MeetingTurnResult } from './runtime';
import { MeetingService, type MeetingCatalogModel } from './service';
import { MeetingStore } from './store';

const PROJECT_ID = 'prj_00000000-0000-4000-8000-0000000000b1';
const LOCATION_ID = 'loc_00000000-0000-4000-8000-0000000000b2';
const R_LOCATION_ID = 'loc_00000000-0000-4000-8000-0000000000b3';
const NOTE_PATH = 'C:\\Projetos\\portal_gestor';
const R_PATH = 'R:\\PROJETOS-REMOTOS\\portal_gestor';
const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length) cleanups.pop()!(); });

interface PilotArtifact {
  status: string;
  approvalRequired: boolean;
  productionActivated: boolean;
  project: { projectId: string; locationId: string; computerId: string; path: string };
  excludedLocations: Array<{ locationId: string; authorized: boolean }>;
  pilotPolicy: Record<string, unknown>;
  meeting: {
    title: string; createdBy: 'human'; projectId: string; costPolicy: string;
    agenda: { objective: string; topics: string[]; successCriteria: string[]; constraints: string[]; requiredOutputs: string[] };
    limits: Record<string, number>;
    participants: Array<{
      kind: 'specialist'; profileRole: 'investigacao' | 'revisao'; profileRef: null;
      pc: string; project: string; role: 'participant'; mode: 'plan'; modelSuggestion: Record<string, string>;
    }>;
  };
}

const PILOT_FILE = resolve(__dirname, '../../docs/pilotos/FX-REUNIOES-03-PILOTO-PORTAL.json');
const HAS_PILOT_DOCS = existsSync(PILOT_FILE);

function readPilot(): PilotArtifact {
  return JSON.parse(readFileSync(PILOT_FILE, 'utf8')) as PilotArtifact;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((ok) => setTimeout(ok, 5));
  }
  throw new Error('timeout aguardando condição do piloto');
}

function turn(patch: Record<string, unknown> = {}): MeetingTurnResult {
  return {
    answer: '```reuniao\n' + JSON.stringify({
      fala: 'Fala simulada do piloto',
      propostas: [],
      divergencias: [],
      evidencias: [],
      decisoes: [],
      tarefas: [],
      ...patch,
    }) + '\n```',
    targetKind: 'local-opencode',
    targetKey: 'local-opencode:sim',
    sessionId: 'ses_sim',
    cost: 0,
    tokensIn: 10,
    tokensOut: 5,
    costReported: true,
  };
}

function setup() {
  const tmp = tempDir('fx-meetings-pilot-03-');
  cleanups.push(tmp.cleanup);
  const catalog = new ProjectCatalogStore(join(tmp.dir, 'project-catalog.json'));
  catalog.ensureComputer({ id: 'local', hostname: 'NOTEBOOK', label: 'NOTEBOOK', aliases: ['NOTEBOOK'], kind: 'local', directorId: 'local', directorName: 'ATLAS' });
  catalog.ensureComputer({ id: 'win10', hostname: 'PC-REMOTO', label: 'PC-REMOTO', aliases: ['PC-REMOTO'], kind: 'worker', directorId: 'win10', directorName: 'VEGA' });
  const project = catalog.createProject({
    name: 'Portal Gestor', aliases: ['portal_gestor'],
    locations: [{ computerId: 'local', path: NOTE_PATH }, { computerId: 'win10', path: R_PATH, role: 'deploy' }],
  });
  const localLocation = project.locations.find((location) => location.computerId === 'local')!;
  catalog.confirmProject(project.id, 'Fábio');
  catalog.confirmLocation(project.id, localLocation.id, 'Fábio');
  catalog.setProjectStatus(project.id, 'active', 'Fábio', 'piloto Reuniões 03');

  const directors = new DirectorStore(join(tmp.dir, 'directors.json'));
  const created = directors.create({
    pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS', engine: 'codex', modelID: 'gpt-test', effort: 'medium', mode: 'plan',
    directory: NOTE_PATH, ref: { kind: 'local-codex', threadId: 'thread-ra', directory: NOTE_PATH },
  });
  if (!created.ok) throw new Error(created.error);

  const specialists = new SpecialistStore(join(tmp.dir, 'specialists.json'));
  const investigation = specialists.createProfile({
    id: 'portal-investigacao', name: 'Investigação Portal', role: 'investigacao', enabled: true,
    allowedPcs: ['local'], allowedProjects: [NOTE_PATH], engine: 'opencode', modelID: 'deepseek-v4.1-flash-free',
    providerID: 'opencode', costPolicy: 'free-only', mode: 'plan',
  });
  const review = specialists.createProfile({
    id: 'portal-revisao', name: 'Revisão Portal', role: 'revisao', enabled: true,
    allowedPcs: ['local'], allowedProjects: [NOTE_PATH], engine: 'opencode', modelID: 'subq-savant-1.4-free',
    providerID: 'opencode', costPolicy: 'free-only', mode: 'plan',
  });
  const paid = specialists.createProfile({
    id: 'portal-pago', name: 'Pago Portal', role: 'implementacao', enabled: true,
    allowedPcs: ['local'], allowedProjects: [NOTE_PATH], engine: 'opencode', modelID: 'paid-model',
    providerID: 'deepseek', costPolicy: 'paid-approval', mode: 'plan',
  });
  const unknown = specialists.createProfile({
    id: 'portal-desconhecido', name: 'Desconhecido Portal', role: 'implementacao', enabled: true,
    allowedPcs: ['local'], allowedProjects: [NOTE_PATH], engine: 'opencode', modelID: 'unknown-model',
    providerID: 'opencode', costPolicy: 'free-only', mode: 'plan',
  });
  const models: MeetingCatalogModel[] = [
    { id: 'deepseek-v4.1-flash-free', providerID: 'opencode', name: 'DeepSeek V4.1 Flash Free', free: true, cost: { input: 0, output: 0 }, price: 'free' },
    { id: 'subq-savant-1.4-free', providerID: 'opencode', name: 'SubQ Savant 1.4 Free', free: true, cost: { input: 0, output: 0 }, price: 'free' },
    { id: 'paid-model', providerID: 'deepseek', name: 'Pago (teste)', free: false, cost: { input: 0.5, output: 1 }, price: 'paid' },
    { id: 'unknown-model', providerID: 'opencode', name: 'Sem preço (teste)', price: 'unknown' },
  ];
  const integration = new ProjectIntegrationService({
    enabled: true, store: catalog, directors,
    workers: [{ id: 'win10', name: 'PC-REMOTO', status: 'online' }],
    pilots: [{ projectId: project.id, locationId: localLocation.id }],
  });
  const calls: MeetingTurnInput[] = [];
  let handler: (input: MeetingTurnInput, call: number) => Promise<MeetingTurnResult> | MeetingTurnResult =
    () => turn();
  let clock = 1_000_000;
  const service = new MeetingService({
    enabled: true,
    store: new MeetingStore(join(tmp.dir, 'meetings.json')),
    directors,
    workers: { list: () => [{ id: 'win10', name: 'PC-REMOTO', status: 'online' }] },
    specialists: { listProfiles: () => specialists.listProfiles() },
    catalog: { async models() { return models; } },
    runtime: {
      async execute(input) { calls.push(input); return handler(input, calls.length); },
      async cancel() { return true; },
      async close() {},
    },
    resolveProject: createProjectForwardingResolver(integration),
    classifyProject: createProjectForwardingClassifier(integration),
    now: () => { clock += 1_000; return clock; },
    idGen: () => 'mt_pilot03',
  });
  return {
    tmp, catalog, project, localLocation, directors, specialists,
    investigation, review, paid, unknown, service, calls,
    setHandler(fn: typeof handler) { handler = fn; },
  };
}

function meetingInput(ctx: ReturnType<typeof setup>, participants?: Array<Record<string, unknown>>) {
  const pilot = readPilot();
  return {
    ...pilot.meeting,
    projectId: ctx.project.id,
    participants: participants ?? pilot.meeting.participants.map((participant) => ({
      kind: 'specialist',
      refId: participant.profileRole === 'investigacao' ? ctx.investigation.id : ctx.review.id,
      pc: participant.pc,
      project: participant.project,
      role: 'participant',
    })),
  };
}

describe.skipIf(!HAS_PILOT_DOCS)('SL REUNIÃO — piloto operacional Portal Gestor/NOTEBOOK', () => {
  it('MR-OP03-01: artefato do piloto está coerente, é apenas proposto e exclui o local R: não autorizado', () => {
    const pilot = readPilot();
    expect(pilot).toMatchObject({
      status: 'proposto_nao_ativado', approvalRequired: true, productionActivated: false,
      project: { projectId: PROJECT_ID, locationId: LOCATION_ID, computerId: 'local', path: NOTE_PATH },
      pilotPolicy: {
        costPolicy: 'free-only', paidModelsAllowed: false, unknownPriceAllowed: false,
        paidFallbackAllowed: false, realModelExecution: false, workerChanges: false, readOnly: true,
      },
    });
    expect(pilot.excludedLocations).toEqual([expect.objectContaining({ locationId: R_LOCATION_ID, authorized: false })]);
    expect(pilot.meeting).toMatchObject({
      projectId: PROJECT_ID, costPolicy: 'free-only',
      limits: expect.objectContaining({ maxParticipants: 2, maxRounds: 2 }),
    });
    expect(pilot.meeting.participants.map((p) => [p.profileRole, p.mode, p.pc, p.project, p.profileRef])).toEqual([
      ['investigacao', 'plan', 'local', NOTE_PATH, null],
      ['revisao', 'plan', 'local', NOTE_PATH, null],
    ]);
    expect(pilot.meeting.agenda.requiredOutputs).toEqual(['propostas', 'divergencias', 'decisoes', 'tarefas']);
  });

  it('MR-OP03-02: fluxo completo com projeto do catálogo, 2 participantes, 2 rodadas, pausa/retomada, ata, aprovações e encaminhamento', async () => {
    const ctx = setup();
    const created = await ctx.service.create(meetingInput(ctx));
    expect(created).toMatchObject({
      status: 'draft', integrationMode: 'catalog', projectId: ctx.project.id,
      projectName: 'Portal Gestor', projectPath: NOTE_PATH, locationId: ctx.localLocation.id, computerId: 'local',
      costPolicy: 'free-only',
    });
    expect(created.participants).toHaveLength(2);
    expect(created.participants.every((p) => p.kind === 'specialist' && p.costKind === 'free' && p.pc === 'local')).toBe(true);
    expect(created.participants.map((p) => p.modelID)).toEqual(['deepseek-v4.1-flash-free', 'subq-savant-1.4-free']);
    expect(ctx.calls).toHaveLength(0);

    const gates = [0, 1, 2, 3].map(() => deferred<MeetingTurnResult>());
    ctx.setHandler((_input, call) => {
      const gate = gates[call - 1];
      if (!gate) throw new Error(`chamada extra inesperada: ${call}`);
      return gate.promise;
    });

    await ctx.service.start(created.id);
    await waitFor(() => ctx.calls.length === 1);
    const paused = await ctx.service.pause(created.id);
    expect(paused.status).toBe('paused');
    gates[0].resolve(turn({
      fala: 'Investigação inicial do projeto.',
      propostas: [{ titulo: 'Proposta A', texto: 'Revisar o fluxo principal em modo somente leitura.', justificativa: 'Evidência inicial.' }],
      divergencias: [{ topico: 'Prioridade', posicao: 'Fluxo principal primeiro', severidade: 'media' }],
    }));
    await waitFor(() => {
      const current = ctx.service.get(created.id);
      return current.status === 'paused' && current.messages.some((m) => m.role === 'participant');
    });
    const afterPause = ctx.service.get(created.id);
    expect(afterPause.currentRound).toBe(1);
    expect(afterPause.executionPending).toBe(false);
    expect(ctx.calls).toHaveLength(1);

    await ctx.service.resume(created.id);
    await waitFor(() => ctx.calls.length === 2);
    gates[1].resolve(turn({
      fala: 'Revisão aponta risco de priorização.',
      divergencias: [{ topico: ' prioridade ', posicao: 'Riscos primeiro', severidade: 'alta' }],
    }));
    await waitFor(() => ctx.calls.length === 3);
    gates[2].resolve(turn({
      fala: 'Investigação responde e propõe decisão.',
      propostas: [{ titulo: 'Proposta B', texto: 'Combinar prioridade de fluxo com riscos.' }],
      decisoes: [{ titulo: 'Aprovar plano combinado', texto: 'Seguir com o plano que combina fluxo e riscos.', justificativa: 'Consenso parcial.' }],
    }));
    await waitFor(() => ctx.calls.length === 4);
    gates[3].resolve(turn({
      fala: 'Revisão finaliza com tarefa para o diretor.',
      tarefas: [{
        titulo: 'Revisar proposta final', descricao: 'Levar o plano combinado ao diretor responsável para revisão humana.',
        diretorId: 'local', pc: 'local', projeto: NOTE_PATH, modo: 'plan', prioridade: 'high',
        requerAutorizacao: true, decisaoTitulo: 'Aprovar plano combinado',
      }],
    }));
    await waitFor(() => ctx.service.get(created.id).status === 'closed');

    const closed = ctx.service.get(created.id);
    expect(ctx.calls).toHaveLength(4);
    expect(ctx.calls.every((call) => call.participant.pc === 'local' && call.participant.costKind === 'free')).toBe(true);
    expect(closed).toMatchObject({ status: 'closed', closingReason: 'criteria-met', currentRound: 2, executionPending: false });
    expect(closed.participants.map((p) => [p.name, p.status])).toEqual([
      ['Investigação Portal', 'spoke'], ['Revisão Portal', 'spoke'],
    ]);
    expect(closed.proposals).toHaveLength(2);
    expect(closed.divergences).toHaveLength(1);
    expect(closed.divergences[0]).toMatchObject({ severity: 'alta' });
    expect(closed.divergences[0].positions).toHaveLength(2);
    expect(closed.decisions).toHaveLength(1);
    expect(closed.actions).toHaveLength(1);
    expect(closed.actions[0]).toMatchObject({
      ownerDirectorId: 'local', pc: 'local', project: NOTE_PATH, mode: 'plan', priority: 'high',
      requiresAuthorization: true, status: 'proposed',
    });
    expect(closed.actions[0].decisionId).toBe(closed.decisions[0].id);
    expect(closed.cost).toMatchObject({ totalCost: 0, tokensIn: 20, tokensOut: 10, source: 'reported' });
    expect(closed.summary?.closingReason).toBe('criteria-met');
    expect(closed.summary?.text).toContain('Proposta A');
    expect(closed.summary?.text).toContain('Aprovar plano combinado');
    expect(closed.summary?.text).toContain('Revisar proposta final');
    expect(closed.summary?.text).toContain('US$ 0.0000');

    const action = closed.actions[0];
    const actionApproval = closed.approvals.find((a) => a.kind === 'action' && a.subject === action.id)!;
    expect(actionApproval.status).toBe('pending');
    await expect(ctx.service.handOff(closed.id, action.id)).rejects.toMatchObject({ status: 409 });

    await ctx.service.decide(closed.id, closed.decisions[0].id, { decision: 'approve', decidedBy: 'teste-humano' });
    await ctx.service.approve(closed.id, actionApproval.id, { decision: 'approve', decidedBy: 'teste-humano' });
    const handed = await ctx.service.handOff(closed.id, action.id);
    expect(handed.actions[0]).toMatchObject({ status: 'handed-off', directorMessageRef: `meeting:${closed.id}:${action.id}` });
    expect(ctx.calls).toHaveLength(4);
    const director = ctx.directors.get('local')!;
    expect(director.thread.at(-1)).toMatchObject({
      role: 'ceo', kind: 'note', delegationId: `meeting:${closed.id}:${action.id}`,
    });
    expect(director.thread.at(-1)?.text).toContain('Revisar proposta final');
    expect(director.thread.at(-1)?.text).toContain('Nenhuma tarefa foi executada automaticamente');
    expect(director.stateSummary).toContain('Revisar proposta final');
    expect(director.unread).toBeGreaterThanOrEqual(1);
  });

  it('MR-OP03-03: bloqueia local R: não autorizado, preço desconhecido e pago sem aprovação sem chamar runtime', async () => {
    const ctx = setup();
    const base = {
      title: 'Bloqueios do piloto', createdBy: 'human', costPolicy: 'free-only',
      agenda: { objective: 'Validar bloqueios', topics: ['T'], requiredOutputs: ['propostas'] },
      limits: { maxParticipants: 2, maxRounds: 1 },
    };
    await expect(ctx.service.create({
      ...base, projectId: ctx.project.id, pc: 'PC-REMOTO', projectPath: R_PATH,
      participants: [{ kind: 'specialist', refId: ctx.investigation.id, pc: 'local', project: NOTE_PATH }],
    })).rejects.toMatchObject({ status: 403 });

    await expect(ctx.service.create({
      ...base,
      participants: [{ kind: 'specialist', refId: ctx.unknown.id, pc: 'local', project: NOTE_PATH }],
    })).rejects.toMatchObject({ status: 409 });

    await expect(ctx.service.create({
      ...base,
      participants: [{ kind: 'specialist', refId: ctx.paid.id, pc: 'local', project: NOTE_PATH }],
    })).rejects.toMatchObject({ status: 409 });

    const paidDraft = await ctx.service.create({
      ...base, costPolicy: 'paid-approval',
      participants: [{ kind: 'specialist', refId: ctx.paid.id, pc: 'local', project: NOTE_PATH }],
    });
    expect(paidDraft.status).toBe('draft');
    expect(paidDraft.participants[0]).toMatchObject({ costKind: 'paid', paidApproved: false });
    expect(paidDraft.approvals.find((a) => a.kind === 'paid-model')?.status).toBe('pending');
    await expect(ctx.service.start(paidDraft.id)).rejects.toMatchObject({ status: 409 });
    expect(ctx.calls).toHaveLength(0);
  });

  it('não substitui uma referência inválida por nome nem aceita provedor divergente', async () => {
    const ctx = setup();
    const base = {
      title: 'Referências', createdBy: 'human', costPolicy: 'free-only',
      agenda: { objective: 'Validar referências', topics: ['T'], requiredOutputs: ['propostas'] },
      limits: { maxParticipants: 2, maxRounds: 1 },
    };
    await expect(ctx.service.create({ ...base, participants: [{
      kind: 'specialist', refId: 'inexistente', name: ctx.investigation.name, pc: 'local', project: NOTE_PATH,
    }] })).rejects.toMatchObject({ status: 404 });
    const wrongProvider = ctx.specialists.createProfile({
      name: 'Provedor divergente', role: 'revisao', enabled: true, allowedPcs: ['local'], allowedProjects: [NOTE_PATH],
      engine: 'opencode', modelID: 'deepseek-v4.1-flash-free', providerID: 'outro', costPolicy: 'free-only', mode: 'plan',
    });
    await expect(ctx.service.create({ ...base, participants: [{
      kind: 'specialist', refId: wrongProvider.id, pc: 'local', project: NOTE_PATH,
    }] })).rejects.toMatchObject({ status: 409 });
    expect(ctx.calls).toHaveLength(0);
  });

  it('revalida o perfil antes de iniciar um rascunho', async () => {
    const ctx = setup();
    const draft = await ctx.service.create(meetingInput(ctx));
    ctx.specialists.updateProfile(ctx.investigation.id, { enabled: false }, { actor: 'Teste' });
    await expect(ctx.service.start(draft.id)).rejects.toMatchObject({ status: 403 });
    expect(ctx.calls).toHaveLength(0);
  });

  it('exige revisão do rascunho quando o modelo autorizado muda', async () => {
    const ctx = setup();
    const draft = await ctx.service.create(meetingInput(ctx));
    ctx.specialists.updateProfile(ctx.investigation.id, { modelID: 'subq-savant-1.4-free' }, { actor: 'Teste', confirmSensitive: true });
    await expect(ctx.service.start(draft.id)).rejects.toMatchObject({ status: 409 });
    expect(ctx.calls).toHaveLength(0);
  });

  it('bloqueia início se o projeto do catálogo deixou de estar ativo', async () => {
    const ctx = setup();
    const draft = await ctx.service.create(meetingInput(ctx));
    ctx.catalog.setProjectStatus(ctx.project.id, 'inactive', 'Teste', 'Revisão');
    await expect(ctx.service.start(draft.id)).rejects.toMatchObject({ status: 409 });
    expect(ctx.calls).toHaveLength(0);
  });

  it('MR-OP03-04: encerramento/cancelamento durante execução mantém pendência, ignora resposta tardia e encerra com motivo', async () => {
    const ctx = setup();
    const created = await ctx.service.create(meetingInput(ctx));
    const gate = deferred<MeetingTurnResult>();
    ctx.setHandler(() => gate.promise);
    await ctx.service.start(created.id);
    await waitFor(() => ctx.calls.length === 1);
    const stopping = await ctx.service.stop(created.id);
    expect(stopping).toMatchObject({ status: 'closing', executionPending: true, closingReason: 'user-stopped' });
    expect(stopping.participants.some((p) => p.executionPending === true && p.cancelRequestedAt !== undefined)).toBe(true);

    gate.resolve(turn({
      fala: 'Resposta que chegou depois do encerramento.',
      propostas: [{ titulo: 'Tardia', texto: 'Não deve entrar na ata.' }],
    }));
    await waitFor(() => ctx.service.get(created.id).status === 'closed');
    const closed = ctx.service.get(created.id);
    expect(closed).toMatchObject({ status: 'closed', closingReason: 'user-stopped', executionPending: false });
    expect(closed.proposals).toHaveLength(0);
    expect(closed.participants.some((p) => p.lateResultIgnored === true)).toBe(true);
    expect(closed.messages.some((m) => m.text.includes('resposta tardia ignorada'))).toBe(true);
    expect(closed.summary?.text).toContain('user-stopped');
    expect(ctx.calls).toHaveLength(1);
  });
});
