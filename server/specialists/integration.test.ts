import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorStore } from '../directors/store';
import { ProjectCatalogStore } from '../projects/catalog-store';
import { ProjectIntegrationService, createProjectForwardingClassifier, createProjectForwardingResolver } from '../projects/integration';
import { tempDir } from '../test/fixtures';
import { SpecialistService, type SpecialistRuntime, type SpecialistRuntimeInput } from './service';
import { SpecialistError, SpecialistStore } from './store';
import { specialistProjectResolver } from './project-scope';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const NOTE_PATH = 'C:\\Projetos\\portal_gestor';
const R_PATH = 'R:\\PROJETOS-REMOTOS\\portal_gestor';

function setup(opts: { integration?: boolean; workersOnline?: boolean } = {}) {
  const tmp = tempDir('fx-specialists-integration-');
  cleanups.push(tmp.cleanup);
  const catalogFile = join(tmp.dir, 'project-catalog.json');
  const catalog = new ProjectCatalogStore(catalogFile);
  catalog.ensureComputer({ id: 'local', hostname: 'NOTEBOOK', label: 'NOTEBOOK', aliases: ['NOTEBOOK'], kind: 'local', directorId: 'local', directorName: 'ATLAS' });
  catalog.ensureComputer({ id: 'w-win', hostname: 'PC-REMOTO', label: 'PC-REMOTO', aliases: ['PC-REMOTO', 'WIN10'], kind: 'worker', directorId: 'w-win', directorName: 'VEGA' });
  const ant = catalog.createProject({
    name: 'Portal Gestor', aliases: ['portal_gestor'],
    locations: [
      { computerId: 'local', path: NOTE_PATH, role: 'primary' },
      { computerId: 'w-win', path: R_PATH, role: 'deploy' },
    ],
  });
  catalog.confirmProject(ant.id, 'Revisor');
  catalog.confirmLocation(ant.id, ant.locations[0].id, 'Revisor');
  catalog.setProjectStatus(ant.id, 'active', 'Revisor', 'piloto');
  const inactive = catalog.createProject({ name: 'Projeto Inativo', locations: [{ computerId: 'local', path: 'C:\\Projetos\\Inativo' }] });
  catalog.confirmProject(inactive.id, 'Revisor');
  catalog.confirmLocation(inactive.id, inactive.locations[0].id, 'Revisor');
  const amb1 = catalog.createProject({ name: 'Ambíguo A', locations: [{ computerId: 'local', path: 'C:\\Compartilhado' }] });
  catalog.confirmProject(amb1.id, 'Revisor');
  catalog.confirmLocation(amb1.id, amb1.locations[0].id, 'Revisor');
  catalog.setProjectStatus(amb1.id, 'active', 'Revisor', 'piloto');
  const amb2 = catalog.createProject({ name: 'Ambíguo B', locations: [{ computerId: 'w-win', path: 'C:\\Compartilhado' }] });
  catalog.confirmProject(amb2.id, 'Revisor');
  catalog.confirmLocation(amb2.id, amb2.locations[0].id, 'Revisor');
  catalog.setProjectStatus(amb2.id, 'active', 'Revisor', 'piloto');
  const multi = catalog.createProject({ name: 'Vários Locais', locations: [{ computerId: 'local', path: 'C:\\Multi A' }, { computerId: 'local', path: 'C:\\Multi B' }] });
  catalog.confirmProject(multi.id, 'Revisor');
  for (const location of multi.locations) catalog.confirmLocation(multi.id, location.id, 'Revisor');
  catalog.setProjectStatus(multi.id, 'active', 'Revisor', 'piloto');

  const directors = new DirectorStore(join(tmp.dir, 'directors.json'));
  const created = directors.create({
    pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS', engine: 'codex', modelID: 'gpt-test', effort: 'medium', mode: 'plan',
    directory: NOTE_PATH, ref: { kind: 'local-codex', threadId: 'thread-d', directory: NOTE_PATH },
  });
  if (!created.ok) throw new Error(created.error);
  const specialistStore = new SpecialistStore(join(tmp.dir, 'specialists.json'));
  const profile = specialistStore.createProfile({
    name: 'Revisor Portal', role: 'revisao', enabled: true,
    allowedPcs: ['local', 'w-win'], allowedProjects: [NOTE_PATH, 'C:\\Projetos\\Inativo', 'C:\\Compartilhado', 'C:\\Multi A', 'C:\\Multi B', 'C:\\Legado'],
    engine: 'opencode', modelID: 'free-model', providerID: 'opencode', costPolicy: 'free-only',
  });
  const runtimeCalls: SpecialistRuntimeInput[] = [];
  const runtime: SpecialistRuntime = {
    async execute(input) {
      runtimeCalls.push(input);
      return {
        answer: 'FX_STATUS=OK\nResumo: feito\nEntregas/arquivos: nenhum\nEvidências: mock\nRiscos e pendências: nenhum\nPróximo passo: nenhum',
        targetKind: input.invocation.pc === 'local' ? 'local-opencode' : 'fx',
        targetKey: 'mock-target', sessionId: 'sess-mock',
      };
    },
  };
  const integrationOptions = {
    enabled: opts.integration !== false,
    store: catalog,
    directors,
    workers: [{ id: 'w-win', name: 'PC-REMOTO', status: opts.workersOnline === false ? 'offline' : 'online' }],
  };
  const integrationService = new ProjectIntegrationService(integrationOptions);
  const resolver = createProjectForwardingResolver(integrationService);
  const makeService = (withResolver = opts.integration !== false) => ({
    service: new SpecialistService({
      enabled: true,
      store: specialistStore,
      directors,
      workers: { list: () => integrationOptions.workers },
      catalog: { async models() { return [{ id: 'free-model', providerID: 'opencode', cost: { input: 0, output: 0 }, free: true }]; } },
      runtime,
      ...(withResolver ? { resolveProject: resolver } : {}),
      now: () => 2_000_000,
    }),
    runtimeCalls,
  });
  return { tmp, catalogFile, catalog, directors, specialistStore, profile, integrationService, resolver, makeService, runtimeCalls, ant, inactive, amb1, multi };
}

