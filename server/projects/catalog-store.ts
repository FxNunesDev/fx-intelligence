// Store atômico do Cadastro Central de Projetos (data/project-catalog.json, versão 1).
// Nunca altera outros stores/dados operacionais; IDs prj_<uuid> são gerados uma vez e persistidos.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { tr } from '../../shared/i18n';
import {
  PROJECT_CATALOG_FILE_VERSION,
  PROJECT_CATALOG_LIMITS,
  PROJECT_KINDS,
  PROJECT_LOCATION_ROLES,
  PROJECT_ORIGIN_KINDS,
  PROJECT_STATUSES,
  cleanProjectText,
  dedupeAliases,
  detectProjectDuplicates,
  isProjectAuditAction,
  isProjectDuplicateDecisionKind,
  isProjectDuplicateKind,
  isProjectKind,
  isProjectLocationRole,
  isProjectOriginKind,
  isProjectStatus,
  normalizeProjectText,
  projectPathKey,
  validateProjectPath,
  withDuplicateDecisions,
  type CatalogComputer,
  type DuplicateGroupView,
  type ProjectAuditAction,
  type ProjectCatalogAuditChange,
  type ProjectCatalogAuditEntry,
  type ProjectCatalogFile,
  type ProjectCreateInput,
  type ProjectDuplicateDecision,
  type ProjectDuplicateDecisionKind,
  type ProjectDuplicateKind,
  type ProjectEditPatch,
  type ProjectKnowledgeRef,
  type ProjectLocation,
  type ProjectLocationEditPatch,
  type ProjectLocationInput,
  type ProjectLocationRole,
  type ProjectOriginKind,
  type ProjectRecord,
  type ProjectSourceRef,
  type ProjectStatus,
} from '../../shared/project-catalog';

export class ProjectCatalogError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ProjectCatalogError';
  }
}

const PROJECT_ID_RE = /^prj_[A-Za-z0-9-]{8,}$/;
const LOCATION_ID_RE = /^loc_[A-Za-z0-9-]{8,}$/;

function finiteTime(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : fallback;
}

function cleanList(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    const text = item.replace(/\s+/g, ' ').trim().slice(0, maxLen);
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function sanitizeOrigin(raw: unknown, now: number): ProjectSourceRef {
  const obj = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const kind: ProjectOriginKind = isProjectOriginKind(obj.kind) ? obj.kind : 'manual';
  const detail = cleanProjectText(obj.detail, 400);
  return {
    kind,
    at: finiteTime(obj.at, now),
    ...(detail ? { detail } : {}),
  };
}

function sanitizeKnowledge(raw: unknown): ProjectKnowledgeRef | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const aliases = dedupeAliases(Array.isArray(value.aliases) ? value.aliases : []);
  const scopeProjectNames = dedupeAliases(Array.isArray(value.scopeProjectNames) ? value.scopeProjectNames : [], 20);
  const noteFolders = cleanList(value.noteFolders, 50, 500);
  if (!aliases.length && !scopeProjectNames.length && !noteFolders.length) return undefined;
  return { aliases, scopeProjectNames, noteFolders };
}

function sanitizeComputer(raw: unknown, now: number): CatalogComputer | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const id = cleanProjectText(value.id, 120);
  if (!id) return undefined;
  const hostname = cleanProjectText(value.hostname, 160) || (id === 'local' ? 'NOTEBOOK' : id);
  const label = cleanProjectText(value.label, 120) || hostname;
  const aliases = dedupeAliases(Array.isArray(value.aliases) ? value.aliases : [], 30);
  const directorId = cleanProjectText(value.directorId, 120);
  const directorName = cleanProjectText(value.directorName, 120);
  return {
    id,
    hostname,
    label,
    aliases,
    kind: value.kind === 'local' || id === 'local' ? 'local' : 'worker',
    ...(directorId ? { directorId } : {}),
    ...(directorName ? { directorName } : {}),
    updatedAt: finiteTime(value.updatedAt, now),
  };
}

function sanitizeLocation(raw: unknown, now: number, projectOrigin: ProjectSourceRef, computerExists: (id: string) => boolean): ProjectLocation | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const id = cleanProjectText(value.id, 120);
  if (!id || !LOCATION_ID_RE.test(id)) return undefined;
  const computerId = cleanProjectText(value.computerId, 120);
  if (!computerId || !computerExists(computerId)) return undefined;
  const valid = validateProjectPath(value.path);
  if (!valid.ok) return undefined;
  const computerName = cleanProjectText(value.computerName, 160);
  const pathAliases = cleanList(value.pathAliases, PROJECT_CATALOG_LIMITS.maxAliasesPerItem, 2_000)
    .filter((alias) => alias.toLowerCase() !== valid.path.toLowerCase());
  const role: ProjectLocationRole = isProjectLocationRole(value.role) ? value.role : 'primary';
  const parentLocationId = cleanProjectText(value.parentLocationId, 120);
  const notes = cleanProjectText(value.notes, PROJECT_CATALOG_LIMITS.maxNotesLength);
  const lastSeenAt = finiteTime(value.lastSeenAt);
  const lastConfirmedAt = finiteTime(value.lastConfirmedAt);
  const lastConfirmedBy = cleanProjectText(value.lastConfirmedBy, 120);
  return {
    id,
    computerId,
    ...(computerName ? { computerName } : {}),
    path: valid.path,
    pathAliases,
    role,
    authorized: value.authorized === true,
    ...(parentLocationId ? { parentLocationId } : {}),
    origin: sanitizeOrigin(value.origin, projectOrigin.at || now),
    ...(lastSeenAt ? { lastSeenAt } : {}),
    ...(lastConfirmedAt ? { lastConfirmedAt } : {}),
    ...(lastConfirmedBy ? { lastConfirmedBy } : {}),
    createdAt: finiteTime(value.createdAt, now),
    updatedAt: finiteTime(value.updatedAt, now),
    ...(notes ? { notes } : {}),
  };
}

function sanitizeProject(raw: unknown, now: number, computerExists: (id: string) => boolean, projectExists: (id: string) => boolean): ProjectRecord | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const id = cleanProjectText(value.id, 120);
  if (!id || !PROJECT_ID_RE.test(id)) return undefined;
  const name = cleanProjectText(value.name, PROJECT_CATALOG_LIMITS.maxNameLength);
  if (!name) return undefined;
  const kind = isProjectKind(value.kind) ? value.kind : 'project';
  const status: ProjectStatus = isProjectStatus(value.status) ? value.status : 'inactive';
  const statusReason = cleanProjectText(value.statusReason, 400);
  const aliases = dedupeAliases(Array.isArray(value.aliases) ? value.aliases : []);
  const tags = dedupeAliases(Array.isArray(value.tags) ? value.tags : [], PROJECT_CATALOG_LIMITS.maxTags);
  const code = cleanProjectText(value.code, 40);
  const origin = sanitizeOrigin(value.origin, now);
  const mergedIntoId = cleanProjectText(value.mergedIntoId, 120);
  const mergedAt = finiteTime(value.mergedAt);
  const locationsRaw = Array.isArray(value.locations) ? value.locations : [];
  const seenLocations = new Set<string>();
  const locations: ProjectLocation[] = [];
  for (const item of locationsRaw) {
    const location = sanitizeLocation(item, now, origin, computerExists);
    if (!location) continue;
    const key = `${location.computerId}:${projectPathKey(location.path)}`;
    if (seenLocations.has(key)) continue;
    seenLocations.add(key);
    locations.push(location);
    if (locations.length >= PROJECT_CATALOG_LIMITS.maxLocationsPerProject) break;
  }
  const mergedPlaceholder = status === 'archived' && !!mergedIntoId;
  if (!locations.length && !mergedPlaceholder) return undefined;
  const originComputerIdRaw = cleanProjectText(value.originComputerId, 120);
  const originComputerId = computerExists(originComputerIdRaw) ? originComputerIdRaw : (locations[0]?.computerId ?? 'local');
  const responsibleDirectorId = cleanProjectText(value.responsibleDirectorId, 120);
  const parentRaw = cleanProjectText(value.parentProjectId, 120);
  const parentProjectId = parentRaw && projectExists(parentRaw) ? parentRaw : undefined;
  const knowledge = sanitizeKnowledge(value.knowledge);
  const lastSeenAt = finiteTime(value.lastSeenAt);
  const lastSeenSource = isProjectOriginKind(value.lastSeenSource) ? value.lastSeenSource : undefined;
  const lastConfirmedAt = finiteTime(value.lastConfirmedAt);
  const lastConfirmedBy = cleanProjectText(value.lastConfirmedBy, 120);
  const notes = cleanProjectText(value.notes, PROJECT_CATALOG_LIMITS.maxNotesLength);
  return {
    id,
    name,
    ...(code ? { code } : {}),
    kind,
    aliases,
    status,
    statusChangedAt: finiteTime(value.statusChangedAt, now),
    ...(statusReason ? { statusReason } : {}),
    ...(responsibleDirectorId ? { responsibleDirectorId } : {}),
    originComputerId,
    ...(parentProjectId ? { parentProjectId } : {}),
    locations,
    ...(knowledge ? { knowledge } : {}),
    tags,
    origin,
    ...(lastConfirmedAt ? { lastConfirmedAt } : {}),
    ...(lastConfirmedBy ? { lastConfirmedBy } : {}),
    ...(lastSeenAt ? { lastSeenAt } : {}),
    ...(lastSeenSource ? { lastSeenSource } : {}),
    ...(notes ? { notes } : {}),
    ...(mergedIntoId ? { mergedIntoId } : {}),
    ...(mergedAt ? { mergedAt } : {}),
    createdAt: finiteTime(value.createdAt, now),
    updatedAt: finiteTime(value.updatedAt, now),
  };
}

