// Cadastro Central de Projetos: contratos, normalização de caminhos,
// busca/filtros e resolução com ambiguidade explícita. Funções puras, sem I/O e sem dependências externas.
// O ID do projeto é opaco e estável (`prj_<uuid>`); caminho nunca é identidade global.
import type { AutomationTask } from './automations';

export const PROJECT_CATALOG_FILE_VERSION = 1;

export const PROJECT_CATALOG_LIMITS = {
  maxComputers: 60,
  maxProjects: 500,
  maxLocationsPerProject: 20,
  maxAliasesPerItem: 50,
  maxTags: 20,
  maxPathLength: 2_000,
  maxNameLength: 200,
  maxNotesLength: 2_000,
  maxQueryLength: 200,
  maxLimit: 200,
} as const;

export const PROJECT_STATUSES = ['active', 'inactive', 'archived'] as const;
export type ProjectStatus = typeof PROJECT_STATUSES[number];

export const PROJECT_KINDS = ['project', 'workspace', 'tooling', 'archived-copy'] as const;
export type ProjectKind = typeof PROJECT_KINDS[number];

export const PROJECT_ORIGIN_KINDS = [
  'manual', 'seed', 'delegation', 'worker-task', 'automation',
  'room', 'project-doc', 'memory', 'obsidian', 'knowledge-scope',
] as const;
export type ProjectOriginKind = typeof PROJECT_ORIGIN_KINDS[number];

export const PROJECT_LOCATION_ROLES = ['primary', 'secondary', 'deploy', 'reference'] as const;
export type ProjectLocationRole = typeof PROJECT_LOCATION_ROLES[number];

export const PROJECT_CATALOG_SORTS = ['name', 'updated', 'confirmed', 'lastSeen'] as const;
export type ProjectCatalogSort = typeof PROJECT_CATALOG_SORTS[number];

export const PROJECT_DUPLICATE_KINDS = [
  'alias-collision', 'same-leaf-different-projects', 'same-path-different-computers', 'multi-location-pending',
] as const;
export type ProjectDuplicateKind = typeof PROJECT_DUPLICATE_KINDS[number];

export const PROJECT_DUPLICATE_DECISIONS = ['separate', 'defer', 'merge'] as const;
export type ProjectDuplicateDecisionKind = typeof PROJECT_DUPLICATE_DECISIONS[number];

export const PROJECT_AUDIT_ACTIONS = [
  'create', 'split', 'edit', 'confirm', 'status', 'location-edit', 'location-confirm', 'duplicate-decision', 'merge',
] as const;
export type ProjectAuditAction = typeof PROJECT_AUDIT_ACTIONS[number];

export interface ProjectSourceRef {
  kind: ProjectOriginKind;
  at: number;
  detail?: string;
}

export interface CatalogComputer {
  /** Identidade estável: 'local' no Notebook ou UUID do FX Worker. */
  id: string;
  hostname: string;
  /** Rótulo curto usado na interface (NOTEBOOK, SRV, PC-REMOTO, PC ESCRITORIO). */
  label: string;
  aliases: string[];
  kind: 'local' | 'worker';
  directorId?: string;
  directorName?: string;
  updatedAt: number;
}

export interface ProjectLocation {
  /** ID opaco e imutável do local (loc_<uuid>). */
  id: string;
  /** FK de CatalogComputer.id. */
  computerId: string;
  computerName?: string;
  /** Caminho absoluto canônico (exibição). Nunca raiz de disco, UNC ou com '..'. */
  path: string;
  /** Formas históricas/alternativas do caminho (ex.: unidade R:, caminho legado). */
  pathAliases: string[];
  role: ProjectLocationRole;
  /** Só true após confirmação humana explícita; imports/seed nascem false. */
  authorized: boolean;
  parentLocationId?: string;
  origin: ProjectSourceRef;
  lastSeenAt?: number;
  lastConfirmedAt?: number;
  lastConfirmedBy?: string;
  createdAt: number;
  updatedAt: number;
  notes?: string;
}

export interface ProjectKnowledgeRef {
  /** Nomes aceitos pelos escopos do KnowledgeStore (ex.: APP_MONITOR, APP Monitor). */
  aliases: string[];
  scopeProjectNames: string[];
  /** Pastas relativas de notas no cofre (apenas referência de navegação; não autoriza leitura). */
  noteFolders: string[];
}

