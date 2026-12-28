import { createHash } from 'node:crypto';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../accounts/service';
import { DirectorInbox } from '../directors/inbox';
import { DirectorStore } from '../directors/store';
import { createApiHandler, type ApiDeps } from '../http/app';
import { createRequestGuard } from '../http/guard';
import { Hub } from '../http/sse';
import { setQuiet } from '../log';
import { NameStore } from '../model/names';
import { Office } from '../model/office';
import { tempDir } from '../test/fixtures';
import { ProjectCatalogStore } from './catalog-store';
import { ProjectIntegrationService, createProjectForwardingResolver } from './integration';
import { createProjectIntegrationRoutes } from './integration-http';

setQuiet(true);
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  setQuiet(true);
});

const NOTE_PATH = 'C:\\Projetos\\portal_gestor';
const R_PATH = 'R:\\PROJETOS-REMOTOS\\portal_gestor';

function hash(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function setup(opts: { enabled?: boolean } = {}) {
  const tmp = tempDir('fx-project-integration-http-');
  cleanups.push(tmp.cleanup);
  const catalogFile = join(tmp.dir, 'project-catalog.json');
  const store = new ProjectCatalogStore(catalogFile);
  store.ensureComputer({ id: 'local', hostname: 'NOTEBOOK', label: 'NOTEBOOK', aliases: ['NOTEBOOK'], kind: 'local', directorId: 'local', directorName: 'ATLAS' });
  store.ensureComputer({ id: 'w-win', hostname: 'PC-REMOTO', label: 'PC-REMOTO', aliases: ['PC-REMOTO', 'WIN10'], kind: 'worker', directorId: 'w-win', directorName: 'VEGA' });
  const ant = store.createProject({
    name: 'Portal Gestor',
    aliases: ['portal_gestor'],
    locations: [
      { computerId: 'local', path: NOTE_PATH, role: 'primary' },
      { computerId: 'w-win', path: R_PATH, role: 'deploy' },
    ],
  });
  store.confirmProject(ant.id, 'Revisor');
  store.confirmLocation(ant.id, ant.locations[0].id, 'Revisor');
  store.setProjectStatus(ant.id, 'active', 'Revisor', 'piloto');
  const inactive = store.createProject({ name: 'Projeto Inativo', locations: [{ computerId: 'local', path: 'C:\\Projetos\\Inativo' }] });
  store.confirmProject(inactive.id, 'Revisor');
  store.confirmLocation(inactive.id, inactive.locations[0].id, 'Revisor');
  const amb1 = store.createProject({ name: 'Ambíguo A', locations: [{ computerId: 'local', path: 'C:\\Compartilhado' }] });
  store.confirmProject(amb1.id, 'Revisor');
  store.confirmLocation(amb1.id, amb1.locations[0].id, 'Revisor');
  store.setProjectStatus(amb1.id, 'active', 'Revisor', 'piloto');
  const amb2 = store.createProject({ name: 'Ambíguo B', locations: [{ computerId: 'w-win', path: 'C:\\Compartilhado' }] });
  store.confirmProject(amb2.id, 'Revisor');
  store.confirmLocation(amb2.id, amb2.locations[0].id, 'Revisor');
  store.setProjectStatus(amb2.id, 'active', 'Revisor', 'piloto');
  const multi = store.createProject({
    name: 'Vários Locais',
    locations: [{ computerId: 'local', path: 'C:\\Multi A' }, { computerId: 'local', path: 'C:\\Multi B' }],
  });
  store.confirmProject(multi.id, 'Revisor');
  for (const location of multi.locations) store.confirmLocation(multi.id, location.id, 'Revisor');
  store.setProjectStatus(multi.id, 'active', 'Revisor', 'piloto');

  const directors = new DirectorStore(join(tmp.dir, 'directors.json'));
  const created = directors.create({
    pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS', engine: 'codex', modelID: 'gpt-test', effort: 'medium', mode: 'plan',
    directory: NOTE_PATH, ref: { kind: 'local-codex', threadId: 'thread-atlas', directory: NOTE_PATH },
  });
  if (!created.ok) throw new Error(created.error);
  expect(directors.addDelegation('local', {
    id: 'dlg_existing', targetKey: 'local-codex:thread-atlas', targetKind: 'local-codex', targetName: 'Agente Existente',
    project: 'C:\\Projetos\\Existente', projectName: 'Existente', instruction: 'delegação antiga', complexity: 'low',
    status: 'proposed', auto: false, round: 1,
  }).ok).toBe(true);
  const inbox = new DirectorInbox(join(tmp.dir, 'director-inbox.json'));
  inbox.put('local', { id: 'inbox_existing', text: 'mensagem antiga na fila', createdAt: 10, status: 'pending', recorded: false });

  const tasks = Array.from({ length: 12 }, (_, index) => ({
    id: `auto-${index}`,
    computerId: index < 2 ? 'local' : 'w-win',
    computerName: index < 2 ? 'NOTEBOOK' : 'PC-REMOTO',
    taskName: `Tarefa ${index}`,
    workingDirectory: index < 2 ? NOTE_PATH : R_PATH,
  }));
  const service = new ProjectIntegrationService({
    enabled: opts.enabled !== false,
    store,
    directors,
    workers: [{ id: 'w-win', name: 'PC-REMOTO', status: 'online' }],
    automationTasks: () => tasks,
  });
  return { tmp, catalogFile, store, directors, inbox, ant, inactive, amb1, amb2, multi, service };
}

async function start(extra: Partial<ApiDeps> = {}): Promise<{ base: string; close: () => Promise<void> }> {
  const tmp = tempDir('fx-project-integration-http-srv-');
  cleanups.push(tmp.cleanup);
  const late: { office?: Office } = {};
  const accounts = new AccountsService({ dirs: [], home: tmp.dir, env: {}, onChange: () => late.office?.markDirty() });
  const office = new Office({
    names: new NameStore(null), version: '9.9.9', startedAt: Date.now(), accounts: (s) => accounts.list(s), sources: () => [], accountName: () => undefined,
  });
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

async function json(res: Response): Promise<Record<string, any>> {
  return await res.json() as Record<string, any>;
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

describe('API de integração do Cadastro de Projetos com Diretores', () => {
  it('desligada: status false, resolve 503 e o fluxo legado de delegação continua funcionando sem tocar no catálogo', async () => {
    const ctx = setup({ enabled: false });
    const before = hash(ctx.catalogFile);
    const env = await start({
      directors: ctx.directors,
      directorInbox: ctx.inbox,
      projectIntegration: createProjectIntegrationRoutes(ctx.service),
    });
    cleanups.push(env.close);
    const status = await json(await fetch(`${env.base}/api/project-integration/status`));
    expect(status).toMatchObject({ enabled: false, catalog: false, projects: 0, computers: 0 });
    expect((await fetch(`${env.base}/api/project-integration/resolve?projectId=${encodeURIComponent(ctx.ant.id)}`)).status).toBe(503);

    const disabledProjectId = await fetch(`${env.base}/api/directors/local/delegations`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({ targetKey: 'local-codex:thread-atlas', targetKind: 'local-codex', targetName: 'Agente', project: NOTE_PATH, projectName: 'Portal', instruction: 'teste', complexity: 'low', status: 'proposed', auto: false, round: 1, projectId: ctx.ant.id }),
    });
    expect(disabledProjectId.status).toBe(503);

    const legacy = await fetch(`${env.base}/api/directors/local/delegations`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({ targetKey: 'local-codex:thread-atlas', targetKind: 'local-codex', targetName: 'Agente Legado', project: 'C:\\Projetos\\Legado', projectName: 'Legado', instruction: 'fluxo legado', complexity: 'low', status: 'proposed', auto: false, round: 1 }),
    });
    expect(legacy.status).toBe(200);
    const legacyBody = await json(legacy);
    expect(legacyBody.ok).toBe(true);
    expect(legacyBody.delegation.projectId).toBeUndefined();
    expect(ctx.directors.get('local')?.delegations.map((item) => item.id)).toContain('dlg_existing');
    expect(hash(ctx.catalogFile)).toBe(before);
  });

  it('expõe resolução, ambiguidades e locais não autorizados sem alterar o catálogo', async () => {
    const ctx = setup();
    const before = hash(ctx.catalogFile);
    const env = await start({
      directors: ctx.directors,
      directorInbox: ctx.inbox,
      projectIntegration: createProjectIntegrationRoutes(ctx.service),
      resolveProjectForwarding: createProjectForwardingResolver(ctx.service),
    });
    cleanups.push(env.close);
    expect(await json(await fetch(`${env.base}/api/project-integration/status`))).toMatchObject({
      enabled: true, catalog: true, projects: 5, computers: 2, workersOnline: 1, automationLinks: 12,
    });

    const resolved = await json(await fetch(`${env.base}/api/project-integration/resolve?projectId=${encodeURIComponent(ctx.ant.id)}&directorId=local`));
    expect(resolved.enabled).toBe(true);
    expect(resolved.resolution).toMatchObject({
      status: 'resolved', projectId: ctx.ant.id, directorId: 'local', directorName: 'ATLAS',
      computerId: 'local', locationId: ctx.ant.locations[0].id, path: NOTE_PATH,
    });
    expect(resolved.resolution.project.unauthorizedLocations.map((item: { path: string }) => item.path)).toContain(R_PATH);
    expect(resolved.resolution.project.automationCount).toBe(12);

    const pending = await json(await fetch(`${env.base}/api/project-integration/resolve?projectId=${encodeURIComponent(ctx.ant.id)}&directorId=local&pc=w-win&path=${encodeURIComponent(R_PATH)}`));
    expect(pending.resolution).toMatchObject({ status: 'blocked', reason: 'location-unauthorized' });
    expect(pending.resolution.unauthorizedLocations.map((item: { path: string }) => item.path)).toContain(R_PATH);

    const inactive = await json(await fetch(`${env.base}/api/project-integration/resolve?projectId=${encodeURIComponent(ctx.inactive.id)}&directorId=local`));
    expect(inactive.resolution).toMatchObject({ status: 'blocked', reason: 'project-inactive' });

    const ambiguous = await json(await fetch(`${env.base}/api/project-integration/resolve?projectId=${encodeURIComponent(ctx.amb1.id)}&directorId=local&path=${encodeURIComponent('C:\\Compartilhado')}`));
    expect(ambiguous.resolution).toMatchObject({ status: 'ambiguous', reason: 'path-ambiguous' });
    expect(ambiguous.resolution.candidates).toHaveLength(2);

    expect((await fetch(`${env.base}/api/project-integration/resolve`)).status).toBe(400);
    expect(hash(ctx.catalogFile)).toBe(before);
  });

  it('bloqueia encaminhamento integrado não autorizado/inativo/ambíguo preservando filas e delegações existentes', async () => {
    const ctx = setup();
    const beforeHash = hash(ctx.catalogFile);
    const beforeDirector = JSON.stringify(ctx.directors.get('local'));
    const beforeQueue = JSON.stringify(ctx.inbox.list('local'));
    const env = await start({
      directors: ctx.directors,
      directorInbox: ctx.inbox,
      projectIntegration: createProjectIntegrationRoutes(ctx.service),
      resolveProjectForwarding: createProjectForwardingResolver(ctx.service),
    });
    cleanups.push(env.close);

    const post = (body: Record<string, unknown>) => fetch(`${env.base}/api/directors/local/delegations`, {
      method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({
        targetKey: 'local-codex:thread-atlas', targetKind: 'local-codex', targetName: 'Agente',
        instruction: 'encaminhamento integrado', complexity: 'low', status: 'proposed', auto: false, round: 1, ...body,
      }),
    });

    const missing = await post({ project: NOTE_PATH, projectName: 'Portal' });
    expect(missing.status).toBe(400);

    const unauthorized = await post({ projectId: ctx.ant.id, pc: 'w-win', project: R_PATH, projectName: 'Portal' });
    expect(unauthorized.status).toBe(403);
    const unauthorizedBody = await json(unauthorized);
    expect(unauthorizedBody).toMatchObject({ ok: false, reason: 'location-unauthorized' });
    expect(unauthorizedBody.unauthorizedLocations.map((item: { path: string }) => item.path)).toContain(R_PATH);

    const inactive = await post({ projectId: ctx.inactive.id, project: 'C:\\Projetos\\Inativo', projectName: 'Projeto Inativo' });
    expect(inactive.status).toBe(409);
    expect(await json(inactive)).toMatchObject({ ok: false, reason: 'project-inactive' });

    const ambiguous = await post({ projectId: ctx.multi.id, pc: 'local', projectName: 'Vários Locais' });
    expect(ambiguous.status).toBe(409);
    expect(await json(ambiguous)).toMatchObject({ ok: false, reason: 'location-ambiguous' });
    expect((await json(await fetch(`${env.base}/api/directors/local/delegations`, {
      method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ projectId: ctx.multi.id, targetKey: 'local-codex:thread-atlas', targetKind: 'local-codex', targetName: 'Agente', instruction: 'x', complexity: 'low', status: 'proposed', auto: false, round: 1 }),
    }))).candidates).toHaveLength(2);

    expect(JSON.stringify(ctx.directors.get('local'))).toBe(beforeDirector);
    expect(JSON.stringify(ctx.inbox.list('local'))).toBe(beforeQueue);
    expect(hash(ctx.catalogFile)).toBe(beforeHash);
    const list = await json(await fetch(`${env.base}/api/directors`));
    expect(list.queues.local).toEqual(ctx.inbox.list('local'));
  });

  it('registra a delegação integrada somente no projeto/local autorizado do diretor responsável e preserva as anteriores', async () => {
    const ctx = setup();
    const env = await start({
      directors: ctx.directors,
      directorInbox: ctx.inbox,
      projectIntegration: createProjectIntegrationRoutes(ctx.service),
      resolveProjectForwarding: createProjectForwardingResolver(ctx.service),
    });
    cleanups.push(env.close);
    const beforeExisting = ctx.directors.get('local')?.delegations.find((item) => item.id === 'dlg_existing');
    const beforeQueue = JSON.stringify(ctx.inbox.list('local'));

    const res = await fetch(`${env.base}/api/directors/local/delegations`, {
      method: 'POST', headers: JSON_HEADERS,
      body: JSON.stringify({
        targetKey: 'local-codex:thread-atlas', targetKind: 'local-codex', targetName: 'Agente',
        instruction: 'trabalhar no Portal autorizado', complexity: 'low', status: 'proposed', auto: false, round: 1,
        projectId: ctx.ant.id, pc: 'local', project: NOTE_PATH, projectName: 'nome antigo',
      }),
    });
    expect(res.status).toBe(200);
    const body = await json(res);
    expect(body.ok).toBe(true);
    expect(body.delegation).toMatchObject({
      projectId: ctx.ant.id, locationId: ctx.ant.locations[0].id, computerId: 'local',
      project: NOTE_PATH, projectName: 'Portal Gestor',
    });
    expect(body.delegation).toMatchObject({
      responsibleDirectorId: 'local', responsibleDirectorName: 'ATLAS',
    });
    expect(body.delegation.projectLocationId).toBeUndefined();
    const after = ctx.directors.get('local');
    expect(after?.delegations.find((item) => item.id === 'dlg_existing')).toEqual(beforeExisting);
    expect(after?.delegations.map((item) => item.id)).toEqual(['dlg_existing', body.delegation.id]);
    expect(JSON.stringify(ctx.inbox.list('local'))).toBe(beforeQueue);
  });
});