function sanitizeAuditEntry(raw: unknown, now: number): ProjectCatalogAuditEntry | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const id = cleanProjectText(value.id, 120);
  const actor = cleanProjectText(value.actor, 120);
  const summary = cleanProjectText(value.summary, 800);
  if (!id || !actor || !summary || !isProjectAuditAction(value.action)) return undefined;
  const changesRaw = Array.isArray(value.changes) ? value.changes : [];
  const changes: ProjectCatalogAuditChange[] = [];
  for (const item of changesRaw) {
    if (!item || typeof item !== 'object') continue;
    const change = item as Record<string, unknown>;
    const field = cleanProjectText(change.field, 120);
    if (!field) continue;
    const from = cleanProjectText(change.from, 800);
    const to = cleanProjectText(change.to, 800);
    changes.push({ field, ...(from ? { from } : {}), ...(to ? { to } : {}) });
    if (changes.length >= 30) break;
  }
  const projectId = cleanProjectText(value.projectId, 120);
  const locationId = cleanProjectText(value.locationId, 120);
  const targetProjectId = cleanProjectText(value.targetProjectId, 120);
  const groupKey = cleanProjectText(value.groupKey, 1_000);
  return {
    id,
    at: finiteTime(value.at, now),
    actor,
    action: value.action as ProjectAuditAction,
    ...(projectId ? { projectId } : {}),
    ...(locationId ? { locationId } : {}),
    ...(targetProjectId ? { targetProjectId } : {}),
    ...(groupKey ? { groupKey } : {}),
    summary,
    ...(changes.length ? { changes } : {}),
  };
}

function sanitizeDecision(raw: unknown, now: number): ProjectDuplicateDecision | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const id = cleanProjectText(value.id, 120);
  const groupKey = cleanProjectText(value.groupKey, 1_000);
  const key = cleanProjectText(value.key, 500);
  const decidedBy = cleanProjectText(value.decidedBy, 120);
  if (!id || !groupKey || !key || !decidedBy || !isProjectDuplicateKind(value.kind) || !isProjectDuplicateDecisionKind(value.decision)) return undefined;
  const projectIds = Array.isArray(value.projectIds)
    ? [...new Set(value.projectIds.map((item) => cleanProjectText(item, 120)).filter(Boolean))].slice(0, 50)
    : [];
  const note = cleanProjectText(value.note, 1_000);
  const sourceProjectId = cleanProjectText(value.sourceProjectId, 120);
  const targetProjectId = cleanProjectText(value.targetProjectId, 120);
  const mergedIntoProjectId = cleanProjectText(value.mergedIntoProjectId, 120);
  return {
    id,
    groupKey,
    kind: value.kind as ProjectDuplicateKind,
    key,
    projectIds,
    decision: value.decision as ProjectDuplicateDecisionKind,
    decidedBy,
    decidedAt: finiteTime(value.decidedAt, now),
    ...(note ? { note } : {}),
    ...(sourceProjectId ? { sourceProjectId } : {}),
    ...(targetProjectId ? { targetProjectId } : {}),
    ...(mergedIntoProjectId ? { mergedIntoProjectId } : {}),
  };
}

export interface ProjectCatalogStoreOptions {
  now?: () => number;
  uuid?: () => string;
}

const MAX_AUDIT = 2_000;
const MAX_DUPLICATE_DECISIONS = 500;

export class ProjectCatalogStore {
  private computers = new Map<string, CatalogComputer>();
  private projects = new Map<string, ProjectRecord>();
  private audit: ProjectCatalogAuditEntry[] = [];
  private duplicateDecisions: ProjectDuplicateDecision[] = [];
  private updatedAt = 0;
  private readonly now: () => number;
  private readonly uuid: () => string;

  constructor(private readonly file?: string, opts: ProjectCatalogStoreOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.uuid = opts.uuid ?? randomUUID;
    this.load();
  }

  listComputers(): CatalogComputer[] {
    return [...this.computers.values()].map((item) => structuredClone(item)).sort((a, b) => a.label.localeCompare(b.label, 'pt-BR') || a.id.localeCompare(b.id));
  }

  getComputer(id: string): CatalogComputer | undefined {
    const found = this.computers.get(id.trim());
    return found ? structuredClone(found) : undefined;
  }

  /** Cria registro independente em revisão. A autorização do local e a ativação são etapas separadas. */
  createDraftProject(input: { name?: unknown; computerId?: unknown; path?: unknown; actor?: unknown; confirmCreate?: unknown }): ProjectRecord {
    const actor = this.requireActor(input?.actor);
    if (input.confirmCreate !== true) throw new ProjectCatalogError(409, tr('Confirme explicitamente a criação do projeto.'));
    const name = cleanProjectText(input.name, PROJECT_CATALOG_LIMITS.maxNameLength);
    const computerId = cleanProjectText(input.computerId, 120);
    const path = typeof input.path === 'string' ? input.path.trim() : '';
    if (!name || !computerId || !path) throw new ProjectCatalogError(400, tr('Informe nome, computador e caminho do projeto.'));
    return this.mutate(() => {
      const now = this.now();
      const project = this.createProjectRecord({
        name, status: 'inactive', origin: { kind: 'manual', at: now }, originComputerId: computerId,
        locations: [{ computerId, path, role: 'primary', authorized: false }],
      }, false);
      this.pushAudit(now, actor, 'create', 'Projeto independente criado para revisão.', { projectId: project.id, locationId: project.locations[0].id });
      return project;
    });
  }