export interface ProjectRecord {
  /** ID estável prj_<uuid>; nunca derivado de nome/caminho e nunca reutilizado. */
  id: string;
  name: string;
  code?: string;
  kind: ProjectKind;
  aliases: string[];
  status: ProjectStatus;
  statusChangedAt: number;
  statusReason?: string;
  /** DirectorRecord.id (id = pc no DirectorStore); default = diretor do computador de origem. */
  responsibleDirectorId?: string;
  originComputerId: string;
  parentProjectId?: string;
  locations: ProjectLocation[];
  knowledge?: ProjectKnowledgeRef;
  tags: string[];
  origin: ProjectSourceRef;
  /** Ausente = nunca confirmado por humano; lastSeenAt não implica confirmação. */
  lastConfirmedAt?: number;
  lastConfirmedBy?: string;
  lastSeenAt?: number;
  lastSeenSource?: ProjectOriginKind;
  notes?: string;
  /** Preenchido somente quando o projeto foi arquivado por união manual explícita em outro projeto. */
  mergedIntoId?: string;
  mergedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectCatalogAuditChange {
  field: string;
  from?: string;
  to?: string;
}

export interface ProjectCatalogAuditEntry {
  id: string;
  at: number;
  actor: string;
  action: ProjectAuditAction;
  projectId?: string;
  locationId?: string;
  targetProjectId?: string;
  groupKey?: string;
  summary: string;
  changes?: ProjectCatalogAuditChange[];
}

export interface ProjectDuplicateEntry {
  projectId: string;
  projectName: string;
  status: ProjectStatus;
  computerId?: string;
  computerLabel?: string;
  path?: string;
  locationId?: string;
}

export interface ProjectDuplicateGroup {
  /** Chave estável do grupo para registrar a decisão humana (inclui projetos). */
  groupKey: string;
  kind: ProjectDuplicateKind;
  /** Texto exibido (alias, nome-folha, caminho ou nome do projeto). */
  key: string;
  message: string;
  entries: ProjectDuplicateEntry[];
  projectIds: string[];
}

export interface ProjectDuplicateDecision {
  id: string;
  groupKey: string;
  kind: ProjectDuplicateKind;
  key: string;
  projectIds: string[];
  decision: ProjectDuplicateDecisionKind;
  decidedBy: string;
  decidedAt: number;
  note?: string;
  sourceProjectId?: string;
  targetProjectId?: string;
  mergedIntoProjectId?: string;
}

export interface DuplicateGroupView extends ProjectDuplicateGroup {
  decision?: ProjectDuplicateDecision;
}

export interface ProjectCatalogFile {
  version: typeof PROJECT_CATALOG_FILE_VERSION;
  updatedAt: number;
  computers: CatalogComputer[];
  projects: ProjectRecord[];
  /** Trilha de auditoria humana (quem fez o quê e quando); nunca contém segredos. */
  audit?: ProjectCatalogAuditEntry[];
  /** Última decisão humana por grupo de duplicidade (histórico completo fica em audit). */
  duplicateDecisions?: ProjectDuplicateDecision[];
}

export interface ProjectLocationInput {
  computerId: string;
  computerName?: string;
  path: string;
  pathAliases?: string[];
  role?: ProjectLocationRole;
  authorized?: boolean;
  parentLocationId?: string;
  origin?: ProjectSourceRef;
  lastSeenAt?: number;
  notes?: string;
}

export interface ProjectCreateInput {
  name: string;
  code?: string;
  kind?: ProjectKind;
  aliases?: string[];
  status?: ProjectStatus;
  statusReason?: string;
  responsibleDirectorId?: string;
  originComputerId?: string;
  parentProjectId?: string;
  locations: ProjectLocationInput[];
  knowledge?: Partial<ProjectKnowledgeRef>;
  tags?: string[];
  origin?: ProjectSourceRef;
  lastSeenAt?: number;
  lastSeenSource?: ProjectOriginKind;
  notes?: string;
}

/** Campos editáveis pelo painel/API (estado tem endpoint próprio, mas PATCH também aceita). */
export interface ProjectEditPatch {
  name?: string;
  code?: string | null;
  kind?: ProjectKind;
  aliases?: string[];
  tags?: string[];
  notes?: string;
  responsibleDirectorId?: string | null;
  originComputerId?: string;
  parentProjectId?: string | null;
  knowledge?: Partial<ProjectKnowledgeRef> | null;
  status?: ProjectStatus;
  statusReason?: string;
}

export interface ProjectLocationEditPatch {
  computerId?: string;
  path?: string;
  pathAliases?: string[];
  role?: ProjectLocationRole;
  notes?: string;
  /** PATCH só pode revogar (`false`); autorizar exige o endpoint de confirmação explícita do local. */
  authorized?: boolean;
}

export interface ProjectCatalogView extends ProjectRecord {
  unconfirmed: boolean;
  hasKnowledge: boolean;
  automationCount: number;
  automationLinked: boolean;
  computerLabels: string[];
}

export interface ProjectCatalogCounts {
  active: number;
  inactive: number;
  archived: number;
  unconfirmed: number;
}

export interface ProjectCatalogFilter {
  query?: string;
  status?: ProjectStatus;
  computer?: string;
  director?: string;
  source?: ProjectOriginKind;
  tag?: string;
  kind?: ProjectKind;
  hasKnowledge?: boolean;
  hasAutomation?: boolean;
  unconfirmed?: boolean;
  authorized?: boolean;
}

export interface ProjectCatalogQuery extends ProjectCatalogFilter {
  sort?: ProjectCatalogSort;
  limit?: number;
  offset?: number;
}

export interface ProjectResolveInput {
  computerId?: string;
  computerName?: string;
  pc?: string;
  path?: string;
  projectName?: string;
  allowNameFallback?: boolean;
}

export interface ProjectResolveCandidate {
  projectId: string;
  projectName: string;
  locationId?: string;
  computerId?: string;
  path?: string;
  matchedBy?: 'path' | 'path-alias' | 'unique-path' | 'name-alias';
}

export type ProjectResolveResult =
  | {
      status: 'resolved';
      projectId: string;
      projectName: string;
      locationId?: string;
      computerId?: string;
      path?: string;
      matchedBy: 'path' | 'path-alias' | 'unique-path' | 'name-alias';
      confidence: 'exact' | 'alias';
      authorized: boolean;
    }
  | { status: 'ambiguous'; reason: 'computer-ambiguous' | 'path-ambiguous' | 'name-ambiguous'; candidates: ProjectResolveCandidate[] }
  | { status: 'not_found'; reason: 'computer-not-found' | 'path-not-found' | 'name-not-found' | 'project-not-found'; candidates?: ProjectResolveCandidate[] }
  | { status: 'invalid'; reason: ProjectPathReason };

export interface CatalogAutomationTask {
  id?: string;
  computerId: string;
  computerName?: string;
  taskName?: string;
  projectName?: string;
  workingDirectory?: string;
  scriptPath?: string;
  executable?: string;
}

export type AutomationProjectLink =
  | {
      status: 'resolved';
      projectId: string;
      projectName: string;
      locationId?: string;
      computerId: string;
      path?: string;
      matchedBy: 'path' | 'name-alias';
      authorized: boolean;
    }
  | { status: 'ambiguous'; reason: 'path-ambiguous' | 'name-ambiguous'; candidates: ProjectResolveCandidate[] }
  | { status: 'unassigned'; reason: 'no-path' | 'no-match' | 'invalid-path' | 'computer-not-found' };

// ---------------------------------------------------------------- normalização de texto e aliases

/** Texto comparável: sem acento, minúsculo, separadores viram espaço simples. */
export function normalizeProjectText(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function cleanProjectText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

export function cleanProjectAlias(value: unknown): string {
  return cleanProjectText(value, PROJECT_CATALOG_LIMITS.maxNameLength);
}

/** Remove duplicatas por texto normalizado, preservando a primeira grafia. */
export function dedupeAliases(values: readonly unknown[], max: number = PROJECT_CATALOG_LIMITS.maxAliasesPerItem): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const alias = cleanProjectAlias(value);
    const key = normalizeProjectText(alias);
    if (!alias || !key || seen.has(key)) continue;
    seen.add(key);
    out.push(alias);
    if (out.length >= max) break;
  }
  return out;
}

