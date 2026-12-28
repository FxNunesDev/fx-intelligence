import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorStore } from '../directors/store';
import { ProjectCatalogStore } from '../projects/catalog-store';
import { ProjectIntegrationService, createProjectForwardingClassifier, createProjectForwardingResolver } from '../projects/integration';
import { SpecialistStore } from '../specialists/store';
import { tempDir } from '../test/fixtures';
import { MeetingService } from './service';
import { MeetingStore } from './store';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});
const NOTE_PATH = 'C:\\Projetos\\portal_gestor';
const R_PATH = 'R:\\PROJETOS-REMOTOS\\portal_gestor';

function setup(allProjects = false) {
  const tmp = tempDir('fx-meetings-gradual-');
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
  catalog.setProjectStatus(project.id, 'active', 'Fábio', 'piloto');
  const directors = new DirectorStore(join(tmp.dir, 'directors.json'));
  const created = directors.create({
    pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS', engine: 'codex', modelID: 'gpt-test', effort: 'medium', mode: 'plan',
    directory: NOTE_PATH, ref: { kind: 'local-codex', threadId: 'thread-d', directory: NOTE_PATH },
  });
  if (!created.ok) throw new Error(created.error);
  const otherDirector = directors.create({
    pc: 'win10', pcName: 'PC-REMOTO', name: 'VEGA', engine: 'codex', modelID: 'gpt-test',
    effort: 'medium', mode: 'plan', directory: R_PATH,
    ref: { kind: 'fx', workerId: 'win10', taskId: 'task-d' },
  });
  if (!otherDirector.ok) throw new Error(otherDirector.error);
  const specialists = new SpecialistStore(join(tmp.dir, 'specialists.json'));
  const profile = specialists.createProfile({
    name: 'Investigadora', role: 'investigacao', enabled: true, allowedPcs: ['local'], allowedProjects: [NOTE_PATH, 'C:\\Legado'],
    engine: 'opencode', modelID: 'free-model', providerID: 'opencode', costPolicy: 'free-only',
  });
  const integration = new ProjectIntegrationService({
    enabled: true, store: catalog, directors,
    workers: [{ id: 'win10', name: 'PC-REMOTO', status: 'online' }],
    ...(allProjects ? {} : { pilots: [{ projectId: project.id, locationId: localLocation.id }] }),
  });
  const calls: string[] = [];
  const service = new MeetingService({
    enabled: true,
    store: new MeetingStore(join(tmp.dir, 'meetings.json')),
    directors,
    workers: { list: () => [] },
    specialists: { listProfiles: () => [profile] },
    catalog: { async models() { return [{ id: 'free-model', providerID: 'opencode', free: true, cost: { input: 0, output: 0 }, price: 'free' }]; } },
    runtime: { async execute(input: { participant: { name: string } }) { calls.push(input.participant.name); throw new Error('não deveria executar'); } },
    resolveProject: createProjectForwardingResolver(integration),
    classifyProject: createProjectForwardingClassifier(integration),
    now: () => 5_000_000,
    idGen: () => `mt_${Math.random().toString(36).slice(2, 10)}`,
  });
  const base = {
    agenda: { objective: 'Planejar', topics: ['T'], requiredOutputs: ['propostas'] },
    limits: { speechTimeoutMs: 3_000, maxRounds: 1 },
    participants: [{ kind: 'specialist' as const, refId: profile.id, pc: 'local', project: NOTE_PATH }],
  };
  return { tmp, catalog, directors, project, localLocation, profile, integration, service, calls, base };
}

