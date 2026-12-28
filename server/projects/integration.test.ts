import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../accounts/service';
import { DirectorStore } from '../directors/store';
import { createApiHandler, type ApiDeps } from '../http/app';
import { createRequestGuard } from '../http/guard';
import { Hub } from '../http/sse';
import { setQuiet } from '../log';
import { MeetingService } from '../meetings/service';
import { MeetingStore } from '../meetings/store';
import { NameStore } from '../model/names';
import { Office } from '../model/office';
import { SpecialistService } from '../specialists/service';
import { SpecialistStore } from '../specialists/store';
import { tempDir } from '../test/fixtures';
import { ProjectCatalogStore } from './catalog-store';
import { ProjectIntegrationService, createProjectForwardingClassifier, createProjectForwardingResolver } from './integration';
import { createProjectIntegrationRoutes } from './integration-http';

setQuiet(true);
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  setQuiet(true);
});

const LOCAL_PATH = 'C:\\Projetos\\portal_gestor';
const WIN10_PATH = 'R:\\PROJETOS-REMOTOS\\portal_gestor';

function setupIntegration(enabled = true, scoped = false) {
  const tmp = tempDir('fx-project-integration-');
  cleanups.push(tmp.cleanup);
  let now = 1_790_000_000_000;
  let n = 0;
  const store = new ProjectCatalogStore(join(tmp.dir, 'project-catalog.json'), {
    now: () => ++now,
    uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  });
  store.ensureComputer({ id: 'local', hostname: 'NOTEBOOK', label: 'NOTEBOOK', aliases: ['NOTEBOOK'], kind: 'local', directorId: 'local', directorName: 'ATLAS' });
  store.ensureComputer({ id: 'win10', hostname: 'PC-REMOTO', label: 'PC-REMOTO', aliases: ['WIN10'], kind: 'worker', directorId: 'win10', directorName: 'VEGA' });
  const created = store.createProject({
    name: 'Portal Gestor',
    aliases: ['portal_gestor'],
    locations: [
      { computerId: 'local', path: LOCAL_PATH },
      { computerId: 'win10', path: WIN10_PATH, role: 'deploy' },
    ],
  });
  const localLocation = created.locations.find((location) => location.computerId === 'local')!;
  store.confirmProject(created.id, 'Fábio');
  store.confirmLocation(created.id, localLocation.id, 'Fábio');
  store.setProjectStatus(created.id, 'active', 'Fábio', 'Piloto supervisionado');
  const project = store.getProject(created.id)!;
  const directors = [
    { id: 'local', pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS' },
    { id: 'win10', pc: 'win10', pcName: 'PC-REMOTO', name: 'VEGA' },
  ];
  const workers = [{ id: 'win10', name: 'PC-REMOTO', status: 'online' }];
  const integration = new ProjectIntegrationService({
    enabled,
    ...(scoped ? { pilots: [{ projectId: project.id, locationId: localLocation.id }] } : {}),
    store,
    catalog: () => ({ computers: store.listComputers(), projects: store.listProjects() }),
    directors: { list: () => directors },
    workers: { list: () => workers },
  });
  return { tmp, store, project, localLocation, directors, workers, integration, resolver: createProjectForwardingResolver(integration) };
}

describe('integração por pasta autorizada', () => {
  it('inclui somente locais confirmados do computador e acompanha novos projetos do catálogo', () => {
    const { store, project, directors, workers } = setupIntegration();
    const remote = project.locations.find((location) => location.computerId === 'win10')!;
    const service = new ProjectIntegrationService({
      enabled: true, pilots: [], roots: [{ computer: 'PC-REMOTO', path: 'R:\\PROJETOS-REMOTOS' }],
      catalog: () => ({ computers: store.listComputers(), projects: store.listProjects() }),
      directors, workers,
    });
    expect(service.status().pilots).toEqual([]);
    store.confirmLocation(project.id, remote.id, 'Fábio');
    expect(service.status().pilots).toMatchObject([{ projectId: project.id, locationId: remote.id, active: true }]);
    expect(service.status().pilots.some((scope) => scope.computerId === 'local')).toBe(false);
    const other = store.createProject({ name: 'Fora da pasta', locations: [{ computerId: 'win10', path: 'R:\\PROJETOS-REMOTOS-OUTRA\\teste' }] });
    store.confirmProject(other.id, 'Fábio');
    store.confirmLocation(other.id, other.locations[0].id, 'Fábio');
    store.setProjectStatus(other.id, 'active', 'Fábio', 'Teste');
    expect(service.status().pilots.some((scope) => scope.projectId === other.id)).toBe(false);
  });
});

function directorStore(dir: string) {
  const directors = new DirectorStore(join(dir, 'directors.json'));
  directors.create({
    pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS', engine: 'codex', modelID: 'gpt-test', effort: 'medium', mode: 'plan',
    directory: LOCAL_PATH, ref: { kind: 'local-codex', threadId: 'thread-dir', directory: LOCAL_PATH },
  });
  return directors;
}

async function startApi(extra: Partial<ApiDeps>): Promise<{ base: string; close: () => Promise<void> }> {
  const tmp = tempDir('fx-project-integration-http-');
  cleanups.push(tmp.cleanup);
  const late: { office?: Office } = {};
  const accounts = new AccountsService({ dirs: [], home: tmp.dir, env: {}, onChange: () => late.office?.markDirty() });
  const office = new Office({ names: new NameStore(null), version: '9.9.9', startedAt: Date.now(), accounts: (s) => accounts.list(s), sources: () => [], accountName: () => undefined });
  late.office = office;
  const hub = new Hub(office, { throttleMs: 10 });
  hub.start();
  const api = createApiHandler({ office, hub, accounts, sources: () => [], version: '9.9.9', inDocker: false, ...extra });
  const guard = createRequestGuard({ allowedHosts: new Set(['fx-intelligence.lan']) });
  const server = http.createServer((req, res) => {
    if (guard(req, res)) return;
    if (!api(req, res, new URL(req.url ?? '/', 'http://x'))) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise((ok) => { hub.stop(); server.closeAllConnections(); server.close(() => ok()); }),
  };
}

describe('Projetos + Diretores + Especialistas + Reunião', () => {
  it('limita o piloto e preserva novos encaminhamentos legados dos demais projetos', async () => {
    const ctx = setupIntegration(true, true);
    const other = ctx.store.createProject({ name: 'Outro projeto', locations: [{ computerId: 'local', path: 'C:\\Projetos\\outro' }] });
    ctx.store.confirmProject(other.id, 'Fábio');
    ctx.store.confirmLocation(other.id, other.locations[0].id, 'Fábio');
    ctx.store.setProjectStatus(other.id, 'active', 'Fábio', 'teste');
    const classify = createProjectForwardingClassifier(ctx.integration);
    expect(classify({ pc: 'local', path: LOCAL_PATH })).toMatchObject({ mode: 'catalog-required', projectId: ctx.project.id });
    expect(classify({ pc: 'win10', path: WIN10_PATH })).toMatchObject({ mode: 'catalog-required' });
    expect(classify({ pc: 'local', path: 'C:\\Projetos\\outro' })).toEqual({ mode: 'legacy' });
    expect(ctx.integration.resolveForwarding({ projectId: other.id })).toMatchObject({ status: 'blocked', reason: 'pilot-not-enabled' });
    expect(ctx.integration.resolveForwarding({ projectId: ctx.project.id, pc: 'win10', path: WIN10_PATH })).toMatchObject({ status: 'blocked' });
    expect(ctx.integration.resolveForwarding({ projectId: ctx.project.id })).toMatchObject({ status: 'resolved', locationId: ctx.localLocation.id });
    const directors = directorStore(ctx.tmp.dir);
    const env = await startApi({ directors, resolveProjectForwarding: ctx.resolver, classifyProjectForwarding: classify });
    cleanups.push(env.close);
    const send = (project: string, projectId?: string) => fetch(`${env.base}/api/directors/local/delegations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetKey: 'legacy:test', targetKind: 'local-codex', targetName: 'Agente', project, ...(projectId ? { projectId } : {}), instruction: 'teste', complexity: 'low', status: 'proposed' }),
    });
    expect((await send('C:\\Projetos\\outro')).status).toBe(200);
    expect((await send(LOCAL_PATH)).status).toBe(400);
    expect((await send('C:\\Projetos\\outro', other.id)).status).toBe(409);
    expect((await send(LOCAL_PATH, ctx.project.id)).status).toBe(200);
  });

  it('resolve projectId para computador/diretor/local autorizado e bloqueia local WIN10 pendente', () => {
    const ctx = setupIntegration();
    const resolved = ctx.integration.resolveForwarding({ projectId: ctx.project.id });
    expect(resolved).toMatchObject({
      status: 'resolved', projectId: ctx.project.id, projectName: 'Portal Gestor',
      directorId: 'local', computerId: 'local', path: LOCAL_PATH, locationId: ctx.localLocation.id,
    });
    const win10 = ctx.integration.resolveForwarding({ projectId: ctx.project.id, pc: 'PC-REMOTO' });
    expect(win10).toMatchObject({ status: 'blocked', reason: 'location-unauthorized' });
    const mismatch = ctx.integration.resolveForwarding({ projectId: ctx.project.id, directorId: 'win10' });
    expect(mismatch).toMatchObject({ status: 'blocked', reason: 'director-mismatch' });
    const disabled = setupIntegration(false).integration.resolveForwarding({ projectId: ctx.project.id });
    expect(disabled).toMatchObject({ status: 'blocked', reason: 'integration-disabled' });
  });

  it('não libera outro local confirmado do mesmo projeto fora do lote e mantém o bloqueio após desativação', () => {
    const ctx = setupIntegration(true, true);
    const remote = ctx.project.locations.find((location) => location.computerId === 'win10')!;
    ctx.store.confirmLocation(ctx.project.id, remote.id, 'Fábio');
    expect(ctx.integration.resolveForwarding({ projectId: ctx.project.id, pc: 'win10', path: WIN10_PATH }))
      .toMatchObject({ status: 'blocked', reason: 'pilot-not-enabled' });
    const classify = createProjectForwardingClassifier(ctx.integration);
    ctx.store.setProjectStatus(ctx.project.id, 'inactive', 'Fábio', 'Pausa do piloto');
    expect(classify({ pc: 'local', path: LOCAL_PATH })).toMatchObject({ mode: 'catalog-required', projectId: ctx.project.id });
  });

  it('Especialista usa o mesmo projectId, valida local no servidor e preserva custo/cancelamento', async () => {
    const ctx = setupIntegration();
    const store = new SpecialistStore(join(ctx.tmp.dir, 'specialists.json'));
    const directors = directorStore(ctx.tmp.dir);
    const calls: string[] = [];
    const runtime = {
      async execute(input: { invocation: { projectId?: string; locationId?: string; computerId?: string; project: string } }) {
        calls.push(input.invocation.project);
        return {
          answer: 'FX_STATUS=OK\nResumo: ok\nEntregas/arquivos: nenhum\nEvidências: teste\nRiscos e pendências: nenhum\nPróximo passo: nenhum',
          targetKind: 'local-opencode' as const,
          targetKey: 'local-opencode:sess-1',
          sessionId: 'sess-1',
        };
      },
    };
    const service = new SpecialistService({
      enabled: true,
      store,
      directors,
      catalog: { async models() { return [{ id: 'free-model', providerID: 'opencode', cost: { input: 0, output: 0 }, free: true }]; } },
      runtime,
      resolveProject: ctx.resolver,
      now: () => 1_000_000,
    });
    const profile = store.createProfile({
      name: 'Revisor', role: 'revisao', enabled: true, allowedPcs: ['local', 'win10'], allowedProjects: [LOCAL_PATH, WIN10_PATH],
      engine: 'opencode', modelID: 'free-model', providerID: 'opencode', costPolicy: 'free-only',
    });
    const invoked = await service.invoke({ directorId: 'local', profileId: profile.id, projectId: ctx.project.id, project: '', pc: '', objective: 'revisar' });
    const done = await service.waitFor(invoked.id);
    expect(done).toMatchObject({
      status: 'done', projectId: ctx.project.id, locationId: ctx.localLocation.id, computerId: 'local',
      project: LOCAL_PATH, projectName: 'Portal Gestor', costKind: 'free',
    });
    expect(calls).toEqual([LOCAL_PATH]);
    await expect(service.invoke({
      directorId: 'local', profileId: profile.id, projectId: ctx.project.id, project: WIN10_PATH, pc: 'PC-REMOTO', objective: 'bloqueado',
    })).rejects.toMatchObject({ status: 403 });
    expect(calls).toHaveLength(1);
    const disabled = new SpecialistService({
      enabled: true, store, directors,
      catalog: { async models() { return []; } }, runtime, resolveProject: setupIntegration(false).resolver,
    });
    await expect(disabled.invoke({ directorId: 'local', profileId: profile.id, projectId: ctx.project.id, project: '', pc: '', objective: 'off' }))
      .rejects.toMatchObject({ status: 503 });
  });

  it('Diretor grava projectId/local e bloqueia encaminhamento para local não autorizado preservando fila', async () => {
    const ctx = setupIntegration();
    const directors = directorStore(ctx.tmp.dir);
    const env = await startApi({
      directors,
      resolveProjectForwarding: ctx.resolver,
      projectIntegration: createProjectIntegrationRoutes(ctx.integration),
    });
    cleanups.push(env.close);
    const status = await (await fetch(`${env.base}/api/project-integration/status`)).json() as { enabled: boolean };
    expect(status.enabled).toBe(true);
    const resolve = await (await fetch(`${env.base}/api/project-integration/resolve?projectId=${encodeURIComponent(ctx.project.id)}`)).json() as { resolution: { status: string; directorId?: string } };
    expect(resolve.resolution).toMatchObject({ status: 'resolved', directorId: 'local' });
    const ok = await fetch(`${env.base}/api/directors/local/delegations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: ctx.project.id, pc: 'local', project: LOCAL_PATH,
        targetKey: 'local-codex:thread-agent', targetKind: 'local-codex', targetName: 'Agente', instruction: 'fazer', complexity: 'low', status: 'proposed',
      }),
    });
    expect(ok.status).toBe(200);
    const okBody = await ok.json() as { delegation: { projectId: string; locationId: string; computerId: string; project: string; projectName: string } };
    expect(okBody.delegation).toMatchObject({
      projectId: ctx.project.id, locationId: ctx.localLocation.id, computerId: 'local', project: LOCAL_PATH, projectName: 'Portal Gestor',
      responsibleDirectorId: 'local', responsibleDirectorName: 'ATLAS',
    });
    const before = directors.get('local')!.delegations.length;
    const blocked = await fetch(`${env.base}/api/directors/local/delegations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: ctx.project.id, pc: 'PC-REMOTO', project: WIN10_PATH,
        targetKey: 'fx:win10:task-1', targetKind: 'fx', workerId: 'win10', targetName: 'Agente', instruction: 'bloqueado', complexity: 'low', status: 'proposed',
      }),
    });
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toMatchObject({ ok: false, reason: 'location-unauthorized' });
    expect(directors.get('local')!.delegations).toHaveLength(before);
  });

  it('SL REUNIÃO associa projectId, resolve contexto autorizado e não inicia modelo automaticamente', async () => {
    const ctx = setupIntegration();
    const directors = directorStore(ctx.tmp.dir);
    const meetingStore = new MeetingStore(join(ctx.tmp.dir, 'meetings.json'));
    const calls: string[] = [];
    const runtime = { async execute(input: { participant: { name: string } }) { calls.push(input.participant.name); throw new Error('não deveria executar'); } };
    const store = new SpecialistStore(join(ctx.tmp.dir, 'specialists-meet.json'));
    const profile = store.createProfile({
      name: 'Ana', role: 'investigacao', enabled: true, allowedPcs: ['local'], allowedProjects: [LOCAL_PATH],
      engine: 'opencode', modelID: 'free-model', providerID: 'opencode', costPolicy: 'free-only',
    });
    const service = new MeetingService({
      enabled: true, store: meetingStore, directors,
      workers: { list: () => [] },
      specialists: { listProfiles: () => [profile] },
      catalog: { async models() { return [{ id: 'free-model', providerID: 'opencode', free: true, cost: { input: 0, output: 0 }, price: 'free' }]; } },
      runtime,
      resolveProject: ctx.resolver,
    });
    const meeting = await service.create({
      title: 'Reunião Portal', projectId: ctx.project.id,
      agenda: { objective: 'Planejar', topics: ['T'], requiredOutputs: ['propostas'] },
      limits: { speechTimeoutMs: 3_000, maxRounds: 1 },
      participants: [{ kind: 'specialist', refId: profile.id, pc: 'local', project: LOCAL_PATH }],
    });
    expect(meeting).toMatchObject({
      status: 'draft', projectId: ctx.project.id, projectName: 'Portal Gestor', projectPath: LOCAL_PATH,
      locationId: ctx.localLocation.id, computerId: 'local',
    });
    expect(meeting.contextRequests).toContainEqual({ project: LOCAL_PATH, computer: 'local' });
    expect(calls).toHaveLength(0);
    await expect(service.create({
      title: 'Bloqueada', projectId: ctx.project.id, pc: 'PC-REMOTO', projectPath: WIN10_PATH,
      agenda: { objective: 'Planejar', topics: ['T'], requiredOutputs: ['propostas'] },
      limits: { speechTimeoutMs: 3_000, maxRounds: 1 },
      participants: [{ kind: 'specialist', refId: profile.id, pc: 'local', project: LOCAL_PATH }],
    })).rejects.toMatchObject({ status: 403 });
  });

  it('projectId-only não altera delegações antigas sem projectId', async () => {
    const ctx = setupIntegration();
    const directors = directorStore(ctx.tmp.dir);
    directors.addDelegation('local', {
      targetKey: 'legacy:1', targetKind: 'local-codex', targetName: 'Legado', project: 'C:\\Legado', projectName: 'Legado',
      instruction: 'antiga', complexity: 'low', status: 'working', chainId: 'chain-old',
    });
    expect(directors.get('local')!.delegations[0]).toMatchObject({ targetKey: 'legacy:1', chainId: 'chain-old', project: 'C:\\Legado' });
    expect(directors.get('local')!.delegations[0].projectId).toBeUndefined();
  });
});
