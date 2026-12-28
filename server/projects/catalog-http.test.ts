import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AccountsService } from '../accounts/service';
import { createApiHandler, type ApiDeps } from '../http/app';
import { createRequestGuard } from '../http/guard';
import { Hub } from '../http/sse';
import { setQuiet } from '../log';
import { NameStore } from '../model/names';
import { Office } from '../model/office';
import { tempDir } from '../test/fixtures';
import { createProjectCatalogRoutes, type ProjectCatalogHttpOptions } from './catalog-http';
import { ProjectCatalogStore } from './catalog-store';
import { buildCatalogComputers } from './catalog-resolver';

setQuiet(true);
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
  setQuiet(true);
});

function setupCatalog(enabled = true) {
  const tmp = tempDir('fx-project-catalog-http-');
  cleanups.push(tmp.cleanup);
  const store = new ProjectCatalogStore(join(tmp.dir, 'project-catalog.json'));
  const computers = buildCatalogComputers({
    directors: [
      { id: 'local', pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS' },
      { id: 'w-srv', pc: 'w-srv', pcName: 'SRV', name: 'ORION' },
    ],
    workers: [{ id: 'w-srv', name: 'SERVIDOR' }],
  });
  for (const item of computers) {
    store.ensureComputer({
      id: item.id,
      hostname: item.hostname,
      label: item.label,
      aliases: item.aliases,
      kind: item.kind,
      ...(item.directorId ? { directorId: item.directorId } : {}),
      ...(item.directorName ? { directorName: item.directorName } : {}),
    });
  }
  const alpha = store.createProject({
    name: 'Portal Gestor',
    aliases: ['Portal Gestor', 'portal_gestor'],
    status: 'active',
    tags: ['financeiro'],
    knowledge: { aliases: ['Portal Gestor'], scopeProjectNames: [], noteFolders: ['Empresa Modelo/Desktop/Docs/PORTAL'] },
    locations: [{ computerId: 'local', path: 'C:\\Projetos\\portal_gestor', authorized: true }],
  });
  const beta = store.createProject({
    name: 'APP_MONITOR',
    aliases: ['app_monitor', 'APP Monitor'],
    tags: ['empresa-modelo'],
    locations: [{ computerId: 'w-srv', path: 'C:\\Projetos\\APP_MONITOR' }],
  });
  store.createProject({
    name: 'EmpresaModelo',
    kind: 'tooling',
    tags: ['financeiro'],
    locations: [{ computerId: 'w-srv', path: 'C:\\EmpresaModelo' }],
  });
  const tasks = [
    { id: 'auto-alpha', computerId: 'local', taskName: 'Rotina Alpha', projectName: 'portal_gestor', workingDirectory: 'C:\\Projetos\\portal_gestor', scriptPath: 'C:\\Projetos\\portal_gestor\\rodar.bat' },
    { id: 'auto-beta', computerId: 'w-srv', taskName: 'Monitor', projectName: 'relatorio', scriptPath: 'C:\\Projetos\\APP_MONITOR\\scripts\\monitor.ps1' },
    { id: 'auto-none', computerId: 'w-srv', taskName: 'Worker', projectName: 'Worker', scriptPath: 'C:\\Windows\\System32\\wscript.exe' },
  ];
  const options: ProjectCatalogHttpOptions = {
    enabled,
    store,
    computers: () => buildCatalogComputers({ directors: [{ id: 'local', pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS' }, { id: 'w-srv', pc: 'w-srv', pcName: 'SRV', name: 'ORION' }], workers: [{ id: 'w-srv', name: 'SERVIDOR' }], stored: store.listComputers() }),
    automationTasks: () => tasks,
  };
  return { tmp, store, alpha, beta, options };
}

async function start(extra: Partial<ApiDeps> = {}): Promise<{ base: string; close: () => Promise<void> }> {
  const tmp = tempDir('fx-project-catalog-http-srv-');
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

function raw(base: string, path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; body: string }> {
  const u = new URL(base);
  return new Promise((ok, fail) => {
    const req = http.request({ host: u.hostname, port: u.port, path, method: opts.method ?? 'GET', headers: opts.headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => { body += chunk; });
      res.on('end', () => ok({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', fail);
    req.end(opts.body);
  });
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

describe('API HTTP /api/project-catalog*', () => {
  it('desligado por padrão: não expõe dados nem lê o store; mutações retornam 503', async () => {
    const { options } = setupCatalog(false);
    const env = await start({ projectCatalog: createProjectCatalogRoutes(options) });
    cleanups.push(env.close);
    const list = await (await fetch(`${env.base}/api/project-catalog`)).json() as Record<string, unknown>;
    expect(list).toMatchObject({ enabled: false, total: 0, projects: [], counts: { active: 0, inactive: 0, archived: 0, unconfirmed: 0 } });
    expect(await (await fetch(`${env.base}/api/project-catalog/computers`)).json()).toEqual({ enabled: false, computers: [] });
    expect(await (await fetch(`${env.base}/api/project-catalog/status`)).json()).toMatchObject({ enabled: false, projects: 0, computers: 0, locations: 0 });
    expect(await (await fetch(`${env.base}/api/project-catalog/review-queue`)).json()).toEqual({ enabled: false, items: [] });
    expect((await fetch(`${env.base}/api/project-catalog/prj_00000000-0000-4000-8000-000000000001`)).status).toBe(404);
    expect((await fetch(`${env.base}/api/project-catalog`, { method: 'POST', headers: JSON_HEADERS, body: '{}' })).status).toBe(503);
  });

  it('expõe a fila de revisão em leitura sem confirmar projetos ou locais', async () => {
    const { options, store } = setupCatalog(true);
    const before = store.exportFile();
    const env = await start({ projectCatalog: createProjectCatalogRoutes(options) });
    cleanups.push(env.close);
    const response = await fetch(`${env.base}/api/project-catalog/review-queue`);
    const body = await response.json() as { enabled: boolean; items: Array<{ projectId: string; reasons: string[] }> };
    expect(response.status).toBe(200);
    expect(body.enabled).toBe(true);
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.items.some((item) => item.reasons.includes('location-unconfirmed'))).toBe(true);
    expect(store.exportFile()).toEqual(before);
  });

  it('lista, busca sem acento, filtra e detalha projetos com vínculo de automação em leitura', async () => {
    const { options, alpha, beta } = setupCatalog(true);
    const env = await start({ projectCatalog: createProjectCatalogRoutes(options) });
    cleanups.push(env.close);
    const all = await (await fetch(`${env.base}/api/project-catalog`)).json() as {
      enabled: boolean; total: number; projects: Array<Record<string, unknown>>; counts: Record<string, number>;
    };
    expect(all.enabled).toBe(true);
    expect(all.total).toBe(3);
    expect(all.counts).toMatchObject({ active: 1, inactive: 2, archived: 0, unconfirmed: 3 });
    expect(all.projects.map((item) => item.name)).toEqual(['APP_MONITOR', 'EmpresaModelo', 'Portal Gestor']);

    const search = await (await fetch(`${env.base}/api/project-catalog?q=portal`)).json() as { total: number; projects: Array<{ id: string; automationCount: number; automationLinked: boolean }> };
    expect(search.total).toBe(1);
    expect(search.projects[0]).toMatchObject({ id: alpha.id, automationCount: 1, automationLinked: true });

    const byComputer = await (await fetch(`${env.base}/api/project-catalog?computer=SERVIDOR`)).json() as { total: number; projects: Array<{ id: string }> };
    expect(byComputer.projects.map((item) => item.id).sort()).toEqual([beta.id, all.projects.find((item) => item.name === 'EmpresaModelo')!.id as string].sort());
    const byDirector = await (await fetch(`${env.base}/api/project-catalog?director=ORION`)).json() as { total: number };
    expect(byDirector.total).toBe(2);
    const byStatus = await (await fetch(`${env.base}/api/project-catalog?status=active`)).json() as { total: number };
    expect(byStatus.total).toBe(1);
    const byKind = await (await fetch(`${env.base}/api/project-catalog?kind=tooling`)).json() as { total: number };
    expect(byKind.total).toBe(1);
    const byKnowledge = await (await fetch(`${env.base}/api/project-catalog?hasKnowledge=1`)).json() as { total: number };
    expect(byKnowledge.total).toBe(1);
    const byAuthorized = await (await fetch(`${env.base}/api/project-catalog?authorized=1`)).json() as { total: number };
    expect(byAuthorized.total).toBe(1);
    const byAutomation = await (await fetch(`${env.base}/api/project-catalog?hasAutomation=1`)).json() as { total: number };
    expect(byAutomation.total).toBe(2);
    const unconfirmed = await (await fetch(`${env.base}/api/project-catalog?unconfirmed=1`)).json() as { total: number };
    expect(unconfirmed.total).toBe(3);
    const page = await (await fetch(`${env.base}/api/project-catalog?limit=1&offset=1&sort=name`)).json() as { total: number; projects: Array<{ name: string }>; limit: number; offset: number };
    expect(page).toMatchObject({ total: 3, limit: 1, offset: 1 });
    expect(page.projects[0].name).toBe('EmpresaModelo');

    const detail = await (await fetch(`${env.base}/api/project-catalog/${encodeURIComponent(beta.id)}`)).json() as {
      project: { id: string; computerLabels: string[] }; computers: unknown[]; linkedAutomations: Array<{ taskId: string; matchedBy: string; authorized: boolean }>;
    };
    expect(detail.project.id).toBe(beta.id);
    expect(detail.project.computerLabels).toEqual(['SRV (SERVIDOR)']);
    expect(detail.linkedAutomations).toEqual([
      expect.objectContaining({ taskId: 'auto-beta', matchedBy: 'path', authorized: false }),
    ]);
    const computersRes = await (await fetch(`${env.base}/api/project-catalog/computers`)).json() as { enabled: boolean; computers: Array<{ id: string }> };
    expect(computersRes.enabled).toBe(true);
    expect(computersRes.computers.length).toBeGreaterThanOrEqual(2);
    const status = await (await fetch(`${env.base}/api/project-catalog/status`)).json() as Record<string, unknown>;
    expect(status).toMatchObject({ enabled: true, projects: 3, locations: 3, linkedAutomations: 2 });
  });

  it('valida parâmetros (400), projeto inexistente (404) e métodos (405); não interfere em /api/projects', async () => {
    const { options } = setupCatalog(true);
    const env = await start({ projectCatalog: createProjectCatalogRoutes(options) });
    cleanups.push(env.close);
    for (const query of ['status=invalido', 'kind=outro', 'source=nao', 'hasAutomation=talvez', 'limit=0', 'limit=abc', 'limit=201', 'offset=-1', `q=${'a'.repeat(201)}`]) {
      expect((await fetch(`${env.base}/api/project-catalog?${query}`)).status, query).toBe(400);
    }
    expect((await fetch(`${env.base}/api/project-catalog/prj_nao_existe_123`)).status).toBe(404);
    expect((await fetch(`${env.base}/api/project-catalog`, { method: 'POST', headers: JSON_HEADERS, body: '{}' })).status).toBe(400);
    expect((await fetch(`${env.base}/api/project-catalog/status`, { method: 'POST', headers: JSON_HEADERS, body: '{}' })).status).toBe(405);
    const legacy = await fetch(`${env.base}/api/projects`);
    expect(legacy.status).toBe(200);
    expect(await legacy.json()).toEqual({ projects: [] });
  });

  it('aplica trava local: Host não local e acesso remoto recebem 403; handler ausente recebe 404', async () => {
    const { options } = setupCatalog(true);
    const env = await start({ projectCatalog: createProjectCatalogRoutes(options) });
    cleanups.push(env.close);
    expect((await raw(env.base, '/api/project-catalog', { headers: { Host: 'fx-intelligence.lan' } })).status).toBe(403);
    const remoteEnv = await start({ projectCatalog: createProjectCatalogRoutes(options), remote: { is: () => true, allows: () => false } });
    cleanups.push(remoteEnv.close);
    expect((await fetch(`${remoteEnv.base}/api/project-catalog`)).status).toBe(403);
    const noHandler = await start();
    cleanups.push(noHandler.close);
    expect((await fetch(`${noHandler.base}/api/project-catalog`)).status).toBe(404);
  });
});

describe('API HTTP /api/project-catalog* — edição e revisão humana', () => {
  const JSON_HEADERS = { 'Content-Type': 'application/json' };

  it('desligado: leitura de duplicidades informa disabled e todas as mutações retornam 503', async () => {
    const { options, alpha } = setupCatalog(false);
    const env = await start({ projectCatalog: createProjectCatalogRoutes(options) });
    cleanups.push(env.close);
    expect(await (await fetch(`${env.base}/api/project-catalog/duplicates`)).json()).toEqual({ enabled: false, duplicates: [] });
    for (const [method, path] of [
      ['PATCH', `/api/project-catalog/${alpha.id}`],
      ['POST', `/api/project-catalog/${alpha.id}/confirm`],
      ['POST', `/api/project-catalog/${alpha.id}/status`],
      ['PATCH', `/api/project-catalog/${alpha.id}/locations/${alpha.locations[0].id}`],
      ['POST', `/api/project-catalog/${alpha.id}/locations/${alpha.locations[0].id}/confirm`],
      ['POST', '/api/project-catalog/duplicates/decision'],
    ] as const) {
      expect((await fetch(`${env.base}${path}`, { method, headers: JSON_HEADERS, body: JSON.stringify({ status: 'active', decision: 'separate', groupKey: 'x' }) })).status, `${method} ${path}`).toBe(503);
    }
  });

  it('edita metadados/local, confirma projeto e local individualmente e aplica validações de ator e caminho', async () => {
    const { options, alpha, beta, store } = setupCatalog(true);
    store.createProject({ name: 'Conflito local', locations: [{ computerId: 'local', path: 'C:\\ConflitoLocal' }] });
    const env = await start({ projectCatalog: createProjectCatalogRoutes(options) });
    cleanups.push(env.close);
    const patch = (id: string, body: Record<string, unknown>) => fetch(`${env.base}/api/project-catalog/${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(body),
    });
    expect((await patch(alpha.id, { name: 'Sem ator' })).status).toBe(400);
    const editedRes = await patch(alpha.id, { actor: 'Ana', name: 'Portal Editado', code: 'ANT', aliases: ['Portal Editado', 'antigo'], tags: ['novo'], notes: 'editado via API' });
    expect(editedRes.status).toBe(200);
    const edited = await editedRes.json() as { ok: boolean; project: { id: string; name: string; code: string; aliases: string[]; tags: string[]; notes: string } };
    expect(edited.project).toMatchObject({ id: alpha.id, name: 'Portal Editado', code: 'ANT', aliases: ['Portal Editado', 'antigo'], tags: ['novo'], notes: 'editado via API' });

    const confirm = await fetch(`${env.base}/api/project-catalog/${encodeURIComponent(alpha.id)}/confirm`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ actor: 'Ana' }) });
    expect(confirm.status).toBe(200);
    expect((await confirm.json() as { project: { lastConfirmedBy: string; lastConfirmedAt: number } }).project).toMatchObject({ lastConfirmedBy: 'Ana' });
    const confirmLoc = await fetch(`${env.base}/api/project-catalog/${encodeURIComponent(alpha.id)}/locations/${encodeURIComponent(alpha.locations[0].id)}/confirm`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ actor: 'Bia' }) });
    expect(confirmLoc.status).toBe(200);
    const confirmedProject = await confirmLoc.json() as { project: { locations: Array<Record<string, unknown>> } };
    expect(confirmedProject.project.locations[0]).toMatchObject({ authorized: true, lastConfirmedBy: 'Bia' });

    // Local inválido e conflito no mesmo PC são rejeitados; mesmo caminho em outro PC é permitido.
    const editLocation = (projectId: string, locationId: string, body: Record<string, unknown>) => fetch(`${env.base}/api/project-catalog/${encodeURIComponent(projectId)}/locations/${encodeURIComponent(locationId)}`, {
      method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(body),
    });
    expect((await editLocation(alpha.id, alpha.locations[0].id, { actor: 'Ana', path: 'C:\\' })).status).toBe(400);
    expect((await editLocation(alpha.id, alpha.locations[0].id, { actor: 'Ana', path: 'C:\\ConflitoLocal' })).status).toBe(409);
    const crossPc = await editLocation(alpha.id, alpha.locations[0].id, { actor: 'Ana', path: 'C:\\Projetos\\APP_MONITOR' });
    expect(crossPc.status).toBe(200);
    const crossProject = await crossPc.json() as { project: { locations: Array<Record<string, unknown>> } };
    expect(crossProject.project.locations[0].path).toBe('C:\\Projetos\\APP_MONITOR');

    const detail = await (await fetch(`${env.base}/api/project-catalog/${encodeURIComponent(alpha.id)}`)).json() as { audit: Array<{ action: string; actor: string }>; duplicates: unknown[] };
    expect(detail.audit.some((entry) => entry.action === 'edit' && entry.actor === 'Ana')).toBe(true);
    expect(detail.audit.some((entry) => entry.action === 'confirm' && entry.actor === 'Ana')).toBe(true);
    expect(detail.audit.some((entry) => entry.action === 'location-confirm' && entry.actor === 'Bia')).toBe(true);
    expect(Array.isArray(detail.duplicates)).toBe(true);

    // Ativação exige confirmação do projeto e de ao menos um local autorizado.
    const status = (id: string, body: Record<string, unknown>) => fetch(`${env.base}/api/project-catalog/${encodeURIComponent(id)}/status`, {
      method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body),
    });
    expect((await status(beta.id, { actor: 'Ana', status: 'active' })).status).toBe(409);
    await fetch(`${env.base}/api/project-catalog/${encodeURIComponent(beta.id)}/confirm`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ actor: 'Ana' }) });
    expect((await status(beta.id, { actor: 'Ana', status: 'active' })).status).toBe(409);
    await fetch(`${env.base}/api/project-catalog/${encodeURIComponent(beta.id)}/locations/${encodeURIComponent(beta.locations[0].id)}/confirm`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ actor: 'Bia' }) });
    expect((await status(beta.id, { actor: 'Ana', status: 'active', reason: 'Liberado' })).status).toBe(200);
    expect((await status(beta.id, { actor: 'Ana', status: 'inactive' })).status).toBe(200);
    const archived = await status(beta.id, { actor: 'Ana', status: 'archived', reason: 'Arquivado para teste' });
    expect(archived.status).toBe(200);
    const restored = await status(beta.id, { actor: 'Bia', status: 'active', reason: 'Rollback de arquivamento' });
    expect(restored.status).toBe(200);
    expect((await restored.json() as { project: { status: string } }).project.status).toBe('active');
    expect(store.getProject(beta.id)?.status).toBe('active');
  });

  it('protege autorizações: PATCH authorized:true falha, mudar caminho/computador invalida e reavalia o estado', async () => {
    const { options, beta } = setupCatalog(true);
    const env = await start({ projectCatalog: createProjectCatalogRoutes(options) });
    cleanups.push(env.close);
    const confirmProject = () => fetch(`${env.base}/api/project-catalog/${encodeURIComponent(beta.id)}/confirm`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ actor: 'Ana' }) });
    const confirmLocation = () => fetch(`${env.base}/api/project-catalog/${encodeURIComponent(beta.id)}/locations/${encodeURIComponent(beta.locations[0].id)}/confirm`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ actor: 'Bia' }) });
    const status = (value: string) => fetch(`${env.base}/api/project-catalog/${encodeURIComponent(beta.id)}/status`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ actor: 'Ana', status: value }) });
    const patchLocation = (body: Record<string, unknown>) => fetch(`${env.base}/api/project-catalog/${encodeURIComponent(beta.id)}/locations/${encodeURIComponent(beta.locations[0].id)}`, { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(body) });
    await confirmProject();
    await confirmLocation();
    expect((await status('active')).status).toBe(200);
    expect((await patchLocation({ actor: 'Ana', authorized: true })).status).toBe(400);
    const moved = await patchLocation({ actor: 'Ana', path: 'C:\\Projetos\\APP_MONITOR_MOVIDO' });
    expect(moved.status).toBe(200);
    const movedBody = await moved.json() as { project: { status: string; locations: Array<Record<string, unknown>> } };
    expect(movedBody.project.status).toBe('inactive');
    expect(movedBody.project.locations[0]).toMatchObject({ path: 'C:\\Projetos\\APP_MONITOR_MOVIDO', authorized: false });
    expect(movedBody.project.locations[0].lastConfirmedAt).toBeUndefined();
    expect(movedBody.project.locations[0].lastConfirmedBy).toBeUndefined();
    expect((await status('active')).status).toBe(409);
    await confirmLocation();
    expect((await status('active')).status).toBe(200);
    const movedPc = await patchLocation({ actor: 'Ana', computerId: 'local' });
    expect(movedPc.status).toBe(200);
    const movedPcBody = await movedPc.json() as { project: { status: string; locations: Array<Record<string, unknown>> } };
    expect(movedPcBody.project.status).toBe('inactive');
    expect(movedPcBody.project.locations[0]).toMatchObject({ computerId: 'local', authorized: false });
    expect(movedPcBody.project.locations[0].lastConfirmedAt).toBeUndefined();
    const detail = await (await fetch(`${env.base}/api/project-catalog/${encodeURIComponent(beta.id)}`)).json() as { audit: Array<{ action: string; changes?: Array<{ field: string; to?: string }> }> };
    expect(detail.audit.some((entry) => entry.action === 'location-edit' && entry.changes?.some((change) => change.field === 'authorized' && change.to === 'false'))).toBe(true);
    expect(detail.audit.some((entry) => entry.action === 'status' && entry.changes?.some((change) => change.to === 'inactive'))).toBe(true);
  });

  it('revisa duplicidades, registra decisão humana e une manualmente só com confirmação explícita', async () => {
    const { options, store } = setupCatalog(true);
    const dupA = store.createProject({ name: 'Dup HTTP A', aliases: ['dup-http'], locations: [{ computerId: 'local', path: 'C:\\DupHTTP' }] });
    const dupB = store.createProject({ name: 'Dup HTTP B', aliases: ['dup-http'], locations: [{ computerId: 'w-srv', path: 'C:\\DupHTTP' }] });
    const env = await start({ projectCatalog: createProjectCatalogRoutes(options) });
    cleanups.push(env.close);
    const groupsRes = await fetch(`${env.base}/api/project-catalog/duplicates`);
    expect(groupsRes.status).toBe(200);
    const groups = (await groupsRes.json() as { enabled: boolean; duplicates: Array<{ groupKey: string; kind: string; key: string; projectIds: string[]; decision?: { decision: string } }> }).duplicates;
    expect(groups.some((group) => group.kind === 'alias-collision' && group.key === 'dup-http')).toBe(true);
    expect(groups.some((group) => group.kind === 'same-path-different-computers' && group.key === 'C:\\DupHTTP')).toBe(true);
    const aliasGroup = groups.find((group) => group.kind === 'alias-collision' && group.key === 'dup-http');
    expect(aliasGroup).toBeDefined();
    if (!aliasGroup) return;
    const decide = (body: Record<string, unknown>) => fetch(`${env.base}/api/project-catalog/duplicates/decision`, {
      method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body),
    });
    expect((await decide({ groupKey: aliasGroup.groupKey, decision: 'separate', actor: 'Ana' })).status).toBe(200);
    let after = (await (await fetch(`${env.base}/api/project-catalog/duplicates`)).json() as { duplicates: Array<{ groupKey: string; decision?: { decision: string; decidedBy: string } }> }).duplicates;
    expect(after.find((group) => group.groupKey === aliasGroup.groupKey)?.decision).toMatchObject({ decision: 'separate', decidedBy: 'Ana' });
    expect((await decide({ groupKey: aliasGroup.groupKey, decision: 'defer', actor: 'Bia', note: 'Revisar depois' })).status).toBe(200);
    expect((await decide({ groupKey: aliasGroup.groupKey, decision: 'merge', actor: 'Bia', sourceProjectId: dupB.id, targetProjectId: dupA.id })).status).toBe(400);
    expect((await decide({ groupKey: aliasGroup.groupKey, decision: 'merge', actor: 'Bia', sourceProjectId: dupA.id, targetProjectId: dupA.id, confirmMerge: true })).status).toBe(400);
    const mergedRes = await decide({
      groupKey: aliasGroup.groupKey, decision: 'merge', actor: 'Bia', note: 'Unir manualmente',
      sourceProjectId: dupB.id, targetProjectId: dupA.id, confirmMerge: true,
    });
    expect(mergedRes.status).toBe(200);
    const merged = await mergedRes.json() as { decision: { decision: string; decidedBy: string; mergedIntoProjectId: string }; project: { id: string; locations: Array<{ role: string; computerId: string }> } };
    expect(merged.decision).toMatchObject({ decision: 'merge', decidedBy: 'Bia', mergedIntoProjectId: dupA.id });
    expect(merged.project.id).toBe(dupA.id);
    expect(merged.project.locations).toHaveLength(2);
    expect(merged.project.locations.filter((location) => location.role === 'primary')).toHaveLength(1);
    const sourceRes = await (await fetch(`${env.base}/api/project-catalog/${encodeURIComponent(dupB.id)}`)).json() as { project: { status: string; mergedIntoId: string; locations: unknown[] } };
    expect(sourceRes.project).toMatchObject({ status: 'archived', mergedIntoId: dupA.id, locations: [] });
    expect(store.getProject(dupB.id)?.mergedIntoId).toBe(dupA.id);
    expect((await fetch(`${env.base}/api/project-catalog/duplicates/decision`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ groupKey: 'inexistente', decision: 'separate', actor: 'Ana' }) })).status).toBe(409);
  });

  it('protege mutações com a trava local/remota', async () => {
    const { options, alpha } = setupCatalog(true);
    const env = await start({ projectCatalog: createProjectCatalogRoutes(options) });
    cleanups.push(env.close);
    const path = `/api/project-catalog/${alpha.id}/confirm`;
    expect((await raw(env.base, path, { method: 'POST', headers: { Host: 'fx-intelligence.lan', 'Content-Type': 'application/json' }, body: JSON.stringify({ actor: 'Ana' }) })).status).toBe(403);
    const remoteEnv = await start({ projectCatalog: createProjectCatalogRoutes(options), remote: { is: () => true, allows: () => false } });
    cleanups.push(remoteEnv.close);
    expect((await fetch(`${remoteEnv.base}${path}`, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ actor: 'Ana' }) })).status).toBe(403);
  });
});
