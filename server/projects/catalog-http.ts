// Rotas locais /api/project-catalog* (consulta e edição humana do cadastro).
// A trava de loopback/remoto é conferida em server/http/app.ts. Com FX_PROJECT_CATALOG_ENABLED=0
// nenhuma rota lê o store nem expõe/edita projetos; devolve apenas enabled:false (mutações 503).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { sendJson } from '../http/app';
import { tr } from '../../shared/i18n';
import { buildProjectReviewQueue } from '../../shared/project-review';
import {
  PROJECT_CATALOG_FILE_VERSION,
  PROJECT_CATALOG_LIMITS,
  PROJECT_KINDS,
  PROJECT_ORIGIN_KINDS,
  PROJECT_STATUSES,
  catalogCounts,
  isProjectCatalogSort,
  isProjectKind,
  isProjectOriginKind,
  isProjectStatus,
  linkAutomationTasks,
  projectMatchesFilters,
  projectView,
  sortProjectViews,
  type AutomationProjectLink,
  type CatalogAutomationTask,
  type CatalogComputer,
  type ProjectCatalogCounts,
  type ProjectCatalogFilter,
  type ProjectCatalogQuery,
  type ProjectCatalogSort,
  type ProjectCatalogView,
  type ProjectRecord,
} from '../../shared/project-catalog';
import { ProjectCatalogError, type ProjectCatalogStore } from './catalog-store';

export interface ProjectCatalogHttpOptions {
  enabled: boolean;
  store?: ProjectCatalogStore;
  /** Computadores atuais (store + diretores/Workers em leitura); ausente = usa os computadores do store. */
  computers?: () => CatalogComputer[];
  /** Tarefas de automação para vínculo/filtro em leitura; nunca são alteradas. */
  automationTasks?: () => CatalogAutomationTask[];
}

const MAX_BODY = 256 * 1024;

function methodNotAllowed(res: ServerResponse, allow: string): void {
  res.setHeader('Allow', allow);
  sendJson(res, 405, { error: tr('método não permitido') });
}

function readOnlyMethod(method: string): boolean {
  return method === 'GET' || method === 'HEAD';
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new ProjectCatalogError(413, tr('Corpo grande demais.')));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim();
        const parsed = text ? JSON.parse(text) as unknown : {};
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return reject(new ProjectCatalogError(400, tr('Esperado um objeto JSON.')));
        resolve(parsed as Record<string, unknown>);
      } catch (error) {
        reject(error instanceof ProjectCatalogError ? error : new ProjectCatalogError(400, tr('JSON inválido.')));
      }
    });
    req.on('error', reject);
  });
}

function fail(res: ServerResponse, error: unknown): void {
  if (res.headersSent) return void res.destroy();
  if (error instanceof ProjectCatalogError) {
    sendJson(res, error.status, { error: error.message });
    return;
  }
  sendJson(res, 500, { error: tr('erro interno') });
}

function parseBool(value: string | null): boolean | undefined | 'invalid' {
  if (value === null || value.trim() === '') return undefined;
  const normalized = value.trim().toLowerCase();
  if (['1', 'true', 'yes', 'sim', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'nao', 'não', 'off'].includes(normalized)) return false;
  return 'invalid';
}

interface ParsedQuery {
  filter: ProjectCatalogFilter;
  sort: ProjectCatalogSort;
  limit: number;
  offset: number;
}