export function isProjectStatus(value: unknown): value is ProjectStatus {
  return typeof value === 'string' && (PROJECT_STATUSES as readonly string[]).includes(value);
}
export function isProjectKind(value: unknown): value is ProjectKind {
  return typeof value === 'string' && (PROJECT_KINDS as readonly string[]).includes(value);
}
export function isProjectOriginKind(value: unknown): value is ProjectOriginKind {
  return typeof value === 'string' && (PROJECT_ORIGIN_KINDS as readonly string[]).includes(value);
}
export function isProjectLocationRole(value: unknown): value is ProjectLocationRole {
  return typeof value === 'string' && (PROJECT_LOCATION_ROLES as readonly string[]).includes(value);
}
export function isProjectCatalogSort(value: unknown): value is ProjectCatalogSort {
  return typeof value === 'string' && (PROJECT_CATALOG_SORTS as readonly string[]).includes(value);
}
export function isProjectDuplicateKind(value: unknown): value is ProjectDuplicateKind {
  return typeof value === 'string' && (PROJECT_DUPLICATE_KINDS as readonly string[]).includes(value);
}
export function isProjectDuplicateDecisionKind(value: unknown): value is ProjectDuplicateDecisionKind {
  return typeof value === 'string' && (PROJECT_DUPLICATE_DECISIONS as readonly string[]).includes(value);
}
export function isProjectAuditAction(value: unknown): value is ProjectAuditAction {
  return typeof value === 'string' && (PROJECT_AUDIT_ACTIONS as readonly string[]).includes(value);
}

// ---------------------------------------------------------------- caminho canônico

export type ProjectPathReason =
  | 'empty'
  | 'too_long'
  | 'nul_or_control'
  | 'unc'
  | 'relative'
  | 'parent_traversal'
  | 'root_path'
  | 'invalid_characters';

export type ProjectPathValidation =
  | { ok: true; path: string; key: string }
  | { ok: false; reason: ProjectPathReason };

/**
 * Valida e canonicaliza um caminho absoluto de projeto:
 * - Windows: `C:\...` com unidade maiúscula e barras `\`;
 * - POSIX: `/...` com barras `/`;
 * - rejeita vazio, NUL/controle, UNC, relativo, `..`, raiz de disco/`/` e caracteres inválidos do Windows.
 * Não resolve symlinks/junctions, unidades `R:` nem `..` (não adivinha o sistema de arquivos).
 */
export function validateProjectPath(raw: unknown): ProjectPathValidation {
  if (typeof raw !== 'string') return { ok: false, reason: 'empty' };
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: 'empty' };
  if (trimmed.length > PROJECT_CATALOG_LIMITS.maxPathLength) return { ok: false, reason: 'too_long' };
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return { ok: false, reason: 'nul_or_control' };
  const slashed = trimmed.replace(/\\/g, '/');
  if (slashed.startsWith('//')) return { ok: false, reason: 'unc' };
  const windows = /^[A-Za-z]:\//.test(slashed);
  const posix = slashed.startsWith('/') && !windows;
  if (!windows && !posix) return { ok: false, reason: 'relative' };
  const drive = windows ? slashed.slice(0, 1).toUpperCase() : '';
  const rest = windows ? slashed.slice(2) : slashed.slice(1);
  const parts: string[] = [];
  for (const segment of rest.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') return { ok: false, reason: 'parent_traversal' };
    if (windows && /[<>:"|?*]/.test(segment)) return { ok: false, reason: 'invalid_characters' };
    parts.push(segment);
  }
  if (!parts.length) return { ok: false, reason: 'root_path' };
  if (windows) {
    const path = `${drive}:\\${parts.join('\\')}`;
    return { ok: true, path, key: path.replace(/\\/g, '/').toLowerCase() };
  }
  const path = `/${parts.join('/')}`;
  return { ok: true, path, key: path.toLowerCase() };
}

/** Chave comparável de um caminho (barras `/`, sem barra final, minúscula). Não valida. */
export function projectPathKey(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/\/+$/g, '')
    .toLowerCase();
}