describe('integração do Cadastro de Projetos com Especialistas', () => {
  it('valida o modelo apenas nos pares PC/projeto autorizados do catálogo', async () => {
    const ctx = setup();
    const path = 'R:\\Projetos\\Segundo';
    const calls: Array<[string, string]> = [];
    const service = new SpecialistService({ enabled: true, store: ctx.specialistStore,
      workers: { list: () => [{ id: 'w-win', name: 'PC-REMOTO', status: 'online' }] },
      catalog: { async models(pc, project) { calls.push([pc, project]); return [{ id: 'free-model', providerID: 'opencode', free: true }]; } },
      runtime: { async execute() { throw new Error('runtime não deve executar'); } },
      catalogTargets: () => [
        { computerId: 'local', path: NOTE_PATH, authorized: true },
        { computerId: 'w-win', path, authorized: true },
        { computerId: 'w-win', path: R_PATH, authorized: false },
      ],
    });
    const profile = { ...ctx.profile, allowedPcs: ['local', 'w-win'], allowedProjects: [NOTE_PATH, path] };
    expect(await service.validateProfileModel(profile)).toEqual({ ok: true, contexts: 2 });
    expect(calls).toEqual([['local', NOTE_PATH], ['w-win', path]]);
    await expect(service.validateProfileModel({ ...profile, allowedProjects: [R_PATH] })).rejects.toMatchObject({ status: 403 });
  });

  it('permite a junta atuar em outro PC sem exigir que o solicitante seja o diretor operacional do alvo', async () => {
    const ctx = setup();
    const path = 'C:\\Projetos\\Projeto Novo';
    const project = ctx.catalog.createProject({ name: 'Projeto Novo', locations: [{ computerId: 'w-win', path }] });
    ctx.catalog.confirmProject(project.id, 'Operador');
    ctx.catalog.confirmLocation(project.id, project.locations[0].id, 'Operador');
    ctx.catalog.setProjectStatus(project.id, 'active', 'Operador', 'teste');
    ctx.specialistStore.updateProfile(ctx.profile.id, { allowedProjects: [path] }, { confirmSensitive: true });
    const runtime: SpecialistRuntime = { async execute(input) {
      ctx.runtimeCalls.push(input);
      return { answer: 'FX_STATUS=OK', targetKind: 'fx', targetKey: 'mock' };
    } };
    const service = new SpecialistService({ enabled: true, store: ctx.specialistStore, directors: ctx.directors,
      workers: { list: () => [{ id: 'w-win', name: 'PC-REMOTO', status: 'online' }] },
      catalog: { async models() { return [{ id: 'free-model', providerID: 'opencode', free: true }]; } }, runtime,
      resolveProject: specialistProjectResolver(ctx.resolver),
    });
    const result = await service.invoke({ directorId: 'local', profileId: ctx.profile.id, projectId: project.id,
      locationId: project.locations[0].id, project: path, pc: 'w-win', objective: 'investigar' });
    expect(result).toMatchObject({ directorId: 'local', projectId: project.id, locationId: project.locations[0].id, computerId: 'w-win' });
    await service.waitFor(result.id);
    await expect(service.invoke({ directorId: 'local', profileId: ctx.profile.id, projectId: ctx.ant.id,
      locationId: ctx.ant.locations[1].id, project: R_PATH, pc: 'w-win', objective: 'investigar' })).rejects.toMatchObject({ status: 403 });
  });

  it('desligada: mantém o fluxo legado sem projectId e recusa projectId sem integração', async () => {
    const ctx = setup({ integration: false });
    const { service } = ctx.makeService(false);
    const legacy = await service.invoke({
      directorId: 'local', profileId: ctx.profile.id, project: NOTE_PATH, pc: 'local', objective: 'revisar legado', mode: 'plan',
    });
    expect(legacy.projectId).toBeUndefined();
    await service.waitFor(legacy.id);
    expect(ctx.runtimeCalls).toHaveLength(1);
    await expect(service.invoke({
      directorId: 'local', profileId: ctx.profile.id, project: NOTE_PATH, pc: 'local', objective: 'sem resolver', mode: 'plan', projectId: ctx.ant.id,
    })).rejects.toMatchObject({ status: 503 });
  });

  it('com integração ligada exige projectId e registra a invocação/delegação com o local autorizado', async () => {
    const ctx = setup({ integration: true });
    const { service } = ctx.makeService();
    await expect(service.invoke({
      directorId: 'local', profileId: ctx.profile.id, project: NOTE_PATH, pc: 'local', objective: 'sem projectId', mode: 'plan',
    })).rejects.toMatchObject({ status: 400 });
    expect(ctx.runtimeCalls).toHaveLength(0);

    const invocation = await service.invoke({
      directorId: 'local', profileId: ctx.profile.id, project: NOTE_PATH, pc: 'local', objective: 'revisar Portal', mode: 'plan', projectId: ctx.ant.id,
    });
    await service.waitFor(invocation.id);
    const saved = ctx.specialistStore.getInvocation(invocation.id);
    expect(saved).toMatchObject({
      projectId: ctx.ant.id, locationId: ctx.ant.locations[0].id, computerId: 'local',
      project: NOTE_PATH, projectName: 'Portal Gestor',
    });
    const delegation = ctx.directors.get('local')?.delegations.find((item) => item.invocationId === invocation.id);
    expect(delegation).toMatchObject({
      projectId: ctx.ant.id, locationId: ctx.ant.locations[0].id, computerId: 'local', project: NOTE_PATH,
    });
    expect(ctx.runtimeCalls).toHaveLength(1);
  });

  it('bloqueia projeto inativo, local R: pendente e caminho ambíguo sem chamar o runtime e preserva invocações antigas', async () => {
    const ctx = setup({ integration: true });
    const { service } = ctx.makeService();
    const previous = await service.invoke({
      directorId: 'local', profileId: ctx.profile.id, project: NOTE_PATH, pc: 'local', objective: 'anterior', mode: 'plan', projectId: ctx.ant.id,
    });
    await service.waitFor(previous.id);
    const beforeInvocations = JSON.stringify(ctx.specialistStore.listInvocations());
    const callsBefore = ctx.runtimeCalls.length;

    const inactive = await service.invoke({
      directorId: 'local', profileId: ctx.profile.id, project: 'C:\\Projetos\\Inativo', pc: 'local', objective: 'inativo', mode: 'plan', projectId: ctx.inactive.id,
    }).catch((error: unknown) => error);
    expect(inactive).toBeInstanceOf(SpecialistError);
    expect(inactive).toMatchObject({ status: 409, details: { status: 'blocked', reason: 'project-inactive' } });

    const pending = await service.invoke({
      directorId: 'local', profileId: ctx.profile.id, project: R_PATH, pc: 'w-win', objective: 'R pendente', mode: 'plan', projectId: ctx.ant.id,
    }).catch((error: unknown) => error);
    expect(pending).toBeInstanceOf(SpecialistError);
    expect(pending).toMatchObject({ status: 403 });
    const pendingError = pending as SpecialistError;
    expect(pendingError.details).toMatchObject({ status: 'blocked', reason: 'location-unauthorized' });
    expect((pendingError.details as { unauthorizedLocations?: Array<{ path: string }> }).unauthorizedLocations?.map((item) => item.path)).toContain(R_PATH);

    const ambiguous = await service.invoke({
      directorId: 'local', profileId: ctx.profile.id, project: '', pc: 'local', objective: 'ambíguo', mode: 'plan', projectId: ctx.multi.id,
    }).catch((error: unknown) => error);
    expect(ambiguous).toBeInstanceOf(SpecialistError);
    expect(ambiguous).toMatchObject({ status: 409, details: { status: 'ambiguous', reason: 'location-ambiguous' } });
    expect((ambiguous as SpecialistError).details && ((ambiguous as SpecialistError).details as { candidates?: unknown[] }).candidates).toHaveLength(2);

    expect(ctx.runtimeCalls).toHaveLength(callsBefore);
    expect(JSON.stringify(ctx.specialistStore.listInvocations())).toBe(beforeInvocations);
    expect(service.getInvocation(previous.id)).toMatchObject({ projectId: ctx.ant.id, locationId: ctx.ant.locations[0].id });
  });

  it('preserva o fluxo legado fora do lote piloto, exige catálogo no projeto piloto e faz rollback pela flag', async () => {
    const ctx = setup({ integration: true });
    const pilotService = new ProjectIntegrationService({
      enabled: true,
      store: ctx.catalog,
      directors: ctx.directors,
      workers: [{ id: 'w-win', name: 'PC-REMOTO', status: 'online' }],
      pilots: [{ projectId: ctx.ant.id, locationId: ctx.ant.locations[0].id }],
    });
    const resolver = createProjectForwardingResolver(pilotService);
    const classifier = createProjectForwardingClassifier(pilotService);
    expect(classifier({ pc: 'local', path: NOTE_PATH })).toMatchObject({ mode: 'catalog-required', projectId: ctx.ant.id });
    expect(classifier({ pc: 'local', path: 'C:\\Legado' })).toEqual({ mode: 'legacy' });

    const service = new SpecialistService({
      enabled: true,
      store: ctx.specialistStore,
      directors: ctx.directors,
      workers: { list: () => [{ id: 'w-win', name: 'PC-REMOTO', status: 'online' }] },
      catalog: { async models() { return [{ id: 'free-model', providerID: 'opencode', cost: { input: 0, output: 0 }, free: true }]; } },
      runtime: { async execute(input) {
        ctx.runtimeCalls.push(input);
        return { answer: 'FX_STATUS=OK\nResumo: legado\nEntregas/arquivos: nenhum\nEvidências: mock\nRiscos e pendências: nenhum\nPróximo passo: nenhum', targetKind: 'local-opencode', targetKey: 'local-opencode:s', sessionId: 's' };
      } },
      resolveProject: resolver,
      classifyProject: classifier,
      now: () => 3_000_000,
    });
    const legacy = await service.invoke({
      directorId: 'local', profileId: ctx.profile.id, project: 'C:\\Legado', pc: 'local', objective: 'projeto fora do lote', mode: 'plan',
    });
    await service.waitFor(legacy.id);
    expect(legacy).toMatchObject({ integrationMode: 'legacy', project: 'C:\\Legado' });
    expect(legacy.projectId).toBeUndefined();
    expect(ctx.runtimeCalls).toHaveLength(1);

    const blocked = await service.invoke({
      directorId: 'local', profileId: ctx.profile.id, project: NOTE_PATH, pc: 'local', objective: 'piloto sem id', mode: 'plan',
    }).catch((error: unknown) => error);
    expect(blocked).toBeInstanceOf(SpecialistError);
    expect(blocked).toMatchObject({ status: 400, details: { mode: 'catalog-required', projectId: ctx.ant.id } });
    expect(ctx.runtimeCalls).toHaveLength(1);

    const catalog = await service.invoke({
      directorId: 'local', profileId: ctx.profile.id, project: NOTE_PATH, pc: 'local', objective: 'piloto com id', mode: 'plan', projectId: ctx.ant.id,
    });
    await service.waitFor(catalog.id);
    expect(catalog).toMatchObject({ integrationMode: 'catalog', projectId: ctx.ant.id, locationId: ctx.ant.locations[0].id });
    expect(ctx.runtimeCalls).toHaveLength(2);

    // Rollback pela flag: sem resolver/classificador, o fluxo legado volta a aceitar o caminho sem projectId.
    const rollbackCtx = setup({ integration: false });
    const { service: rollbackService } = rollbackCtx.makeService(false);
    const afterRollback = await rollbackService.invoke({
      directorId: 'local', profileId: rollbackCtx.profile.id, project: NOTE_PATH, pc: 'local', objective: 'rollback', mode: 'plan',
    });
    await rollbackService.waitFor(afterRollback.id);
    expect(afterRollback).toMatchObject({ integrationMode: 'legacy', project: NOTE_PATH });
    expect(afterRollback.projectId).toBeUndefined();
  });

  it('bloqueia local remoto quando o PC-REMOTO está offline (e resolver sozinho não executa nada)', () => {
    const ctx = setup({ integration: true, workersOnline: false });
    const resolution = ctx.resolver({ projectId: ctx.ant.id, directorId: 'local', pc: 'w-win', path: R_PATH });
    expect(resolution).toMatchObject({ status: 'blocked', reason: 'computer-offline' });
    expect(ctx.runtimeCalls).toHaveLength(0);
  });

  it('resolver puro/serviço não executa runtime nem altera catálogo/repositório ao pré-visualizar', async () => {
    const ctx = setup({ integration: true });
    const callsBefore = ctx.runtimeCalls.length;
    const invocationsBefore = JSON.stringify(ctx.specialistStore.listInvocations());
    const resolution = ctx.resolver({ projectId: ctx.ant.id, directorId: 'local' });
    expect(resolution).toMatchObject({ status: 'resolved', projectId: ctx.ant.id });
    expect(ctx.integrationService.status()).toMatchObject({ enabled: true, projects: 5, catalog: true });
    expect(ctx.runtimeCalls).toHaveLength(callsBefore);
    expect(JSON.stringify(ctx.specialistStore.listInvocations())).toBe(invocationsBefore);
    expect(ctx.catalog.getProject(ctx.ant.id)?.status).toBe('active');
    expect(ctx.catalog.getProject(ctx.ant.id)?.locations.find((item) => item.path === R_PATH)?.authorized).toBe(false);
  });
});