function parseQuery(params: URLSearchParams): ParsedQuery | { error: string } {
  const rawQuery = (params.get('q') ?? '').trim();
  if (rawQuery.length > PROJECT_CATALOG_LIMITS.maxQueryLength) {
    return { error: tr('Consulta grande demais (máximo {0} caracteres).', [PROJECT_CATALOG_LIMITS.maxQueryLength]) };
  }
  const filter: ProjectCatalogFilter = {};
  if (rawQuery) filter.query = rawQuery;
  const statusRaw = (params.get('status') ?? '').trim();
  if (statusRaw) {
    if (!isProjectStatus(statusRaw)) return { error: tr('Filtro de estado inválido (use active, inactive ou archived).') };
    filter.status = statusRaw;
  }
  const kindRaw = (params.get('kind') ?? '').trim();
  if (kindRaw) {
    if (!isProjectKind(kindRaw)) return { error: tr('Filtro de tipo inválido (use project, workspace, tooling ou archived-copy).') };
    filter.kind = kindRaw;
  }
  const sourceRaw = (params.get('source') ?? '').trim();
  if (sourceRaw) {
    if (!isProjectOriginKind(sourceRaw)) return { error: tr('Filtro de origem inválido.') };
    filter.source = sourceRaw;
  }
  const computer = (params.get('computer') ?? '').trim();
  if (computer.length > 200) return { error: tr('Filtro de computador inválido.') };
  if (computer) filter.computer = computer;
  const director = (params.get('director') ?? '').trim();
  if (director.length > 200) return { error: tr('Filtro de diretor inválido.') };
  if (director) filter.director = director;
  const tag = (params.get('tag') ?? '').trim();
  if (tag.length > 200) return { error: tr('Filtro de tag inválido.') };
  if (tag) filter.tag = tag;
  for (const [param, key] of [
    ['hasKnowledge', 'hasKnowledge'],
    ['hasAutomation', 'hasAutomation'],
    ['unconfirmed', 'unconfirmed'],
    ['authorized', 'authorized'],
  ] as const) {
    const parsed = parseBool(params.get(param));
    if (parsed === 'invalid') return { error: tr('Filtro booleano inválido: {0}.', [param]) };
    if (parsed !== undefined) filter[key] = parsed;
  }
  const sortRaw = (params.get('sort') ?? '').trim();
  if (sortRaw && !isProjectCatalogSort(sortRaw)) return { error: tr('Ordenação inválida (use name, updated, confirmed ou lastSeen).') };
  const sort: ProjectCatalogSort = sortRaw && isProjectCatalogSort(sortRaw) ? sortRaw : 'name';
  const limitRaw = (params.get('limit') ?? '').trim();
  let limit = 50;
  if (limitRaw) {
    if (!/^\d+$/.test(limitRaw)) return { error: tr('Limite inválido: use um inteiro entre 1 e {0}.', [PROJECT_CATALOG_LIMITS.maxLimit]) };
    limit = Number.parseInt(limitRaw, 10);
    if (limit < 1 || limit > PROJECT_CATALOG_LIMITS.maxLimit) {
      return { error: tr('Limite inválido: use um inteiro entre 1 e {0}.', [PROJECT_CATALOG_LIMITS.maxLimit]) };
    }
  }
  const offsetRaw = (params.get('offset') ?? '').trim();
  let offset = 0;
  if (offsetRaw) {
    if (!/^\d+$/.test(offsetRaw)) return { error: tr('Deslocamento inválido.') };
    offset = Number.parseInt(offsetRaw, 10);
    if (!Number.isSafeInteger(offset) || offset < 0) return { error: tr('Deslocamento inválido.') };
  }
  return { filter, sort, limit, offset };
}

function disabledPayload(status: 'list' | 'computers' | 'status' | 'duplicates'): Record<string, unknown> {
  if (status === 'computers') return { enabled: false, computers: [] };
  if (status === 'status') {
    return { enabled: false, version: PROJECT_CATALOG_FILE_VERSION, projects: 0, computers: 0, locations: 0 };
  }
  if (status === 'duplicates') return { enabled: false, duplicates: [] };
  return {
    enabled: false,
    version: PROJECT_CATALOG_FILE_VERSION,
    total: 0,
    counts: { active: 0, inactive: 0, archived: 0, unconfirmed: 0 } satisfies ProjectCatalogCounts,
    projects: [],
  };
}

function decodeId(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new ProjectCatalogError(400, tr('ID de projeto inválido.'));
  }
}