/** `child` está dentro de `parent` (ou é igual), comparando chaves canônicas. */
export function pathKeyWithin(childKey: string, parentKey: string): boolean {
  if (!childKey || !parentKey) return false;
  return childKey === parentKey || childKey.startsWith(`${parentKey}/`);
}

export function projectLeafName(path: string): string {
  const clean = String(path ?? '').trim().replace(/[\\/]+$/, '');
  if (/^[A-Za-z]:$/.test(clean)) return `Raiz ${clean}\\`;
  return clean.split(/[\\/]/).filter(Boolean).at(-1) ?? clean;
}

// ---------------------------------------------------------------- computadores e visão de projeto

export function findMatchingComputers(computers: readonly CatalogComputer[], ref: string | undefined): CatalogComputer[] {
  const value = String(ref ?? '').trim();
  if (!value) return [];
  const lower = value.toLowerCase();
  const key = normalizeProjectText(value);
  const out = new Map<string, CatalogComputer>();
  for (const computer of computers) {
    if (computer.id.toLowerCase() === lower) return [computer];
    const candidates = [computer.id, computer.hostname, computer.label, ...computer.aliases, computer.directorId ?? '', computer.directorName ?? ''];
    if (candidates.some((item) => item && (item.toLowerCase() === lower || normalizeProjectText(item) === key))) out.set(computer.id, computer);
  }
  return [...out.values()];
}

export function projectUnconfirmed(project: Pick<ProjectRecord, 'lastConfirmedAt'>): boolean {
  return !(typeof project.lastConfirmedAt === 'number' && project.lastConfirmedAt > 0);
}

export function projectHasKnowledge(project: Pick<ProjectRecord, 'knowledge'>): boolean {
  const knowledge = project.knowledge;
  return !!knowledge && (knowledge.aliases.length > 0 || knowledge.scopeProjectNames.length > 0 || knowledge.noteFolders.length > 0);
}

function automationCountFor(counts: ReadonlyMap<string, number> | Record<string, number>, projectId: string): number {
  const maybeMap = counts as ReadonlyMap<string, number>;
  if (typeof maybeMap.get === 'function') return maybeMap.get(projectId) ?? 0;
  return ((counts as Record<string, number>)[projectId]) ?? 0;
}

export function projectView(
  project: ProjectRecord,
  computers: readonly CatalogComputer[],
  automationCounts: ReadonlyMap<string, number> | Record<string, number> = new Map(),
): ProjectCatalogView {
  const count = automationCountFor(automationCounts, project.id);
  const labels: string[] = [];
  for (const location of project.locations) {
    const computer = computers.find((item) => item.id === location.computerId);
    const label = computer ? `${computer.label}${computer.hostname && computer.hostname !== computer.label ? ` (${computer.hostname})` : ''}` : (location.computerName || location.computerId);
    if (!labels.includes(label)) labels.push(label);
  }
  return {
    ...project,
    unconfirmed: projectUnconfirmed(project),
    hasKnowledge: projectHasKnowledge(project),
    automationCount: count,
    automationLinked: count > 0,
    computerLabels: labels,
  };
}

// ---------------------------------------------------------------- busca e filtros

function projectHaystack(project: ProjectRecord, computers: readonly CatalogComputer[]): string {
  const parts: string[] = [
    project.id, project.name, project.code ?? '', project.kind, project.status, project.notes ?? '',
    project.statusReason ?? '', project.responsibleDirectorId ?? '', project.originComputerId,
    project.parentProjectId ?? '', project.origin.kind, project.origin.detail ?? '',
    ...project.aliases, ...project.tags,
  ];
  for (const location of project.locations) {
    parts.push(location.id, location.computerId, location.computerName ?? '', location.path, ...location.pathAliases, location.notes ?? '');
    const computer = computers.find((item) => item.id === location.computerId);
    if (computer) parts.push(computer.hostname, computer.label, ...computer.aliases, computer.directorId ?? '', computer.directorName ?? '');
  }
  if (project.knowledge) {
    parts.push(...project.knowledge.aliases, ...project.knowledge.scopeProjectNames, ...project.knowledge.noteFolders);
  }
  for (const computer of computers) {
    if (computer.id === project.originComputerId) parts.push(computer.hostname, computer.label, ...computer.aliases, computer.directorName ?? '');
  }
  return normalizeProjectText(parts.join(' '));
}

function computerFilterIds(computers: readonly CatalogComputer[], value: string): Set<string> {
  const matches = findMatchingComputers(computers, value);
  return new Set(matches.map((item) => item.id));
}

function projectOnComputer(project: ProjectRecord, computerIds: ReadonlySet<string>, rawValue: string): boolean {
  if (computerIds.size) {
    if (computerIds.has(project.originComputerId)) return true;
    return project.locations.some((location) => computerIds.has(location.computerId));
  }
  const lower = rawValue.trim().toLowerCase();
  return project.originComputerId.toLowerCase() === lower || project.locations.some((location) =>
    location.computerId.toLowerCase() === lower || (location.computerName ?? '').toLowerCase() === lower);
}

