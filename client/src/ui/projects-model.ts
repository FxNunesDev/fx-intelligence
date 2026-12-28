// Modelo puro do painel PROJETOS: consulta, formulários, rótulos e decisões humanas.
import type {
  CatalogComputer,
  DuplicateGroupView,
  ProjectAuditAction,
  ProjectCatalogAuditEntry,
  ProjectCatalogView,
  ProjectDuplicateDecisionKind,
  ProjectDuplicateKind,
  ProjectKind,
  ProjectLocationRole,
  ProjectOriginKind,
  ProjectRecord,
  ProjectStatus,
} from '../../../shared/project-catalog';
import { intlLocale, tr } from '../../../shared/i18n';

export const PROJECT_ACTOR_STORAGE_KEY = 'fx:projects:actor:v1';

export interface LinkedAutomation {
  taskId: string;
  taskName?: string;
  computerId?: string;
  computerName?: string;
  projectName?: string;
  matchedBy?: string;
  locationId?: string;
  path?: string;
  authorized?: boolean;
}

export interface ProjectListResponse {
  enabled: boolean;
  version: number;
  total: number;
  counts: { active: number; inactive: number; archived: number; unconfirmed: number };
  duplicates?: number;
  limit: number;
  offset: number;
  sort: string;
  projects: ProjectCatalogView[];
}

export interface ProjectDetailResponse {
  enabled: boolean;
  version: number;
  project: ProjectCatalogView;
  computers: CatalogComputer[];
  linkedAutomations: LinkedAutomation[];
  duplicates?: DuplicateGroupView[];
  audit?: ProjectCatalogAuditEntry[];
}

export interface ProjectDuplicatesResponse {
  enabled: boolean;
  duplicates: DuplicateGroupView[];
}

export interface ProjectComputersResponse {
  enabled: boolean;
  computers: CatalogComputer[];
}

export interface ProjectQueryState {
  q: string;
  status: string;
  kind: string;
  computer: string;
  director: string;
  hasAutomation: boolean;
  hasKnowledge: boolean;
  unconfirmed: boolean;
  authorized: boolean;
  sort: 'name' | 'updated' | 'confirmed' | 'lastSeen';
  limit: number;
  offset: number;
}

export const DEFAULT_PROJECT_QUERY: ProjectQueryState = {
  q: '',
  status: '',
  kind: '',
  computer: '',
  director: '',
  hasAutomation: false,
  hasKnowledge: false,
  unconfirmed: false,
  authorized: false,
  sort: 'name',
  limit: 200,
  offset: 0,
};

export function buildCatalogQueryUrl(state: ProjectQueryState): string {
  const params = new URLSearchParams();
  const q = state.q.trim();
  if (q) params.set('q', q);
  if (state.status) params.set('status', state.status);
  if (state.kind) params.set('kind', state.kind);
  if (state.computer.trim()) params.set('computer', state.computer.trim());
  if (state.director.trim()) params.set('director', state.director.trim());
  if (state.hasAutomation) params.set('hasAutomation', '1');
  if (state.hasKnowledge) params.set('hasKnowledge', '1');
  if (state.unconfirmed) params.set('unconfirmed', '1');
  if (state.authorized) params.set('authorized', '1');
  params.set('sort', state.sort);
  params.set('limit', String(Math.max(1, Math.min(200, Math.trunc(state.limit) || 200))));
  params.set('offset', String(Math.max(0, Math.trunc(state.offset) || 0)));
  return `/api/project-catalog?${params.toString()}`;
}

export function parseAliasList(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of String(text ?? '').split(/[,\n;]+/)) {
    const value = part.replace(/\s+/g, ' ').trim();
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= 50) break;
  }
  return out;
}

export function parseLineList(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of String(text ?? '').split(/\r?\n/)) {
    const value = part.trim();
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= 50) break;
  }
  return out;
}

export function cleanActor(value: string | undefined): string {
  return String(value ?? '').trim().slice(0, 120);
}

export function assertActor(value: string | undefined): string {
  const actor = cleanActor(value);
  if (!actor) throw new Error(tr('Informe o operador (quem está editando/confirmando).'));
  return actor;
}