export function createProjectCatalogRoutes(options: ProjectCatalogHttpOptions): (req: IncomingMessage, res: ServerResponse, url: URL) => void {
  return (req, res, url) => {
    const method = req.method ?? 'GET';
    const path = url.pathname;
    const read = readOnlyMethod(method);
    if (path !== '/api/project-catalog' && !path.startsWith('/api/project-catalog/')) {
      req.resume();
      sendJson(res, 404, { error: tr('rota desconhecida') });
      return;
    }
    if (!options.enabled) {
      req.resume();
      if (read && path === '/api/project-catalog') sendJson(res, 200, disabledPayload('list'));
      else if (read && path === '/api/project-catalog/computers') sendJson(res, 200, disabledPayload('computers'));
      else if (read && path === '/api/project-catalog/status') sendJson(res, 200, disabledPayload('status'));
      else if (read && path === '/api/project-catalog/duplicates') sendJson(res, 200, disabledPayload('duplicates'));
      else if (read && path === '/api/project-catalog/review-queue') sendJson(res, 200, { enabled: false, items: [] });
      else if (read) sendJson(res, 404, { error: tr('rota desconhecida') });
      else sendJson(res, 503, { enabled: false, error: tr('Catálogo de projetos desligado (FX_PROJECT_CATALOG_ENABLED=0).') });
      return;
    }
    const store = options.store;
    if (!store) {
      req.resume();
      sendJson(res, 503, { enabled: false, error: tr('Catálogo de projetos não configurado neste servidor.') });
      return;
    }
    try {
      const computers = options.computers ? options.computers() : store.listComputers();
      const tasks = options.automationTasks ? options.automationTasks() : [];
      const readCatalog = () => ({ computers, projects: store.listProjects() });
      const viewOf = (project: ProjectRecord): ProjectCatalogView => {
        const { counts: automationCounts } = linkAutomationTasks(readCatalog(), tasks);
        return projectView(project, computers, automationCounts);
      };
      const catalog = readCatalog();
      const { links, counts: automationCounts } = linkAutomationTasks(catalog, tasks);

      // ------------------------------------------------------------ consultas
      if (path === '/api/project-catalog' && method === 'POST') {
        readBody(req).then((body) => {
          const project = store.createDraftProject(body);
          sendJson(res, 201, { ok: true, project: viewOf(project) });
        }).catch((error) => fail(res, error));
        return;
      }
      const splitMatch = /^\/api\/project-catalog\/([^/]+)\/locations\/([^/]+)\/split$/.exec(path);
      if (splitMatch && method === 'POST') {
        readBody(req).then((body) => {
          const result = store.splitLocation(decodeId(splitMatch[1]), decodeId(splitMatch[2]), body);
          sendJson(res, 201, { ok: true, source: viewOf(result.source), project: viewOf(result.project) });
        }).catch((error) => fail(res, error));
        return;
      }
      if (read && (path === '/api/project-catalog' || path === '/api/project-catalog/')) {
        const parsed = parseQuery(url.searchParams);
        if ('error' in parsed) { sendJson(res, 400, { error: parsed.error }); return; }
        const allViews = catalog.projects.map((project) => projectView(project, computers, automationCounts));
        const filtered = allViews.filter((project) => projectMatchesFilters(project, computers, parsed.filter, automationCounts));
        const sorted = sortProjectViews(filtered, parsed.sort);
        const page = sorted.slice(parsed.offset, parsed.offset + parsed.limit);
        sendJson(res, 200, {
          enabled: true,
          version: PROJECT_CATALOG_FILE_VERSION,
          total: sorted.length,
          counts: catalogCounts(catalog.projects),
          duplicates: store.listDuplicateGroups().length,
          limit: parsed.limit,
          offset: parsed.offset,
          sort: parsed.sort,
          projects: page,
        });
        return;
      }
      if (read && path === '/api/project-catalog/status') {
        const duplicates = store.listDuplicateGroups();
        sendJson(res, 200, {
          enabled: true,
          version: PROJECT_CATALOG_FILE_VERSION,
          updatedAt: store.exportFile().updatedAt,
          projects: catalog.projects.length,
          computers: computers.length,
          locations: catalog.projects.reduce((sum, project) => sum + project.locations.length, 0),
          counts: catalogCounts(catalog.projects),
          linkedAutomations: [...automationCounts.values()].reduce((sum, value) => sum + value, 0),
          unconfirmed: catalog.projects.filter((project) => projectView(project, computers, automationCounts).unconfirmed).length,
          duplicates: duplicates.length,
          pendingDuplicateDecisions: duplicates.filter((group) => !group.decision || group.decision.decision === 'defer').length,
        });
        return;
      }
      if (read && path === '/api/project-catalog/computers') {
        sendJson(res, 200, { enabled: true, computers });
        return;
      }
      if (read && path === '/api/project-catalog/duplicates') {
        sendJson(res, 200, { enabled: true, duplicates: store.listDuplicateGroups() });
        return;
      }
      if (read && path === '/api/project-catalog/review-queue') {
        sendJson(res, 200, { enabled: true, items: buildProjectReviewQueue(catalog.projects, store.listDuplicateGroups()) });
        return;
      }

      // ------------------------------------------------------------ mutações humanas
      if (path === '/api/project-catalog/duplicates/decision' && method === 'POST') {
        readBody(req).then((body) => {
          const result = store.decideDuplicate({
            groupKey: body.groupKey,
            decision: body.decision,
            actor: body.actor,
            note: body.note,
            sourceProjectId: body.sourceProjectId,
            targetProjectId: body.targetProjectId,
            confirmMerge: body.confirmMerge === true,
          });
          sendJson(res, 200, {
            ok: true,
            decision: result.decision,
            ...(result.project ? { project: viewOf(result.project) } : {}),
          });
        }).catch((error) => fail(res, error));
        return;
      }
      const locationMatch = /^\/api\/project-catalog\/([^/]+)\/locations\/([^/]+)$/.exec(path);
      if (locationMatch) {
        const id = decodeId(locationMatch[1]);
        const locationId = decodeId(locationMatch[2]);
        if (method === 'PATCH') {
          readBody(req).then((body) => {
            const project = store.editLocation(id, locationId, body, body.actor);
            sendJson(res, 200, { ok: true, project: viewOf(project) });
          }).catch((error) => fail(res, error));
          return;
        }
        if (method === 'POST' && /\/confirm$/.test(path)) {
          // Rota .../locations/:locationId/confirm é tratada abaixo; aqui só PATCH do local.
        }
        methodNotAllowed(res, 'PATCH');
        return;
      }
      const locationConfirmMatch = /^\/api\/project-catalog\/([^/]+)\/locations\/([^/]+)\/confirm$/.exec(path);
      if (locationConfirmMatch && method === 'POST') {
        const id = decodeId(locationConfirmMatch[1]);
        const locationId = decodeId(locationConfirmMatch[2]);
        readBody(req).then((body) => {
          const project = store.confirmLocation(id, locationId, body.actor);
          sendJson(res, 200, { ok: true, project: viewOf(project) });
        }).catch((error) => fail(res, error));
        return;
      }
      const actionMatch = /^\/api\/project-catalog\/([^/]+)\/(confirm|status)$/.exec(path);
      if (actionMatch) {
        const id = decodeId(actionMatch[1]);
        const action = actionMatch[2];
        if (method !== 'POST') { methodNotAllowed(res, 'POST'); return; }
        readBody(req).then((body) => {
          const project = action === 'confirm'
            ? store.confirmProject(id, body.actor)
            : store.setProjectStatus(id, body.status, body.actor, body.reason);
          sendJson(res, 200, { ok: true, project: viewOf(project) });
        }).catch((error) => fail(res, error));
        return;
      }
      const one = /^\/api\/project-catalog\/([^/]+)$/.exec(path);
      if (one) {
        const id = decodeId(one[1]);
        if (!id || id.length > 120) { sendJson(res, 400, { error: tr('ID de projeto inválido.') }); return; }
        if (read) {
          const project = store.getProject(id);
          if (!project) { sendJson(res, 404, { error: tr('Projeto não encontrado no catálogo.') }); return; }
          const view = projectView(project, computers, automationCounts);
          sendJson(res, 200, {
            enabled: true,
            version: PROJECT_CATALOG_FILE_VERSION,
            project: view,
            computers,
            linkedAutomations: linkedAutomationsFor(project, tasks, links),
            duplicates: store.listDuplicateGroups().filter((group) => group.projectIds.includes(id)),
            audit: store.listAudit(id),
          });
          return;
        }
        if (method === 'PATCH') {
          readBody(req).then((body) => {
            const project = store.editProject(id, body, body.actor);
            sendJson(res, 200, { ok: true, project: viewOf(project) });
          }).catch((error) => fail(res, error));
          return;
        }
        methodNotAllowed(res, 'GET, HEAD, PATCH');
        return;
      }
      if (path === '/api/project-catalog' || path === '/api/project-catalog/') {
        methodNotAllowed(res, 'GET, HEAD');
        return;
      }
      if (path === '/api/project-catalog/duplicates') {
        methodNotAllowed(res, 'GET, HEAD');
        return;
      }
      if (path === '/api/project-catalog/status' || path === '/api/project-catalog/computers') {
        methodNotAllowed(res, 'GET, HEAD');
        return;
      }
      req.resume();
      sendJson(res, 404, { error: tr('rota desconhecida') });
    } catch (error) {
      fail(res, error);
    }
  };
}

function linkedAutomationsFor(
  project: ProjectRecord,
  tasks: readonly CatalogAutomationTask[],
  links: ReadonlyMap<string, AutomationProjectLink>,
): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  tasks.forEach((task, index) => {
    const key = task.id || `${task.computerId}:${task.taskName ?? task.projectName ?? index}`;
    const link = links.get(key);
    if (!link || link.status !== 'resolved' || link.projectId !== project.id) return;
    out.push({
      taskId: task.id ?? key,
      taskName: task.taskName,
      computerId: task.computerId,
      computerName: task.computerName,
      projectName: task.projectName,
      matchedBy: link.matchedBy,
      locationId: link.locationId,
      path: link.path,
      authorized: link.authorized,
    });
  });
  return out;
}

// Mantém os enums disponíveis para documentação/testes sem importar direto do shared.
export { PROJECT_KINDS, PROJECT_ORIGIN_KINDS, PROJECT_STATUSES };
export type { ProjectCatalogQuery, ProjectCatalogView };