export function projectMatchesFilters(
  project: ProjectRecord,
  computers: readonly CatalogComputer[],
  filters: ProjectCatalogFilter,
  automationCounts: ReadonlyMap<string, number> | Record<string, number> = new Map(),
): boolean {
  if (filters.status && project.status !== filters.status) return false;
  if (filters.kind && project.kind !== filters.kind) return false;
  if (filters.source && project.origin.kind !== filters.source) return false;
  if (filters.tag) {
    const tagKey = normalizeProjectText(filters.tag);
    if (tagKey && !project.tags.some((tag) => normalizeProjectText(tag) === tagKey)) return false;
  }
  if (filters.hasKnowledge !== undefined && projectHasKnowledge(project) !== filters.hasKnowledge) return false;
  if (filters.hasAutomation !== undefined) {
    const count = automationCountFor(automationCounts, project.id);
    if ((count > 0) !== filters.hasAutomation) return false;
  }
  if (filters.unconfirmed !== undefined && projectUnconfirmed(project) !== filters.unconfirmed) return false;
  if (filters.authorized !== undefined) {
    const anyAuthorized = project.locations.some((location) => location.authorized);
    if (filters.authorized !== anyAuthorized) return false;
  }
  if (filters.computer) {
    const value = filters.computer.trim();
    if (!value) {
      // vazio = sem filtro
    } else if (!projectOnComputer(project, computerFilterIds(computers, value), value)) {
      return false;
    }
  }
  if (filters.director) {
    const key = normalizeProjectText(filters.director);
    const directIds = new Set<string>();
    if (project.responsibleDirectorId && normalizeProjectText(project.responsibleDirectorId) === key) return true;
    for (const location of project.locations) {
      const computer = computers.find((item) => item.id === location.computerId);
      if (computer?.directorId && (computer.directorId === filters.director || normalizeProjectText(computer.directorId) === key)) directIds.add(computer.id);
      if (computer?.directorName && normalizeProjectText(computer.directorName) === key) directIds.add(computer.id);
    }
    const origin = computers.find((item) => item.id === project.originComputerId);
    if (origin?.directorId && (origin.directorId === filters.director || normalizeProjectText(origin.directorId) === key)) directIds.add(origin.id);
    if (origin?.directorName && normalizeProjectText(origin.directorName) === key) directIds.add(origin.id);
    if (directIds.size && !projectOnComputer(project, directIds, filters.director)) return false;
    if (!directIds.size) return false;
  }
  if (filters.query) {
    const terms = normalizeProjectText(filters.query).split(/\s+/).filter(Boolean);
    if (terms.length) {
      const hay = projectHaystack(project, computers);
      if (!terms.every((term) => hay.includes(term))) return false;
    }
  }
  return true;
}

export function sortProjectViews(list: readonly ProjectCatalogView[], sort: ProjectCatalogSort = 'name'): ProjectCatalogView[] {
  const byName = (a: ProjectCatalogView, b: ProjectCatalogView) => a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id);
  return [...list].sort((a, b) => {
    if (sort === 'updated') return (b.updatedAt - a.updatedAt) || byName(a, b);
    if (sort === 'confirmed') return (b.lastConfirmedAt ?? 0) - (a.lastConfirmedAt ?? 0) || byName(a, b);
    if (sort === 'lastSeen') return (b.lastSeenAt ?? 0) - (a.lastSeenAt ?? 0) || byName(a, b);
    return byName(a, b);
  });
}

export function catalogCounts(projects: readonly ProjectRecord[]): ProjectCatalogCounts {
  const counts: ProjectCatalogCounts = { active: 0, inactive: 0, archived: 0, unconfirmed: 0 };
  for (const project of projects) {
    counts[project.status] += 1;
    if (projectUnconfirmed(project)) counts.unconfirmed += 1;
  }
  return counts;
}

// ---------------------------------------------------------------- resolução de projetos e automações

function resolveComputerScope(
  catalog: Pick<ProjectCatalogFile, 'computers'>,
  input: Pick<ProjectResolveInput, 'computerId' | 'computerName' | 'pc'>,
): { status: 'none' } | { status: 'ok'; computer: CatalogComputer } | { status: 'ambiguous'; candidates: CatalogComputer[] } | { status: 'not_found' } {
  const ref = input.computerId?.trim() || input.pc?.trim() || input.computerName?.trim();
  if (!ref) return { status: 'none' };
  const matches = findMatchingComputers(catalog.computers, ref);
  if (!matches.length) return { status: 'not_found' };
  if (matches.length > 1) return { status: 'ambiguous', candidates: matches };
  return { status: 'ok', computer: matches[0] };
}

function candidateOf(project: ProjectRecord, location?: ProjectLocation, matchedBy?: ProjectResolveCandidate['matchedBy']): ProjectResolveCandidate {
  return {
    projectId: project.id,
    projectName: project.name,
    ...(location ? { locationId: location.id, computerId: location.computerId, path: location.path } : {}),
    ...(matchedBy ? { matchedBy } : {}),
  };
}

function pickLocation(project: ProjectRecord, computerId?: string): ProjectLocation | undefined {
  const locations = computerId ? project.locations.filter((location) => location.computerId === computerId) : project.locations;
  return locations.find((location) => location.role === 'primary') ?? locations[0];
}