export interface ProjectEditForm {
  name: string;
  code: string;
  kind: ProjectKind;
  aliases: string;
  tags: string;
  notes: string;
  responsibleDirectorId: string;
  originComputerId: string;
  parentProjectId: string;
}

export function projectEditForm(project: ProjectRecord): ProjectEditForm {
  return {
    name: project.name,
    code: project.code ?? '',
    kind: project.kind,
    aliases: project.aliases.join('\n'),
    tags: project.tags.join(', '),
    notes: project.notes ?? '',
    responsibleDirectorId: project.responsibleDirectorId ?? '',
    originComputerId: project.originComputerId,
    parentProjectId: project.parentProjectId ?? '',
  };
}

export function buildProjectEditPayload(form: ProjectEditForm, actorInput: string | undefined): Record<string, unknown> {
  const actor = assertActor(actorInput);
  const name = form.name.trim();
  if (!name) throw new Error(tr('Informe o nome do projeto.'));
  return {
    actor,
    name,
    code: form.code.trim() || null,
    kind: form.kind,
    aliases: parseAliasList(form.aliases),
    tags: parseAliasList(form.tags),
    notes: form.notes.trim(),
    responsibleDirectorId: form.responsibleDirectorId.trim() || null,
    originComputerId: form.originComputerId.trim(),
    parentProjectId: form.parentProjectId.trim() || null,
  };
}

export interface LocationEditForm {
  computerId: string;
  path: string;
  pathAliases: string;
  role: ProjectLocationRole;
  notes: string;
}

export function locationEditForm(location: { computerId: string; path: string; pathAliases: string[]; role: ProjectLocationRole; notes?: string }): LocationEditForm {
  return {
    computerId: location.computerId,
    path: location.path,
    pathAliases: location.pathAliases.join('\n'),
    role: location.role,
    notes: location.notes ?? '',
  };
}

export function buildLocationEditPayload(form: LocationEditForm, actorInput: string | undefined): Record<string, unknown> {
  const actor = assertActor(actorInput);
  const computerId = form.computerId.trim();
  if (!computerId) throw new Error(tr('Informe o computador do local.'));
  const path = form.path.trim();
  if (!path) throw new Error(tr('Informe o caminho do local.'));
  return {
    actor,
    computerId,
    path,
    pathAliases: parseLineList(form.pathAliases),
    role: form.role,
    notes: form.notes.trim(),
  };
}

export interface DuplicateDecisionOptions {
  note?: string;
  sourceProjectId?: string;
  targetProjectId?: string;
  confirmMerge?: boolean;
}

export function buildDecisionPayload(
  groupKey: string,
  decision: ProjectDuplicateDecisionKind,
  actorInput: string | undefined,
  options: DuplicateDecisionOptions = {},
): Record<string, unknown> {
  const actor = assertActor(actorInput);
  if (!groupKey.trim()) throw new Error(tr('Grupo de duplicidade inválido.'));
  const payload: Record<string, unknown> = {
    actor,
    groupKey,
    decision,
    ...(options.note?.trim() ? { note: options.note.trim() } : {}),
  };
  if (decision === 'merge') {
    if (!options.sourceProjectId || !options.targetProjectId) throw new Error(tr('Selecione projeto de origem e destino.'));
    if (options.sourceProjectId === options.targetProjectId) throw new Error(tr('Origem e destino precisam ser diferentes.'));
    if (options.confirmMerge !== true) throw new Error(tr('Confirme explicitamente a união manual.'));
    payload.sourceProjectId = options.sourceProjectId;
    payload.targetProjectId = options.targetProjectId;
    payload.confirmMerge = true;
  }
  return payload;
}

export function statusLabel(status: ProjectStatus): string {
  switch (status) {
    case 'active': return tr('Ativo');
    case 'inactive': return tr('Inativo');
    case 'archived': return tr('Arquivado');
  }
}

export function kindLabel(kind: ProjectKind): string {
  switch (kind) {
    case 'workspace': return tr('Workspace');
    case 'tooling': return tr('Ferramenta');
    case 'archived-copy': return tr('Cópia antiga');
    default: return tr('Projeto');
  }
}