  /** Separa um local de um registro compartilhado, preservando sua identidade e o histórico de origem. */
  splitLocation(projectId: string, locationId: string, input: { name?: unknown; actor?: unknown; confirmSplit?: unknown }): { source: ProjectRecord; project: ProjectRecord } {
    const actor = this.requireActor(input?.actor);
    if (input.confirmSplit !== true) throw new ProjectCatalogError(409, tr('Confirme explicitamente a separação do local.'));
    const name = cleanProjectText(input.name, PROJECT_CATALOG_LIMITS.maxNameLength);
    if (!name) throw new ProjectCatalogError(400, tr('Informe o nome do projeto.'));
    return this.mutate(() => {
      const source = this.projects.get(projectId.trim());
      if (!source) throw new ProjectCatalogError(404, tr('Projeto não encontrado no catálogo.'));
      if (source.mergedIntoId || source.status === 'archived') throw new ProjectCatalogError(409, tr('Projeto unido ou arquivado não pode ser separado.'));
      const location = source.locations.find(item => item.id === locationId.trim());
      if (!location) throw new ProjectCatalogError(404, tr('Local do projeto não encontrado.'));
      if (source.locations.length < 2) throw new ProjectCatalogError(409, tr('A separação exige outro local no projeto de origem.'));
      const now = this.now();
      source.locations = source.locations.filter(item => item.id !== location.id);
      if (!source.locations.some(item => item.role === 'primary')) source.locations[0].role = 'primary';
      if (source.status === 'active' && !this.canActivate(source)) {
        throw new ProjectCatalogError(409, tr('A separação removeria o último local autorizado do projeto ativo.'));
      }
      const created = this.createProjectRecord({
        name, status: 'inactive', origin: { kind: 'manual', at: now }, originComputerId: location.computerId,
        locations: [{ computerId: location.computerId, path: location.path, role: 'primary', authorized: false }],
      }, false);
      const project = this.projects.get(created.id)!;
      const moved: ProjectLocation = { ...location, role: 'primary', authorized: false, updatedAt: now };
      delete moved.lastConfirmedAt;
      delete moved.lastConfirmedBy;
      project.locations = [moved];
      source.updatedAt = now;
      this.pushAudit(now, actor, 'split', `Local separado para o projeto ${name}; autorização revogada para nova revisão.`, {
        projectId: source.id, targetProjectId: project.id, locationId: moved.id,
        changes: [{ field: 'location-project', from: source.id, to: project.id }],
      });
      return { source: structuredClone(source), project: structuredClone(project) };
    });
  }