function resolveByName(
  catalog: Pick<ProjectCatalogFile, 'computers' | 'projects'>,
  projectName: string,
  computerId?: string,
): ProjectResolveResult {
  const key = normalizeProjectText(projectName);
  if (!key) return { status: 'not_found', reason: 'name-not-found' };
  const matches = catalog.projects.filter((project) => {
    if (computerId) {
      const onPc = project.originComputerId === computerId || project.locations.some((location) => location.computerId === computerId);
      if (!onPc) return false;
    }
    return normalizeProjectText(project.name) === key
      || project.aliases.some((alias) => normalizeProjectText(alias) === key)
      || project.code !== undefined && normalizeProjectText(project.code) === key;
  });
  if (!matches.length) return { status: 'not_found', reason: 'name-not-found' };
  if (matches.length > 1) {
    return {
      status: 'ambiguous',
      reason: 'name-ambiguous',
      candidates: matches.map((project) => candidateOf(project, pickLocation(project, computerId), 'name-alias')),
    };
  }
  const project = matches[0];
  const location = pickLocation(project, computerId);
  return {
    status: 'resolved',
    projectId: project.id,
    projectName: project.name,
    ...(location ? { locationId: location.id, computerId: location.computerId, path: location.path } : {}),
    matchedBy: 'name-alias',
    confidence: 'alias',
    authorized: location?.authorized === true,
  };
}

/**
 * Resolve uma referência de projeto (pc + caminho ou nome) com ambiguidade explícita:
 * - caminho tem prioridade; compara caminho canônico e pathAliases;
 * - sem computador, o mesmo caminho em PCs diferentes é ambiguidade;
 * - projectName só resolve quando não há caminho (ou allowNameFallback) e o nome for único.
 */
export function resolveProjectRef(
  catalog: Pick<ProjectCatalogFile, 'computers' | 'projects'>,
  input: ProjectResolveInput,
): ProjectResolveResult {
  const scope = resolveComputerScope(catalog, input);
  if (scope.status === 'ambiguous') {
    return {
      status: 'ambiguous',
      reason: 'computer-ambiguous',
      candidates: scope.candidates.map((computer) => ({ projectId: '', projectName: computer.label, computerId: computer.id })),
    };
  }
  if (scope.status === 'not_found') return { status: 'not_found', reason: 'computer-not-found' };
  const computerId = scope.status === 'ok' ? scope.computer.id : undefined;
  const rawPath = input.path?.trim();
  if (rawPath) {
    const valid = validateProjectPath(rawPath);
    if (!valid.ok) return { status: 'invalid', reason: valid.reason };
    type Match = { project: ProjectRecord; location: ProjectLocation; matchedBy: 'path' | 'path-alias' };
    const matches: Match[] = [];
    for (const project of catalog.projects) {
      for (const location of project.locations) {
        if (computerId && location.computerId !== computerId) continue;
        const locKey = projectPathKey(location.path);
        if (locKey === valid.key) {
          matches.push({ project, location, matchedBy: 'path' });
        } else if (location.pathAliases.some((alias) => projectPathKey(alias) === valid.key)) {
          matches.push({ project, location, matchedBy: 'path-alias' });
        }
      }
    }
    if (matches.length) {
      const projectIds = new Set(matches.map((match) => match.project.id));
      if (projectIds.size > 1) {
        return {
          status: 'ambiguous',
          reason: 'path-ambiguous',
          candidates: matches.map((match) => candidateOf(match.project, match.location, match.matchedBy)),
        };
      }
      const exact = matches.find((match) => match.matchedBy === 'path') ?? matches[0];
      const chosen = exact.project.locations.find((location) => location.id === exact.location.id) ?? exact.location;
      return {
        status: 'resolved',
        projectId: exact.project.id,
        projectName: exact.project.name,
        locationId: chosen.id,
        computerId: chosen.computerId,
        path: chosen.path,
        matchedBy: computerId ? exact.matchedBy : 'unique-path',
        confidence: exact.matchedBy === 'path' ? 'exact' : 'alias',
        authorized: chosen.authorized === true,
      };
    }
    if (input.allowNameFallback && input.projectName?.trim()) {
      return resolveByName(catalog, input.projectName, computerId);
    }
    return { status: 'not_found', reason: 'path-not-found' };
  }
  if (input.projectName?.trim()) {
    return resolveByName(catalog, input.projectName, computerId);
  }
  return { status: 'not_found', reason: 'project-not-found' };
}

/**
 * Liga uma tarefa de automação a um projeto pelo computador correto e pelo caminho autorizado mais
 * específico (prefixo mais longo). Sem caminho compatível, só aceita projectName único no mesmo PC;
 * qualquer ambiguidade fica explícita e não escolhe nada.
 */