export function originLabel(kind: ProjectOriginKind): string {
  switch (kind) {
    case 'seed': return tr('Seed curada');
    case 'manual': return tr('Manual');
    case 'delegation': return tr('Delegação');
    case 'worker-task': return tr('Tarefa de Worker');
    case 'automation': return tr('Automação');
    case 'room': return tr('Sala do escritório');
    case 'project-doc': return tr('Documentação do projeto');
    case 'memory': return tr('Memória');
    case 'obsidian': return tr('Obsidian');
    case 'knowledge-scope': return tr('Escopo de conhecimento');
  }
}

export function duplicateKindLabel(kind: ProjectDuplicateKind): string {
  switch (kind) {
    case 'alias-collision': return tr('Nome/alias compartilhado');
    case 'same-leaf-different-projects': return tr('Mesma pasta-folha');
    case 'same-path-different-computers': return tr('Mesmo caminho em PCs diferentes');
    case 'multi-location-pending': return tr('Vários locais pendentes');
  }
}

export function decisionLabel(decision: ProjectDuplicateDecisionKind): string {
  switch (decision) {
    case 'separate': return tr('Manter separados');
    case 'defer': return tr('Adiar revisão');
    case 'merge': return tr('União manual');
  }
}

export function auditActionLabel(action: ProjectAuditAction): string {
  switch (action) {
    case 'create': return tr('Criação');
    case 'split': return tr('Separação de local');
    case 'edit': return tr('Edição');
    case 'confirm': return tr('Confirmação');
    case 'status': return tr('Estado');
    case 'location-edit': return tr('Edição de local');
    case 'location-confirm': return tr('Confirmação de local');
    case 'duplicate-decision': return tr('Decisão de duplicidade');
    case 'merge': return tr('União manual');
  }
}

export function actorLabel(actor: string | undefined): string {
  return actor?.trim() || tr('Não registrado');
}

export function formatDateTime(ms: number | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '—';
  try {
    return new Date(ms).toLocaleString(intlLocale(), { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
  } catch {
    return new Date(ms).toISOString().replace('T', ' ').slice(0, 16);
  }
}

export function canActivateProject(project: Pick<ProjectRecord, 'lastConfirmedAt' | 'locations' | 'mergedIntoId'>): boolean {
  if (project.mergedIntoId) return false;
  if (!(typeof project.lastConfirmedAt === 'number' && project.lastConfirmedAt > 0)) return false;
  return project.locations.some((location) => location.authorized === true && typeof location.lastConfirmedAt === 'number' && location.lastConfirmedAt > 0);
}

export function locationSummary(project: Pick<ProjectRecord, 'locations'>): string {
  const total = project.locations.length;
  const authorized = project.locations.filter((location) => location.authorized).length;
  const confirmed = project.locations.filter((location) => typeof location.lastConfirmedAt === 'number' && location.lastConfirmedAt > 0).length;
  return tr('{0} local(is) · {1} autorizado(s) · {2} confirmado(s)', [total, authorized, confirmed]);
}

export function duplicatePendingCount(groups: readonly DuplicateGroupView[]): number {
  return groups.filter((group) => !group.decision || group.decision.decision === 'defer').length;
}

export function projectIndicators(counts: ProjectListResponse['counts'], groups: readonly DuplicateGroupView[]): Array<{ key: string; label: string; value: number }> {
  return [
    { key: 'active', label: tr('Ativos'), value: counts.active },
    { key: 'inactive', label: tr('Inativos'), value: counts.inactive },
    { key: 'archived', label: tr('Arquivados'), value: counts.archived },
    { key: 'unconfirmed', label: tr('Não confirmados'), value: counts.unconfirmed },
    { key: 'duplicates', label: tr('Duplicidades em aberto'), value: duplicatePendingCount(groups) },
  ];
}

export function directorDisplay(id: string | undefined, computers: readonly CatalogComputer[]): string {
  if (!id) return '—';
  const computer = computers.find((item) => item.directorId === id || item.id === id);
  if (computer?.directorName) return `${computer.directorName}${computer.label ? ` · ${computer.label}` : ''}`;
  return id;
}

export function computerLabel(computerId: string | undefined, computers: readonly CatalogComputer[]): string {
  if (!computerId) return '—';
  const computer = computers.find((item) => item.id === computerId);
  if (!computer) return computerId;
  return `${computer.label}${computer.hostname && computer.hostname !== computer.label ? ` (${computer.hostname})` : ''}`;
}