  listProjects(): ProjectRecord[] {
    return [...this.projects.values()].map((item) => structuredClone(item)).sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id));
  }

  getProject(id: string): ProjectRecord | undefined {
    const found = this.projects.get(id.trim());
    return found ? structuredClone(found) : undefined;
  }

  findByLocation(computerId: string, path: string): { project: ProjectRecord; location: ProjectLocation } | undefined {
    const key = projectPathKey(path);
    for (const project of this.projects.values()) {
      for (const location of project.locations) {
        if (location.computerId === computerId && projectPathKey(location.path) === key) {
          return { project: structuredClone(project), location: structuredClone(location) };
        }
      }
    }
    return undefined;
  }

  exportFile(): ProjectCatalogFile {
    return {
      version: PROJECT_CATALOG_FILE_VERSION,
      updatedAt: this.updatedAt || this.now(),
      computers: this.listComputers(),
      projects: this.listProjects(),
      audit: structuredClone(this.audit),
      duplicateDecisions: structuredClone(this.duplicateDecisions),
    };
  }

  listAudit(projectId?: string): ProjectCatalogAuditEntry[] {
    const items = projectId
      ? this.audit.filter((entry) => entry.projectId === projectId || entry.targetProjectId === projectId)
      : this.audit;
    return structuredClone(items).reverse();
  }

  listDuplicateGroups(): DuplicateGroupView[] {
    return withDuplicateDecisions(detectProjectDuplicates(this.listProjects(), this.listComputers()), this.duplicateDecisions);
  }

  ensureComputer(input: Partial<CatalogComputer> & { id: string }): CatalogComputer {
    const id = cleanProjectText(input.id, 120);
    if (!id) throw new ProjectCatalogError(400, tr('Informe o id do computador.'));
    const existing = this.computers.get(id);
    if (existing) return structuredClone(existing);
    if (this.computers.size >= PROJECT_CATALOG_LIMITS.maxComputers) {
      throw new ProjectCatalogError(400, tr('Limite de computadores do catálogo atingido.'));
    }
    const now = this.now();
    const hostname = cleanProjectText(input.hostname, 160) || (id === 'local' ? 'NOTEBOOK' : id);
    const label = cleanProjectText(input.label, 120) || hostname;
    const aliases = dedupeAliases(Array.isArray(input.aliases) ? input.aliases : [], 30);
    const directorId = cleanProjectText(input.directorId, 120);
    const directorName = cleanProjectText(input.directorName, 120);
    const computer: CatalogComputer = {
      id,
      hostname,
      label,
      aliases,
      kind: input.kind === 'local' || id === 'local' ? 'local' : 'worker',
      ...(directorId ? { directorId } : {}),
      ...(directorName ? { directorName } : {}),
      updatedAt: now,
    };
    this.computers.set(id, computer);
    this.persist();
    return structuredClone(computer);
  }

  createProject(raw: ProjectCreateInput): ProjectRecord {
    return this.createProjectRecord(raw, true);
  }

  private createProjectRecord(raw: ProjectCreateInput, persist: boolean): ProjectRecord {
    if (!raw || typeof raw !== 'object') throw new ProjectCatalogError(400, tr('Dados do projeto inválidos.'));
    const input = raw as Partial<ProjectCreateInput>;
    if (this.projects.size >= PROJECT_CATALOG_LIMITS.maxProjects) {
      throw new ProjectCatalogError(400, tr('Limite de projetos do catálogo atingido.'));
    }
    const now = this.now();
    const name = cleanProjectText(input.name, PROJECT_CATALOG_LIMITS.maxNameLength);
    if (!name) throw new ProjectCatalogError(400, tr('Informe o nome do projeto.'));
    if (input.kind !== undefined && !isProjectKind(input.kind)) throw new ProjectCatalogError(400, tr('Tipo de projeto inválido.'));
    const kind = (input.kind ?? 'project') as ProjectRecord['kind'];
    if (input.status !== undefined && !isProjectStatus(input.status)) throw new ProjectCatalogError(400, tr('Estado de projeto inválido.'));
    const status = (input.status ?? 'inactive') as ProjectStatus;
    const statusReason = cleanProjectText(input.statusReason, 400);
    const code = cleanProjectText(input.code, 40);
    if (code) {
      const codeKey = normalizeProjectText(code);
      if ([...this.projects.values()].some((project) => project.code && normalizeProjectText(project.code) === codeKey)) {
        throw new ProjectCatalogError(409, tr('Código de projeto já usado: {0}', [code]));
      }
    }
    const aliases = dedupeAliases(Array.isArray(input.aliases) ? input.aliases : []);
    const tags = dedupeAliases(Array.isArray(input.tags) ? input.tags : [], PROJECT_CATALOG_LIMITS.maxTags);
    const origin = sanitizeOrigin(input.origin ?? { kind: 'manual', at: now }, now);
    const rawLocations = Array.isArray(input.locations) ? input.locations : [];
    if (!rawLocations.length) throw new ProjectCatalogError(400, tr('Informe ao menos um local (computador e caminho) para o projeto.'));
    if (rawLocations.length > PROJECT_CATALOG_LIMITS.maxLocationsPerProject) {
      throw new ProjectCatalogError(400, tr('Limite de locais por projeto atingido.'));
    }
    const projectId = this.nextProjectId();
    const locations: ProjectLocation[] = [];
    const seenKeys = new Set<string>();
    let primaryCount = 0;
    for (const [locationIndex, rawLocation] of (rawLocations as ProjectLocationInput[]).entries()) {
      if (!rawLocation || typeof rawLocation !== 'object') throw new ProjectCatalogError(400, tr('Local de projeto inválido.'));
      const computerId = cleanProjectText(rawLocation.computerId, 120);
      const computer = this.computers.get(computerId);
      if (!computer) throw new ProjectCatalogError(400, tr('Computador não encontrado no catálogo: {0}', [computerId || '(vazio)']));
      const valid = validateProjectPath(rawLocation.path);
      if (!valid.ok) throw new ProjectCatalogError(400, tr('Caminho de projeto inválido ({0}): {1}', [rawLocation.path ?? '', valid.reason]));
      const key = `${computerId}:${valid.key}`;
      if (seenKeys.has(key)) throw new ProjectCatalogError(409, tr('Local repetido no mesmo projeto: {0}', [valid.path]));
      seenKeys.add(key);
      if (rawLocation.parentLocationId && !locations.some((location) => location.id === rawLocation.parentLocationId)) {
        throw new ProjectCatalogError(400, tr('Local-pai não encontrado no mesmo projeto.'));
      }
      let conflict: { project: ProjectRecord; location: ProjectLocation } | undefined;
      for (const project of this.projects.values()) {
        for (const location of project.locations) {
          if (location.computerId === computerId && projectPathKey(location.path) === valid.key) {
            conflict = { project, location };
            break;
          }
        }
        if (conflict) break;
      }
      if (conflict) {
        throw new ProjectCatalogError(409, tr('Local já pertence ao projeto {0} ({1}): {2}', [conflict.project.name, conflict.project.id, valid.path]));
      }
      const roleInput = rawLocation.role;
      if (roleInput !== undefined && !isProjectLocationRole(roleInput)) throw new ProjectCatalogError(400, tr('Papel de local inválido.'));
      const role: ProjectLocationRole = isProjectLocationRole(roleInput) ? roleInput : (locationIndex === 0 ? 'primary' : 'secondary');
      if (role === 'primary') primaryCount += 1;
      const pathAliases = cleanList(rawLocation.pathAliases, PROJECT_CATALOG_LIMITS.maxAliasesPerItem, 2_000)
        .filter((alias) => alias.toLowerCase() !== valid.path.toLowerCase());
      const locationOrigin = sanitizeOrigin(rawLocation.origin ?? origin, origin.at || now);
      const locationNotes = cleanProjectText(rawLocation.notes, PROJECT_CATALOG_LIMITS.maxNotesLength);
      const lastSeenAt = finiteTime(rawLocation.lastSeenAt);
      locations.push({
        id: this.nextLocationId(locations),
        computerId,
        ...(rawLocation.computerName ? { computerName: cleanProjectText(rawLocation.computerName, 160) } : { computerName: computer.hostname }),
        path: valid.path,
        pathAliases,
        role,
        authorized: rawLocation.authorized === true,
        ...(rawLocation.parentLocationId ? { parentLocationId: rawLocation.parentLocationId } : {}),
        origin: locationOrigin,
        ...(lastSeenAt ? { lastSeenAt } : {}),
        createdAt: now,
        updatedAt: now,
        ...(locationNotes ? { notes: locationNotes } : {}),
      });
    }
    if (primaryCount === 0) locations[0].role = 'primary';
    if (primaryCount > 1) throw new ProjectCatalogError(400, tr('O projeto só pode ter um local primário.'));
    const originComputerIdRaw = cleanProjectText(input.originComputerId, 120);
    const originComputerId = originComputerIdRaw || locations[0].computerId;
    if (!this.computers.has(originComputerId)) {
      throw new ProjectCatalogError(400, tr('Computador de origem não encontrado no catálogo: {0}', [originComputerId]));
    }
    const parentRaw = cleanProjectText(input.parentProjectId, 120);
    if (parentRaw && !this.projects.has(parentRaw)) throw new ProjectCatalogError(400, tr('Projeto-pai não encontrado no catálogo: {0}', [parentRaw]));
    const responsibleDirectorId = cleanProjectText(input.responsibleDirectorId, 120) || originComputerId;
    const knowledge = sanitizeKnowledge(input.knowledge);
    const lastSeenAt = finiteTime(input.lastSeenAt);
    const lastSeenSource = isProjectOriginKind(input.lastSeenSource) ? input.lastSeenSource : undefined;
    const notes = cleanProjectText(input.notes, PROJECT_CATALOG_LIMITS.maxNotesLength);
    const project: ProjectRecord = {
      id: projectId,
      name,
      ...(code ? { code } : {}),
      kind,
      aliases,
      status,
      statusChangedAt: now,
      ...(statusReason ? { statusReason } : {}),
      ...(responsibleDirectorId ? { responsibleDirectorId } : {}),
      originComputerId,
      ...(parentRaw ? { parentProjectId: parentRaw } : {}),
      locations,
      ...(knowledge ? { knowledge } : {}),
      tags,
      origin,
      ...(lastSeenAt ? { lastSeenAt } : {}),
      ...(lastSeenSource ? { lastSeenSource } : {}),
      ...(notes ? { notes } : {}),
      createdAt: now,
      updatedAt: now,
    };
    this.projects.set(project.id, project);
    try {
      if (persist) this.persist();
    } catch (error) {
      this.projects.delete(project.id);
      throw error;
    }
    return structuredClone(project);
  }

  private requireActor(raw: unknown): string {
    const actor = cleanProjectText(raw, 120);
    if (!actor) throw new ProjectCatalogError(400, tr('Informe quem está editando ou confirmando (actor).'));
    return actor;
  }

  private mutate<T>(fn: () => T): T {
    const beforeProjects = new Map([...this.projects.entries()].map(([id, project]) => [id, structuredClone(project)]));
    const beforeAudit = structuredClone(this.audit);
    const beforeDecisions = structuredClone(this.duplicateDecisions);
    const beforeUpdatedAt = this.updatedAt;
    try {
      const result = fn();
      this.persist();
      return result;
    } catch (error) {
      this.projects = beforeProjects;
      this.audit = beforeAudit;
      this.duplicateDecisions = beforeDecisions;
      this.updatedAt = beforeUpdatedAt;
      throw error;
    }
  }

  private pushAudit(
    now: number,
    actor: string,
    action: ProjectAuditAction,
    summary: string,
    extra: Partial<Pick<ProjectCatalogAuditEntry, 'projectId' | 'locationId' | 'targetProjectId' | 'groupKey' | 'changes'>> = {},
  ): ProjectCatalogAuditEntry {
    const entry: ProjectCatalogAuditEntry = {
      id: `aud_${this.uuid()}`,
      at: now,
      actor,
      action,
      summary: cleanProjectText(summary, 800) || action,
      ...(extra.projectId ? { projectId: extra.projectId } : {}),
      ...(extra.locationId ? { locationId: extra.locationId } : {}),
      ...(extra.targetProjectId ? { targetProjectId: extra.targetProjectId } : {}),
      ...(extra.groupKey ? { groupKey: extra.groupKey } : {}),
      ...(extra.changes && extra.changes.length ? { changes: extra.changes } : {}),
    };
    this.audit.push(entry);
    if (this.audit.length > MAX_AUDIT) this.audit.splice(0, this.audit.length - MAX_AUDIT);
    return entry;
  }

  private recordDecision(decision: ProjectDuplicateDecision): void {
    this.duplicateDecisions = this.duplicateDecisions.filter((item) => item.groupKey !== decision.groupKey);
    this.duplicateDecisions.push(decision);
    if (this.duplicateDecisions.length > MAX_DUPLICATE_DECISIONS) {
      this.duplicateDecisions.splice(0, this.duplicateDecisions.length - MAX_DUPLICATE_DECISIONS);
    }
  }

  private canActivate(project: ProjectRecord): boolean {
    if (!(typeof project.lastConfirmedAt === 'number' && project.lastConfirmedAt > 0)) return false;
    return project.locations.some((location) => location.authorized === true && typeof location.lastConfirmedAt === 'number' && location.lastConfirmedAt > 0);
  }

  private applyStatus(project: ProjectRecord, status: ProjectStatus, actor: string, reason: string | undefined, now: number, changes: ProjectCatalogAuditChange[]): boolean {
    if (project.mergedIntoId) throw new ProjectCatalogError(409, tr('Projeto unido manualmente não pode mudar de estado.'));
    if (project.status === status) return false;
    if (status === 'active' && !this.canActivate(project)) {
      throw new ProjectCatalogError(409, tr('Para ativar, confirme o projeto e ao menos um local autorizado.'));
    }
    const before = project.status;
    const cleanReason = cleanProjectText(reason, 400) || `Estado alterado para ${status} pelo painel.`;
    project.status = status;
    project.statusChangedAt = now;
    project.statusReason = cleanReason;
    changes.push({ field: 'status', from: before, to: status });
    return true;
  }

  editProject(id: string, patchRaw: unknown, actorRaw: unknown): ProjectRecord {
    const actor = this.requireActor(actorRaw);
    if (!patchRaw || typeof patchRaw !== 'object' || Array.isArray(patchRaw)) throw new ProjectCatalogError(400, tr('Dados de edição inválidos.'));
    const patch = patchRaw as ProjectEditPatch;
    return this.mutate(() => {
      const existing = this.projects.get(id.trim());
      if (!existing) throw new ProjectCatalogError(404, tr('Projeto não encontrado no catálogo.'));
      if (existing.mergedIntoId) throw new ProjectCatalogError(409, tr('Projeto unido manualmente não pode ser editado.'));
      const now = this.now();
      const updated = structuredClone(existing);
      const changes: ProjectCatalogAuditChange[] = [];
      const changedFields: string[] = [];
      if ('name' in patch) {
        const name = cleanProjectText(patch.name, PROJECT_CATALOG_LIMITS.maxNameLength);
        if (!name) throw new ProjectCatalogError(400, tr('Informe o nome do projeto.'));
        if (name !== updated.name) { changes.push({ field: 'name', from: updated.name, to: name }); changedFields.push('nome'); updated.name = name; }
      }
      if ('code' in patch) {
        const code = patch.code === null ? '' : cleanProjectText(patch.code, 40);
        if (code) {
          const codeKey = normalizeProjectText(code);
          for (const other of this.projects.values()) {
            if (other.id !== updated.id && other.code && normalizeProjectText(other.code) === codeKey) {
              throw new ProjectCatalogError(409, tr('Código de projeto já usado: {0}', [code]));
            }
          }
        }
        if ((updated.code ?? '') !== code) { changes.push({ field: 'code', from: updated.code ?? '', to: code }); changedFields.push('código'); if (code) updated.code = code; else delete updated.code; }
      }
      if ('kind' in patch) {
        if (!isProjectKind(patch.kind)) throw new ProjectCatalogError(400, tr('Tipo de projeto inválido.'));
        if (patch.kind !== updated.kind) { changes.push({ field: 'kind', from: updated.kind, to: patch.kind }); changedFields.push('tipo'); updated.kind = patch.kind; }
      }
      if ('aliases' in patch) {
        if (!Array.isArray(patch.aliases)) throw new ProjectCatalogError(400, tr('Aliases inválidos.'));
        const aliases = dedupeAliases(patch.aliases);
        if (JSON.stringify(aliases) !== JSON.stringify(updated.aliases)) {
          changes.push({ field: 'aliases', from: updated.aliases.join(', '), to: aliases.join(', ') });
          changedFields.push('aliases');
          updated.aliases = aliases;
        }
      }
      if ('tags' in patch) {
        if (!Array.isArray(patch.tags)) throw new ProjectCatalogError(400, tr('Tags inválidas.'));
        const tags = dedupeAliases(patch.tags, PROJECT_CATALOG_LIMITS.maxTags);
        if (JSON.stringify(tags) !== JSON.stringify(updated.tags)) {
          changes.push({ field: 'tags', from: updated.tags.join(', '), to: tags.join(', ') });
          changedFields.push('tags');
          updated.tags = tags;
        }
      }
      if ('notes' in patch) {
        const notes = cleanProjectText(patch.notes, PROJECT_CATALOG_LIMITS.maxNotesLength);
        if (notes !== (updated.notes ?? '')) { changes.push({ field: 'notes', from: updated.notes ?? '', to: notes }); changedFields.push('notas'); if (notes) updated.notes = notes; else delete updated.notes; }
      }
      if ('responsibleDirectorId' in patch) {
        const value = patch.responsibleDirectorId === null ? '' : cleanProjectText(patch.responsibleDirectorId, 120);
        if (value !== (updated.responsibleDirectorId ?? '')) { changes.push({ field: 'responsibleDirectorId', from: updated.responsibleDirectorId ?? '', to: value }); changedFields.push('diretor responsável'); if (value) updated.responsibleDirectorId = value; else delete updated.responsibleDirectorId; }
      }
      if ('originComputerId' in patch) {
        const value = cleanProjectText(patch.originComputerId, 120);
        if (!value || !this.computers.has(value)) throw new ProjectCatalogError(400, tr('Computador de origem não encontrado no catálogo: {0}', [value]));
        if (value !== updated.originComputerId) { changes.push({ field: 'originComputerId', from: updated.originComputerId, to: value }); changedFields.push('computador de origem'); updated.originComputerId = value; }
      }
      if ('parentProjectId' in patch) {
        const value = patch.parentProjectId === null ? '' : cleanProjectText(patch.parentProjectId, 120);
        if (value) {
          if (value === updated.id) throw new ProjectCatalogError(400, tr('Um projeto não pode ser pai de si mesmo.'));
          if (!this.projects.has(value)) throw new ProjectCatalogError(400, tr('Projeto-pai não encontrado no catálogo: {0}', [value]));
          let cursor: string | undefined = value;
          const seen = new Set<string>();
          while (cursor && !seen.has(cursor)) {
            if (cursor === updated.id) throw new ProjectCatalogError(400, tr('Hierarquia de projetos criaria um ciclo.'));
            seen.add(cursor);
            cursor = this.projects.get(cursor)?.parentProjectId;
          }
        }
        if (value !== (updated.parentProjectId ?? '')) { changes.push({ field: 'parentProjectId', from: updated.parentProjectId ?? '', to: value }); changedFields.push('projeto-pai'); if (value) updated.parentProjectId = value; else delete updated.parentProjectId; }
      }
      if ('knowledge' in patch) {
        const knowledge = patch.knowledge === null ? undefined : sanitizeKnowledge(patch.knowledge);
        const before = updated.knowledge ? JSON.stringify(updated.knowledge) : '';
        const after = knowledge ? JSON.stringify(knowledge) : '';
        if (before !== after) {
          changes.push({ field: 'knowledge', from: before, to: after });
          changedFields.push('conhecimento');
          if (knowledge) updated.knowledge = knowledge; else delete updated.knowledge;
        }
      }
      let statusChanged = false;
      if ('status' in patch) {
        if (!isProjectStatus(patch.status)) throw new ProjectCatalogError(400, tr('Estado de projeto inválido.'));
        statusChanged = this.applyStatus(updated, patch.status, actor, patch.statusReason, now, changes);
      }
      const metadataChanged = changedFields.length > 0;
      if (!metadataChanged && !statusChanged) return structuredClone(existing);
      updated.updatedAt = now;
      this.projects.set(updated.id, updated);
      if (metadataChanged) {
        this.pushAudit(now, actor, 'edit', `Projeto editado (${changedFields.join(', ')}).`, { projectId: updated.id, changes: changes.filter((change) => change.field !== 'status') });
      }
      if (statusChanged) {
        this.pushAudit(now, actor, 'status', `Estado alterado para ${updated.status}.`, { projectId: updated.id, changes: changes.filter((change) => change.field === 'status') });
      }
      return structuredClone(updated);
    });
  }

  confirmProject(id: string, actorRaw: unknown): ProjectRecord {
    const actor = this.requireActor(actorRaw);
    return this.mutate(() => {
      const project = this.projects.get(id.trim());
      if (!project) throw new ProjectCatalogError(404, tr('Projeto não encontrado no catálogo.'));
      if (project.mergedIntoId) throw new ProjectCatalogError(409, tr('Projeto unido manualmente não pode ser confirmado.'));
      const now = this.now();
      project.lastConfirmedAt = now;
      project.lastConfirmedBy = actor;
      project.updatedAt = now;
      this.pushAudit(now, actor, 'confirm', `Projeto confirmado por ${actor}.`, { projectId: project.id });
      return structuredClone(project);
    });
  }

  setProjectStatus(id: string, statusRaw: unknown, actorRaw: unknown, reasonRaw?: unknown): ProjectRecord {
    const actor = this.requireActor(actorRaw);
    if (!isProjectStatus(statusRaw)) throw new ProjectCatalogError(400, tr('Estado de projeto inválido.'));
    return this.mutate(() => {
      const project = this.projects.get(id.trim());
      if (!project) throw new ProjectCatalogError(404, tr('Projeto não encontrado no catálogo.'));
      const now = this.now();
      const changes: ProjectCatalogAuditChange[] = [];
      const changed = this.applyStatus(project, statusRaw, actor, cleanProjectText(reasonRaw, 400), now, changes);
      if (!changed) return structuredClone(project);
      project.updatedAt = now;
      this.pushAudit(now, actor, 'status', `Estado alterado para ${project.status}.`, { projectId: project.id, changes });
      return structuredClone(project);
    });
  }

  editLocation(projectId: string, locationId: string, patchRaw: unknown, actorRaw: unknown): ProjectRecord {
    const actor = this.requireActor(actorRaw);
    if (!patchRaw || typeof patchRaw !== 'object' || Array.isArray(patchRaw)) throw new ProjectCatalogError(400, tr('Dados de edição do local inválidos.'));
    const patch = patchRaw as ProjectLocationEditPatch;
    if (patch.authorized === true) {
      throw new ProjectCatalogError(400, tr('Use a confirmação explícita do local para autorizar (PATCH authorized:true não substitui a confirmação).'));
    }
    if ('authorized' in patch && typeof patch.authorized !== 'boolean') {
      throw new ProjectCatalogError(400, tr('Autorização do local precisa ser booleana.'));
    }
    return this.mutate(() => {
      const project = this.projects.get(projectId.trim());
      if (!project) throw new ProjectCatalogError(404, tr('Projeto não encontrado no catálogo.'));
      if (project.mergedIntoId) throw new ProjectCatalogError(409, tr('Projeto unido manualmente não pode ter locais editados.'));
      const location = project.locations.find((item) => item.id === locationId.trim());
      if (!location) throw new ProjectCatalogError(404, tr('Local do projeto não encontrado.'));
      const now = this.now();
      const updated = structuredClone(location);
      const changes: ProjectCatalogAuditChange[] = [];
      const changedFields: string[] = [];
      const beforeComputerId = updated.computerId;
      const beforePath = updated.path;
      let targetComputerId = updated.computerId;
      let targetComputerName = updated.computerName;
      let targetPath = updated.path;
      let targetPathAliases = [...updated.pathAliases];

      if ('computerId' in patch) {
        const computerId = cleanProjectText(patch.computerId, 120);
        const computer = this.computers.get(computerId);
        if (!computer) throw new ProjectCatalogError(400, tr('Computador não encontrado no catálogo: {0}', [computerId || '(vazio)']));
        targetComputerId = computer.id;
        targetComputerName = computer.hostname;
      }
      if ('path' in patch) {
        const valid = validateProjectPath(patch.path);
        if (!valid.ok) throw new ProjectCatalogError(400, tr('Caminho de projeto inválido ({0}): {1}', [String(patch.path ?? ''), valid.reason]));
        targetPath = valid.path;
        targetPathAliases = targetPathAliases.filter((alias) => alias.toLowerCase() !== valid.path.toLowerCase());
      }
      if (targetComputerId !== beforeComputerId || targetPath !== beforePath) {
        const targetKey = projectPathKey(targetPath);
        for (const other of project.locations) {
          if (other.id !== updated.id && other.computerId === targetComputerId && projectPathKey(other.path) === targetKey) {
            throw new ProjectCatalogError(409, tr('Local repetido no mesmo projeto: {0}', [targetPath]));
          }
        }
        for (const otherProject of this.projects.values()) {
          if (otherProject.id === project.id) continue;
          for (const otherLocation of otherProject.locations) {
            if (otherLocation.computerId === targetComputerId && projectPathKey(otherLocation.path) === targetKey) {
              throw new ProjectCatalogError(409, tr('Local já pertence ao projeto {0} ({1}): {2}', [otherProject.name, otherProject.id, targetPath]));
            }
          }
        }
      }
      if (targetComputerId !== beforeComputerId) {
        changes.push({ field: 'computerId', from: beforeComputerId, to: targetComputerId });
        changedFields.push('computador');
        updated.computerId = targetComputerId;
        if (targetComputerName) updated.computerName = targetComputerName; else delete updated.computerName;
      }
      if (targetPath !== beforePath) {
        changes.push({ field: 'path', from: beforePath, to: targetPath });
        changedFields.push('caminho');
        updated.path = targetPath;
      }
      updated.pathAliases = targetPathAliases;
      if (targetPath !== beforePath && JSON.stringify(targetPathAliases) !== JSON.stringify(location.pathAliases)) {
        changes.push({ field: 'pathAliases', from: location.pathAliases.join(', '), to: targetPathAliases.join(', ') });
      }
      if ('pathAliases' in patch) {
        if (!Array.isArray(patch.pathAliases)) throw new ProjectCatalogError(400, tr('Aliases de caminho inválidos.'));
        const aliases = cleanList(patch.pathAliases, PROJECT_CATALOG_LIMITS.maxAliasesPerItem, 2_000).filter((alias) => alias.toLowerCase() !== updated.path.toLowerCase());
        if (JSON.stringify(aliases) !== JSON.stringify(updated.pathAliases)) {
          changes.push({ field: 'pathAliases', from: updated.pathAliases.join(', '), to: aliases.join(', ') });
          changedFields.push('aliases de caminho');
          updated.pathAliases = aliases;
        }
      }

      // Qualquer mudança de identidade do local (computador ou caminho canônico) invalida a confirmação/autorização.
      const identityChanged = targetComputerId !== beforeComputerId || targetPath !== beforePath;
      if (identityChanged) {
        const hadAuthorization = updated.authorized;
        const hadConfirmation = typeof updated.lastConfirmedAt === 'number' && updated.lastConfirmedAt > 0;
        const hadConfirmedBy = !!updated.lastConfirmedBy;
        if (hadAuthorization) changes.push({ field: 'authorized', from: 'true', to: 'false' });
        if (hadConfirmation) changes.push({ field: 'lastConfirmedAt', from: String(updated.lastConfirmedAt), to: '' });
        if (hadConfirmedBy) changes.push({ field: 'lastConfirmedBy', from: updated.lastConfirmedBy, to: '' });
        updated.authorized = false;
        delete updated.lastConfirmedAt;
        delete updated.lastConfirmedBy;
        if (hadAuthorization || hadConfirmation || hadConfirmedBy) {
          changedFields.push('autorização/confirmação do local');
        }
      }

      if ('role' in patch) {
        if (!isProjectLocationRole(patch.role)) throw new ProjectCatalogError(400, tr('Papel de local inválido.'));
        if (patch.role !== updated.role) {
          if (patch.role === 'primary') {
            for (const other of project.locations) {
              if (other.id !== updated.id && other.role === 'primary') { other.role = 'secondary'; other.updatedAt = now; }
            }
          } else if (updated.role === 'primary' && !project.locations.some((other) => other.id !== updated.id && other.role === 'primary')) {
            throw new ProjectCatalogError(400, tr('O projeto precisa de um local primário.'));
          }
          changes.push({ field: 'role', from: updated.role, to: patch.role });
          changedFields.push('papel');
          updated.role = patch.role;
        }
      }
      if ('notes' in patch) {
        const notes = cleanProjectText(patch.notes, PROJECT_CATALOG_LIMITS.maxNotesLength);
        if (notes !== (updated.notes ?? '')) { changes.push({ field: 'notes', from: updated.notes ?? '', to: notes }); changedFields.push('notas'); if (notes) updated.notes = notes; else delete updated.notes; }
      }
      if ('authorized' in patch) {
        if (patch.authorized === false && updated.authorized !== false) {
          changes.push({ field: 'authorized', from: 'true', to: 'false' });
          if (typeof updated.lastConfirmedAt === 'number' && updated.lastConfirmedAt > 0) changes.push({ field: 'lastConfirmedAt', from: String(updated.lastConfirmedAt), to: '' });
          if (updated.lastConfirmedBy) changes.push({ field: 'lastConfirmedBy', from: updated.lastConfirmedBy, to: '' });
          changedFields.push('autorização');
          updated.authorized = false;
          delete updated.lastConfirmedAt;
          delete updated.lastConfirmedBy;
        }
      }
      if (!changedFields.length) return structuredClone(project);
      updated.updatedAt = now;
      const index = project.locations.findIndex((item) => item.id === updated.id);
      project.locations[index] = updated;
      project.updatedAt = now;
      this.pushAudit(now, actor, 'location-edit', `Local editado (${changedFields.join(', ')}).`, { projectId: project.id, locationId: updated.id, changes });
      if (project.status === 'active' && !this.canActivate(project)) {
        project.status = 'inactive';
        project.statusChangedAt = now;
        project.statusReason = tr('Projeto desativado automaticamente: perdeu o último local autorizado/confirmado.');
        project.updatedAt = now;
        this.pushAudit(now, actor, 'status', tr('Estado alterado para inactive (perda do último local autorizado/confirmado).'), {
          projectId: project.id,
          changes: [{ field: 'status', from: 'active', to: 'inactive' }],
        });
      }
      return structuredClone(project);
    });
  }

  confirmLocation(projectId: string, locationId: string, actorRaw: unknown): ProjectRecord {
    const actor = this.requireActor(actorRaw);
    return this.mutate(() => {
      const project = this.projects.get(projectId.trim());
      if (!project) throw new ProjectCatalogError(404, tr('Projeto não encontrado no catálogo.'));
      if (project.mergedIntoId) throw new ProjectCatalogError(409, tr('Projeto unido manualmente não pode ter local confirmado.'));
      const location = project.locations.find((item) => item.id === locationId.trim());
      if (!location) throw new ProjectCatalogError(404, tr('Local do projeto não encontrado.'));
      const now = this.now();
      const wasAuthorized = location.authorized;
      location.authorized = true;
      location.lastConfirmedAt = now;
      location.lastConfirmedBy = actor;
      location.updatedAt = now;
      project.updatedAt = now;
      this.pushAudit(now, actor, 'location-confirm', `Local confirmado e autorizado: ${location.path}.`, {
        projectId: project.id,
        locationId: location.id,
        changes: wasAuthorized ? undefined : [{ field: 'authorized', from: 'false', to: 'true' }],
      });
      return structuredClone(project);
    });
  }

  decideDuplicate(input: {
    groupKey?: unknown;
    decision?: unknown;
    actor?: unknown;
    note?: unknown;
    sourceProjectId?: unknown;
    targetProjectId?: unknown;
    confirmMerge?: unknown;
  }): { decision: ProjectDuplicateDecision; project?: ProjectRecord } {
    const actor = this.requireActor(input?.actor);
    const groupKey = cleanProjectText(input?.groupKey, 1_000);
    if (!groupKey) throw new ProjectCatalogError(400, tr('Informe o grupo de duplicidade (groupKey).'));
    if (!isProjectDuplicateDecisionKind(input?.decision)) throw new ProjectCatalogError(400, tr('Decisão de duplicidade inválida (use separate, defer ou merge).'));
    const decisionKind = input.decision;
    const note = cleanProjectText(input?.note, 1_000);
    return this.mutate(() => {
      const groups = detectProjectDuplicates([...this.projects.values()], [...this.computers.values()]);
      const group = groups.find((item) => item.groupKey === groupKey);
      if (!group) throw new ProjectCatalogError(409, tr('Grupo de duplicidade não encontrado ou desatualizado; atualize a revisão.'));
      const now = this.now();
      if (decisionKind === 'merge') {
        if (input.confirmMerge !== true) throw new ProjectCatalogError(400, tr('Confirme explicitamente a união manual de projetos.'));
        if (group.projectIds.length < 2) throw new ProjectCatalogError(400, tr('Este grupo não tem dois projetos distintos para unir.'));
        const sourceId = cleanProjectText(input.sourceProjectId, 120);
        const targetId = cleanProjectText(input.targetProjectId, 120);
        if (!sourceId || !targetId) throw new ProjectCatalogError(400, tr('Informe projeto de origem e destino para a união manual.'));
        if (sourceId === targetId) throw new ProjectCatalogError(400, tr('Projeto de origem e destino precisam ser diferentes.'));
        if (!group.projectIds.includes(sourceId) || !group.projectIds.includes(targetId)) {
          throw new ProjectCatalogError(400, tr('Origem e destino precisam pertencer ao grupo de duplicidade.'));
        }
        const source = this.projects.get(sourceId);
        const target = this.projects.get(targetId);
        if (!source || !target) throw new ProjectCatalogError(404, tr('Projeto do grupo não encontrado no catálogo.'));
        if (source.mergedIntoId || target.mergedIntoId) throw new ProjectCatalogError(409, tr('Projeto do grupo já foi unido manualmente.'));
        if (target.status === 'archived') throw new ProjectCatalogError(409, tr('Não é possível unir em um projeto arquivado.'));
        if (target.locations.length + source.locations.length > PROJECT_CATALOG_LIMITS.maxLocationsPerProject) {
          throw new ProjectCatalogError(400, tr('Limite de locais por projeto atingido.'));
        }
        for (const sourceLocation of source.locations) {
          const key = projectPathKey(sourceLocation.path);
          for (const targetLocation of target.locations) {
            if (targetLocation.computerId === sourceLocation.computerId && projectPathKey(targetLocation.path) === key) {
              throw new ProjectCatalogError(409, tr('Local repetido no mesmo projeto: {0}', [sourceLocation.path]));
            }
          }
          for (const other of this.projects.values()) {
            if (other.id === source.id || other.id === target.id) continue;
            for (const otherLocation of other.locations) {
              if (otherLocation.computerId === sourceLocation.computerId && projectPathKey(otherLocation.path) === key) {
                throw new ProjectCatalogError(409, tr('Local já pertence ao projeto {0} ({1}): {2}', [other.name, other.id, sourceLocation.path]));
              }
            }
          }
        }
        const targetUpdated = structuredClone(target);
        const sourceUpdated = structuredClone(source);
        const movedLocations = sourceUpdated.locations.map((location) => ({ ...structuredClone(location), updatedAt: now }));
        const mergeChanges: ProjectCatalogAuditChange[] = movedLocations.map((location) => ({
          field: `location:${location.id}:project`,
          from: sourceUpdated.id,
          to: targetUpdated.id,
        }));
        const existingTargetIds = new Set(targetUpdated.locations.map((location) => location.id));
        const mergedLocations = [...targetUpdated.locations.map((location) => structuredClone(location)), ...movedLocations];
        // A união mantém exatamente um local primário: preserva o primário do destino (ou o primeiro disponível)
        // e rebaixa os primários trazidos da origem para secundários.
        const primaryId = mergedLocations.find((location) => location.role === 'primary' && existingTargetIds.has(location.id))?.id
          ?? mergedLocations.find((location) => location.role === 'primary')?.id
          ?? mergedLocations[0]?.id;
        for (const location of mergedLocations) {
          if (location.id === primaryId) {
            if (location.role !== 'primary') {
              mergeChanges.push({ field: `location:${location.id}:role`, from: location.role, to: 'primary' });
              location.role = 'primary';
              location.updatedAt = now;
            }
          } else if (location.role === 'primary') {
            mergeChanges.push({ field: `location:${location.id}:role`, from: 'primary', to: 'secondary' });
            location.role = 'secondary';
            location.updatedAt = now;
          }
        }
        if (mergedLocations.filter((location) => location.role === 'primary').length !== 1) {
          throw new ProjectCatalogError(409, tr('A união manual precisa manter exatamente um local primário.'));
        }
        targetUpdated.locations = mergedLocations;
        targetUpdated.aliases = dedupeAliases([...targetUpdated.aliases, sourceUpdated.name, sourceUpdated.code ?? '', ...sourceUpdated.aliases]);
        targetUpdated.tags = dedupeAliases([...targetUpdated.tags, ...sourceUpdated.tags], PROJECT_CATALOG_LIMITS.maxTags);
        if (sourceUpdated.knowledge || targetUpdated.knowledge) {
          targetUpdated.knowledge = {
            aliases: dedupeAliases([...(targetUpdated.knowledge?.aliases ?? []), ...(sourceUpdated.knowledge?.aliases ?? [])]),
            scopeProjectNames: dedupeAliases([...(targetUpdated.knowledge?.scopeProjectNames ?? []), ...(sourceUpdated.knowledge?.scopeProjectNames ?? [])], 20),
            noteFolders: [...new Set([...(targetUpdated.knowledge?.noteFolders ?? []), ...(sourceUpdated.knowledge?.noteFolders ?? [])])].slice(0, 50),
          };
        }
        if (!targetUpdated.notes && sourceUpdated.notes) targetUpdated.notes = sourceUpdated.notes;
        targetUpdated.updatedAt = now;
        sourceUpdated.locations = [];
        sourceUpdated.status = 'archived';
        sourceUpdated.statusChangedAt = now;
        sourceUpdated.statusReason = `Unido manualmente ao projeto ${targetUpdated.name} (${targetUpdated.id}).`;
        sourceUpdated.mergedIntoId = targetUpdated.id;
        sourceUpdated.mergedAt = now;
        sourceUpdated.updatedAt = now;
        this.projects.set(targetUpdated.id, targetUpdated);
        this.projects.set(sourceUpdated.id, sourceUpdated);
        const decision: ProjectDuplicateDecision = {
          id: `dd_${this.uuid()}`,
          groupKey,
          kind: group.kind,
          key: group.key,
          projectIds: [...group.projectIds],
          decision: 'merge',
          decidedBy: actor,
          decidedAt: now,
          ...(note ? { note } : {}),
          sourceProjectId: sourceUpdated.id,
          targetProjectId: targetUpdated.id,
          mergedIntoProjectId: targetUpdated.id,
        };
        this.recordDecision(decision);
        this.pushAudit(now, actor, 'merge', `Projeto ${sourceUpdated.name} unido manualmente a ${targetUpdated.name}; locais e aliases transferidos; apenas um local primário preservado.`, {
          projectId: sourceUpdated.id,
          targetProjectId: targetUpdated.id,
          groupKey,
          changes: mergeChanges,
        });
        this.pushAudit(now, actor, 'duplicate-decision', `Duplicidade "${group.key}": união manual confirmada.`, {
          projectId: targetUpdated.id,
          targetProjectId: sourceUpdated.id,
          groupKey,
        });
        return { decision, project: structuredClone(targetUpdated) };
      }
      const decision: ProjectDuplicateDecision = {
        id: `dd_${this.uuid()}`,
        groupKey,
        kind: group.kind,
        key: group.key,
        projectIds: [...group.projectIds],
        decision: decisionKind,
        decidedBy: actor,
        decidedAt: now,
        ...(note ? { note } : {}),
      };
      this.recordDecision(decision);
      const label = decisionKind === 'separate' ? 'manter separados' : 'adiar revisão';
      this.pushAudit(now, actor, 'duplicate-decision', `Duplicidade "${group.key}": ${label}.`, { groupKey });
      return { decision };
    });
  }

  private nextProjectId(): string {
    for (let attempt = 0; attempt < 5; attempt++) {
      const id = `prj_${this.uuid()}`;
      if (!this.projects.has(id)) return id;
    }
    throw new ProjectCatalogError(500, tr('Não foi possível gerar um ID único para o projeto.'));
  }

  private nextLocationId(existing: readonly ProjectLocation[]): string {
    const used = new Set<string>(existing.map((location) => location.id));
    for (const project of this.projects.values()) for (const location of project.locations) used.add(location.id);
    for (let attempt = 0; attempt < 5; attempt++) {
      const id = `loc_${this.uuid()}`;
      if (used.has(id)) continue;
      // Pode existir no projeto sendo criado: o chamador adiciona depois; o Set local é suficiente aqui.
      if (LOCATION_ID_RE.test(id)) return id;
    }
    throw new ProjectCatalogError(500, tr('Não foi possível gerar um ID único para o local.'));
  }

  private load(): void {
    if (!this.file) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.file, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    const raw = parsed as Record<string, unknown>;
    const now = this.now();
    this.updatedAt = finiteTime(raw.updatedAt, now);
    const computersRaw = Array.isArray(raw.computers) ? raw.computers : [];
    for (const item of computersRaw) {
      const computer = sanitizeComputer(item, now);
      if (!computer || this.computers.has(computer.id)) continue;
      if (this.computers.size >= PROJECT_CATALOG_LIMITS.maxComputers) break;
      this.computers.set(computer.id, computer);
    }
    const projectsRaw = Array.isArray(raw.projects) ? raw.projects : [];
    for (const item of projectsRaw) {
      if (this.projects.size >= PROJECT_CATALOG_LIMITS.maxProjects) break;
      // Projetos podem referenciar pai que aparece depois: primeira passagem aceita sem pai e segunda liga o pai.
      const project = sanitizeProject(item, now, (id) => this.computers.has(id), () => true);
      if (!project || this.projects.has(project.id)) continue;
      const duplicateLocation = project.locations.some((location) => {
        for (const existing of this.projects.values()) {
          for (const loc of existing.locations) {
            if (loc.computerId === location.computerId && projectPathKey(loc.path) === projectPathKey(location.path)) return true;
          }
        }
        return false;
      });
      if (duplicateLocation) continue;
      this.projects.set(project.id, project);
    }
    for (const project of this.projects.values()) {
      if (project.parentProjectId && !this.projects.has(project.parentProjectId)) delete project.parentProjectId;
    }
    const invalidMerged: string[] = [];
    for (const project of this.projects.values()) {
      if (!project.mergedIntoId) continue;
      const target = this.projects.get(project.mergedIntoId);
      if (!target || target.id === project.id || target.mergedIntoId) {
        if (!project.locations.length) invalidMerged.push(project.id);
        else { delete project.mergedIntoId; delete project.mergedAt; }
      }
    }
    for (const id of invalidMerged) this.projects.delete(id);
    const auditRaw = Array.isArray(raw.audit) ? raw.audit : [];
    for (const item of auditRaw) {
      if (this.audit.length >= MAX_AUDIT) break;
      const entry = sanitizeAuditEntry(item, now);
      if (entry) this.audit.push(entry);
    }
    const decisionsRaw = Array.isArray(raw.duplicateDecisions) ? raw.duplicateDecisions : [];
    for (const item of decisionsRaw) {
      if (this.duplicateDecisions.length >= MAX_DUPLICATE_DECISIONS) break;
      const decision = sanitizeDecision(item, now);
      if (!decision) continue;
      this.duplicateDecisions = this.duplicateDecisions.filter((existing) => existing.groupKey !== decision.groupKey);
      this.duplicateDecisions.push(decision);
    }
  }

  private persist(): void {
    this.updatedAt = this.now();
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const temp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temp, `${JSON.stringify(this.exportFile(), null, 2)}\n`, 'utf8');
      renameSync(temp, this.file);
    } catch (error) {
      throw new ProjectCatalogError(500, tr('Não foi possível gravar o catálogo de projetos: {0}', [error instanceof Error ? error.message : String(error)]));
    }
  }
}

// Reexporta constantes úteis para testes/seed sem acoplar ao shared diretamente.
export { PROJECT_CATALOG_FILE_VERSION, PROJECT_CATALOG_LIMITS, PROJECT_KINDS, PROJECT_LOCATION_ROLES, PROJECT_ORIGIN_KINDS, PROJECT_STATUSES };
export type { ProjectCreateInput, ProjectEditPatch, ProjectKnowledgeRef, ProjectLocationEditPatch, ProjectLocationInput };