export function resolveAutomationProject(
  catalog: Pick<ProjectCatalogFile, 'computers' | 'projects'>,
  task: CatalogAutomationTask,
): AutomationProjectLink {
  const scope = resolveComputerScope(catalog, { computerId: task.computerId });
  if (scope.status === 'not_found') return { status: 'unassigned', reason: 'computer-not-found' };
  if (scope.status === 'ambiguous') {
    return {
      status: 'ambiguous',
      reason: 'path-ambiguous',
      candidates: scope.candidates.map((computer) => ({ projectId: '', projectName: computer.label, computerId: computer.id })),
    };
  }
  const computerId = scope.status === 'ok' ? scope.computer.id : task.computerId.trim();
  if (!computerId) return { status: 'unassigned', reason: 'no-match' };
  const rawCandidates = [task.workingDirectory, task.scriptPath, task.executable].filter((value): value is string => typeof value === 'string' && !!value.trim());
  if (!rawCandidates.length) {
    if (task.projectName?.trim()) {
      const byName = resolveByName(catalog, task.projectName, computerId);
      if (byName.status === 'resolved') {
        return {
          status: 'resolved',
          projectId: byName.projectId,
          projectName: byName.projectName,
          ...(byName.locationId ? { locationId: byName.locationId } : {}),
          computerId,
          ...(byName.path ? { path: byName.path } : {}),
          matchedBy: 'name-alias',
          authorized: byName.authorized,
        };
      }
      if (byName.status === 'ambiguous') return { status: 'ambiguous', reason: 'name-ambiguous', candidates: byName.candidates };
    }
    return { status: 'unassigned', reason: 'no-path' };
  }
  let invalid = 0;
  type Match = { project: ProjectRecord; location: ProjectLocation; depth: number };
  const matches: Match[] = [];
  for (const raw of rawCandidates) {
    const valid = validateProjectPath(raw);
    if (!valid.ok) { invalid += 1; continue; }
    for (const project of catalog.projects) {
      for (const location of project.locations) {
        if (location.computerId !== computerId) continue;
        const locKey = projectPathKey(location.path);
        if (pathKeyWithin(valid.key, locKey)) matches.push({ project, location, depth: locKey.length });
      }
    }
  }
  if (matches.length) {
    const maxDepth = Math.max(...matches.map((match) => match.depth));
    const best = matches.filter((match) => match.depth === maxDepth);
    const projectIds = new Set(best.map((match) => match.project.id));
    if (projectIds.size > 1) {
      return {
        status: 'ambiguous',
        reason: 'path-ambiguous',
        candidates: best.map((match) => candidateOf(match.project, match.location, 'path')),
      };
    }
    const chosen = best[0];
    return {
      status: 'resolved',
      projectId: chosen.project.id,
      projectName: chosen.project.name,
      locationId: chosen.location.id,
      computerId,
      path: chosen.location.path,
      matchedBy: 'path',
      authorized: chosen.location.authorized === true,
    };
  }
  if (task.projectName?.trim()) {
    const byName = resolveByName(catalog, task.projectName, computerId);
    if (byName.status === 'resolved') {
      return {
        status: 'resolved',
        projectId: byName.projectId,
        projectName: byName.projectName,
        ...(byName.locationId ? { locationId: byName.locationId } : {}),
        computerId,
        ...(byName.path ? { path: byName.path } : {}),
        matchedBy: 'name-alias',
        authorized: byName.authorized,
      };
    }
    if (byName.status === 'ambiguous') return { status: 'ambiguous', reason: 'name-ambiguous', candidates: byName.candidates };
  }
  return { status: 'unassigned', reason: invalid === rawCandidates.length ? 'invalid-path' : 'no-match' };
}

/** Ligação em lote de tarefas de automação, para resumos/filtros (nunca modifica as tarefas). */
export function linkAutomationTasks(
  catalog: Pick<ProjectCatalogFile, 'computers' | 'projects'>,
  tasks: readonly CatalogAutomationTask[],
): { links: Map<string, AutomationProjectLink>; counts: Map<string, number> } {
  const links = new Map<string, AutomationProjectLink>();
  const counts = new Map<string, number>();
  tasks.forEach((task, index) => {
    const key = task.id || `${task.computerId}:${task.taskName ?? task.projectName ?? index}`;
    const link = resolveAutomationProject(catalog, task);
    links.set(key, link);
    if (link.status === 'resolved') counts.set(link.projectId, (counts.get(link.projectId) ?? 0) + 1);
  });
  return { links, counts };
}

/** Compatibilidade futura: aceita AutomationTask do store sem copiar nem alterar os dados. */
export type CatalogAutomationInput = Pick<AutomationTask, 'id' | 'computerId' | 'computerName' | 'taskName' | 'projectName' | 'workingDirectory' | 'scriptPath' | 'executable'>;

// ---------------------------------------------------------------- duplicidades (revisão humana)

function computerLabelOf(computers: readonly CatalogComputer[], computerId: string | undefined): string | undefined {
  if (!computerId) return undefined;
  const found = computers.find((item) => item.id === computerId);
  return found ? `${found.label}${found.hostname && found.hostname !== found.label ? ` (${found.hostname})` : ''}` : computerId;
}

function duplicateEntryOf(
  project: ProjectRecord,
  computers: readonly CatalogComputer[],
  location?: ProjectLocation,
): ProjectDuplicateEntry {
  return {
    projectId: project.id,
    projectName: project.name,
    status: project.status,
    ...(location ? { locationId: location.id, computerId: location.computerId, path: location.path } : {}),
    ...(location?.computerId ? { computerLabel: computerLabelOf(computers, location.computerId) } : {}),
  };
}

/**
 * Detecta grupos de duplicidade/candidatos para revisão humana **sem unir nada**.
 * Ignora arquivados e projetos já unidos manualmente; a decisão humana fica em `duplicateDecisions`.
 */