describe('Sala de Reunião — ativação gradual por projeto', () => {
  it('aceita outro projeto autorizado quando a sala usa o catálogo completo', async () => {
    const ctx = setup(true);
    const other = ctx.catalog.createProject({
      name: 'Outro projeto', locations: [{ computerId: 'local', path: 'C:\\Projetos\\Outro' }],
    });
    ctx.catalog.confirmProject(other.id, 'Fábio');
    ctx.catalog.confirmLocation(other.id, other.locations[0].id, 'Fábio');
    ctx.catalog.setProjectStatus(other.id, 'active', 'Fábio');
    const meeting = await ctx.service.create({
      title: 'Outro projeto', createdBy: 'director', requestedByDirectorId: 'win10',
      projectId: other.id, ...ctx.base,
    });
    expect(meeting).toMatchObject({ status: 'draft', projectId: other.id, computerId: 'local' });
    expect(ctx.calls).toHaveLength(0);
  });

  it('usa o motor escolhido pelo diretor e revalida o preço antes de iniciar', async () => {
    const ctx = setup();
    ctx.directors.update('local', {
      engine: 'opencode', modelID: 'free-model', providerID: 'opencode',
      ref: { kind: 'local-opencode', sessionId: 'session-test' },
    });
    const options = await ctx.service.getOptions();
    expect(options.directors.find((d) => d.refId === 'local')).toMatchObject({ engine: 'opencode', modelID: 'free-model' });
    const meeting = await ctx.service.create({
      title: 'Diretor OpenCode', ...ctx.base, participants: [{ kind: 'director', refId: 'local' }],
    });
    expect(meeting.participants[0]).toMatchObject({ engine: 'opencode', modelID: 'free-model', costKind: 'free' });
    ctx.directors.update('local', { modelID: 'sem-preco' });
    await expect(ctx.service.start(meeting.id)).rejects.toMatchObject({ status: 409 });
    expect(ctx.calls).toHaveLength(0);
  });
  it('aceita solicitação de outro diretor sem trocar a responsabilidade operacional do projeto', async () => {
    const ctx = setup();
    const meeting = await ctx.service.create({
      title: 'Reunião compartilhada', createdBy: 'director', requestedByDirectorId: 'win10',
      projectId: ctx.project.id, ...ctx.base,
    });
    expect(meeting).toMatchObject({
      status: 'draft', requestedByDirectorId: 'win10', projectId: ctx.project.id,
      computerId: 'local', locationId: ctx.localLocation.id,
    });
    expect(ctx.calls).toHaveLength(0);
  });
  it('associa reunião pelo catálogo ao projeto piloto autorizado sem iniciar modelo', async () => {
    const ctx = setup();
    const meeting = await ctx.service.create({ title: 'Reunião Portal', projectId: ctx.project.id, ...ctx.base });
    expect(meeting).toMatchObject({
      status: 'draft', integrationMode: 'catalog', projectId: ctx.project.id,
      projectName: 'Portal Gestor', projectPath: NOTE_PATH,
      locationId: ctx.localLocation.id, computerId: 'local',
    });
    expect(ctx.calls).toHaveLength(0);
  });

  it('preserva fluxo legado manual fora do lote e bloqueia caminho do projeto piloto sem projectId', async () => {
    const ctx = setup();
    const legacy = await ctx.service.create({ title: 'Reunião legado', projectPath: 'C:\\Legado', ...ctx.base });
    expect(legacy).toMatchObject({ status: 'draft', integrationMode: 'legacy' });
    expect(legacy.projectId).toBeUndefined();
    expect(ctx.calls).toHaveLength(0);

    const blocked = await ctx.service.create({ title: 'Sem projectId', projectPath: NOTE_PATH, ...ctx.base }).catch((error: unknown) => error);
    expect(blocked).toMatchObject({ status: 400, details: { mode: 'catalog-required', projectId: ctx.project.id } });
    expect(ctx.calls).toHaveLength(0);

    const pending = await ctx.service.create({ title: 'R pendente', projectId: ctx.project.id, pc: 'PC-REMOTO', projectPath: R_PATH, ...ctx.base }).catch((error: unknown) => error);
    expect(pending).toMatchObject({ status: 403 });
    expect(ctx.calls).toHaveLength(0);
  });
});