export function detectProjectDuplicates(
  projects: readonly ProjectRecord[],
  computers: readonly CatalogComputer[] = [],
): ProjectDuplicateGroup[] {
  const visible = projects.filter((project) => project.status !== 'archived' && !project.mergedIntoId);
  const groups: ProjectDuplicateGroup[] = [];

  // 1) Aliases/nomes compartilhados entre projetos diferentes.
  const aliasBuckets = new Map<string, { display: string; projects: Map<string, ProjectRecord> }>();
  for (const project of visible) {
    const values = [project.name, ...project.aliases];
    for (const value of values) {
      const key = normalizeProjectText(value);
      if (!key) continue;
      const bucket = aliasBuckets.get(key) ?? { display: value, projects: new Map<string, ProjectRecord>() };
      if (!bucket.projects.has(project.id)) bucket.projects.set(project.id, project);
      aliasBuckets.set(key, bucket);
    }
  }
  const aliasSets = new Set<string>();
  for (const [aliasKey, bucket] of aliasBuckets) {
    if (bucket.projects.size < 2) continue;
    const list = [...bucket.projects.values()].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR') || a.id.localeCompare(b.id));
    const ids = list.map((project) => project.id).sort();
    aliasSets.add(ids.join(','));
    groups.push({
      groupKey: `alias-collision|${aliasKey}|${ids.join(',')}`,
      kind: 'alias-collision',
      key: bucket.display,
      message: `Nome/alias "${bucket.display}" aparece em ${list.length} projetos diferentes; não unir automaticamente.`,
      entries: list.map((project) => duplicateEntryOf(project, computers, pickLocation(project))),
      projectIds: ids,
    });
  }

  // 2) Mesma pasta-folha em projetos diferentes (ignora quando já é a mesma colisão de alias).
  const leafBuckets = new Map<string, { display: string; projects: Map<string, { project: ProjectRecord; location: ProjectLocation }> }>();
  for (const project of visible) {
    for (const location of project.locations) {
      const leaf = projectLeafName(location.path);
      const leafKey = normalizeProjectText(leaf);
      if (!leafKey) continue;
      const bucket = leafBuckets.get(leafKey) ?? { display: leaf, projects: new Map() };
      if (!bucket.projects.has(project.id)) bucket.projects.set(project.id, { project, location });
      leafBuckets.set(leafKey, bucket);
    }
  }
  for (const [leafKey, bucket] of leafBuckets) {
    if (bucket.projects.size < 2) continue;
    const ids = [...bucket.projects.keys()].sort();
    if (aliasSets.has(ids.join(','))) continue;
    const entries = [...bucket.projects.values()]
      .sort((a, b) => a.project.name.localeCompare(b.project.name, 'pt-BR') || a.project.id.localeCompare(b.project.id))
      .map(({ project, location }) => duplicateEntryOf(project, computers, location));
    groups.push({
      groupKey: `same-leaf-different-projects|${leafKey}|${ids.join(',')}`,
      kind: 'same-leaf-different-projects',
      key: bucket.display,
      message: `Pasta-folha "${bucket.display}" aparece em ${ids.length} projetos diferentes; confirmar identidade.`,
      entries,
      projectIds: ids,
    });
  }

  // 3) Mesmo caminho em computadores diferentes.
  const pathBuckets = new Map<string, { display: string; entries: Array<{ project: ProjectRecord; location: ProjectLocation }> }>();
  for (const project of visible) {
    for (const location of project.locations) {
      const pathKey = projectPathKey(location.path);
      if (!pathKey) continue;
      const bucket = pathBuckets.get(pathKey) ?? { display: location.path, entries: [] };
      bucket.entries.push({ project, location });
      pathBuckets.set(pathKey, bucket);
    }
  }
  for (const [pathKey, bucket] of pathBuckets) {
    const computerIds = new Set(bucket.entries.map((item) => item.location.computerId));
    if (computerIds.size < 2) continue;
    const projectIds = [...new Set(bucket.entries.map((item) => item.project.id))].sort();
    if (projectIds.length < 2) continue;
    groups.push({
      groupKey: `same-path-different-computers|${pathKey}|${projectIds.join(',')}|${[...computerIds].sort().join(',')}`,
      kind: 'same-path-different-computers',
      key: bucket.display,
      message: `Mesmo caminho aparece em computadores diferentes (${[...computerIds].sort().join(', ')}); revisar antes de qualquer vínculo.`,
      entries: bucket.entries.map(({ project, location }) => duplicateEntryOf(project, computers, location)),
      projectIds,
    });
  }

  // 4) Projetos com mais de um local proposto (confirmação de locais individualmente).
  for (const project of visible) {
    if (project.locations.length < 2) continue;
    groups.push({
      groupKey: `multi-location-pending|${project.id}`,
      kind: 'multi-location-pending',
      key: project.name,
      message: `Projeto "${project.name}" tem ${project.locations.length} locais propostos; confirmar individualmente ou decidir se são o mesmo projeto lógico.`,
      entries: project.locations.map((location) => duplicateEntryOf(project, computers, location)),
      projectIds: [project.id],
    });
  }

  return groups.sort((a, b) => a.kind.localeCompare(b.kind) || a.key.localeCompare(b.key, 'pt-BR') || a.groupKey.localeCompare(b.groupKey));
}

/** Junta a última decisão humana de cada grupo aos grupos atuais. */
export function withDuplicateDecisions(
  groups: readonly ProjectDuplicateGroup[],
  decisions: readonly ProjectDuplicateDecision[],
): DuplicateGroupView[] {
  const latest = new Map<string, ProjectDuplicateDecision>();
  for (const decision of decisions) {
    const current = latest.get(decision.groupKey);
    if (!current || decision.decidedAt >= current.decidedAt) latest.set(decision.groupKey, decision);
  }
  return groups.map((group) => {
    const decision = latest.get(group.groupKey);
    return { ...group, ...(decision ? { decision } : {}) };
  });
}
