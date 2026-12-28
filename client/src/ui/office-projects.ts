// Modelo do painel Escritório por PC: projetos abertos pelo usuário, agentes recentes e busca de projetos.
// Funções puras (sem DOM) e o armazenamento no navegador. A ideia é que o projeto só saia da lateral quando o
// usuário fechar; agente ocioso/sessão encerrada continua no cache local até ser arquivado.
import type { Provider } from '../../../shared/types';
import { normalizeSearch } from './format';

export const OPEN_PROJECTS_KEY = 'fx:office:open-projects:v1';
export const KNOWN_AGENTS_KEY = 'fx:office:known-agents:v1';
export const COLLAPSED_PROJECTS_KEY = 'fx:office:collapsed-projects:v1';

/** Limites de segurança do armazenamento local (não são regras de negócio). */
export const MAX_OPEN_PROJECTS = 80;
export const MAX_KNOWN_AGENTS = 600;
export const MAX_AGENTS_PER_PROJECT = 40;

export type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export interface OfficeProject {
  /** 'local' para o NOTEBOOK; id do FX Worker nos PCs remotos. */
  pc: string;
  /** Caminho completo do projeto (a chave estável). */
  path: string;
  name: string;
  openedAt: number;
}

export interface KnownAgent {
  /** AgentInfo.id local ou WorkerTask.id remoto. */
  id: string;
  pc: string;
  project: string;
  name: string;
  provider: Provider;
  lastSeen: number;
  title?: string;
  sessionId?: string;
  taskId?: string;
  /** Último estado conhecido (AgentStatus local ou estado da tarefa do Worker). */
  status?: string;
  /** Custo acumulado/estimado da sessão, quando o agente informa. */
  costUSD?: number;
}

export interface SeedCandidate {
  pc: string;
  path: string;
  name: string;
  lastAt: number;
  /** Tem agente trabalhando/esperando agora. */
  active?: boolean;
}

export interface ProjectCandidate {
  pc: string;
  path: string;
  name: string;
  lastAt: number;
  activeCount?: number;
  sessions?: number;
  source?: 'aberto' | 'sessão' | 'worker' | 'pasta';
}

export function cleanPath(path: string): string {
  return path.trim().replace(/[\\/]+$/, '');
}

export function cleanPc(pc: string | undefined): string {
  return pc && pc.trim() ? pc.trim() : 'local';
}

/** Chave estável de um projeto dentro de um PC (Windows e Linux não diferenciam por caixa aqui). */
export function projectKey(pc: string, path: string): string {
  return `${cleanPc(pc)}:${cleanPath(path).toLocaleLowerCase('pt-BR')}`;
}

export function projectFolderName(path: string): string {
  const clean = cleanPath(path);
  // Raiz de disco ("C:\\") não é um projeto chamado "C:".
  if (/^[A-Za-z]:$/.test(clean)) return `Raiz ${clean}\\`;
  return clean.split(/[\\/]/).filter(Boolean).at(-1) || clean || '/';
}

function isDriveRootPath(path: string): boolean {
  return /^[A-Za-z]:[\\/]*$/.test(path.trim());
}

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const time = (value: unknown, fallback = 0): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

function sanitizeProject(raw: unknown): OfficeProject | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const pc = text(value.pc, 120);
  const path = cleanPath(text(value.path, 3_000));
  if (!pc || !path) return undefined;
  const rawName = text(value.name, 80);
  const name = rawName && !(isDriveRootPath(path) && /^[A-Za-z]:$/.test(rawName)) ? rawName : projectFolderName(path);
  return { pc, path, name, openedAt: time(value.openedAt, Date.now()) };
}

/** Projetos abertos salvos, sem duplicatas e da abertura mais antiga para a mais recente. */
export function parseOpenProjects(raw: unknown): OfficeProject[] {
  const list = Array.isArray(raw) ? raw : [];
  const byKey = new Map<string, OfficeProject>();
  for (const item of list) {
    const project = sanitizeProject(item);
    if (!project) continue;
    const existing = byKey.get(projectKey(project.pc, project.path));
    if (!existing || project.openedAt < existing.openedAt) byKey.set(projectKey(project.pc, project.path), project);
  }
  return [...byKey.values()].sort((a, b) => a.openedAt - b.openedAt).slice(-MAX_OPEN_PROJECTS);
}

function readJson(storage: StorageLike | null | undefined, key: string): unknown {
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(key);
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export function loadOpenProjects(storage: StorageLike | null | undefined): OfficeProject[] {
  return parseOpenProjects(readJson(storage, OPEN_PROJECTS_KEY));
}

/** Já houve uma primeira carga? Sem isso o painel semeia os últimos projetos usados uma única vez. */
export function openProjectsInitialized(storage: StorageLike | null | undefined): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(OPEN_PROJECTS_KEY) !== null;
  } catch {
    return false;
  }
}

export function saveOpenProjects(storage: StorageLike | null | undefined, list: readonly OfficeProject[]): void {
  if (!storage) return;
  try {
    storage.setItem(OPEN_PROJECTS_KEY, JSON.stringify(parseOpenProjects(list)));
  } catch {
    // Sem armazenamento (modo privado): os projetos valem só até recarregar.
  }
}

/** Abre o projeto no fim da lista (o mais recente fica por último, como uma pilha de janelas). */
export function addOpenProject(list: readonly OfficeProject[], project: Omit<OfficeProject, 'openedAt'> & { openedAt?: number }): OfficeProject[] {
  const path = cleanPath(project.path);
  const pc = cleanPc(project.pc);
  if (!path) return parseOpenProjects(list);
  const key = projectKey(pc, path);
  const rest = parseOpenProjects(list).filter((item) => projectKey(item.pc, item.path) !== key);
  rest.push({ pc, path, name: project.name.trim() || projectFolderName(path), openedAt: project.openedAt ?? Date.now() });
  return rest.slice(-MAX_OPEN_PROJECTS);
}

export function removeOpenProject(list: readonly OfficeProject[], pc: string, path: string): OfficeProject[] {
  const key = projectKey(pc, path);
  return parseOpenProjects(list).filter((item) => projectKey(item.pc, item.path) !== key);
}

export function isProjectOpen(list: readonly OfficeProject[], pc: string, path: string): boolean {
  const key = projectKey(pc, path);
  return list.some((item) => projectKey(item.pc, item.path) === key);
}

/** Primeira carga: mantém os últimos projetos usados (com atividade primeiro), alguns por PC. */
export function seedOpenProjects(candidates: readonly SeedCandidate[], perPc = 4, now = Date.now()): OfficeProject[] {
  const byPc = new Map<string, SeedCandidate[]>();
  for (const candidate of candidates) {
    const path = cleanPath(candidate.path);
    if (!path) continue;
    const pc = cleanPc(candidate.pc);
    const list = byPc.get(pc) ?? [];
    list.push({ ...candidate, pc, path, name: candidate.name.trim() || projectFolderName(path) });
    byPc.set(pc, list);
  }
  const out: OfficeProject[] = [];
  for (const [pc, list] of byPc) {
    const unique = new Map<string, SeedCandidate>();
    for (const candidate of list) {
      const key = projectKey(pc, candidate.path);
      const current = unique.get(key);
      if (!current || candidate.lastAt > current.lastAt) unique.set(key, candidate);
    }
    const chosen = [...unique.values()]
      .sort((a, b) => Number(!!b.active) - Number(!!a.active) || b.lastAt - a.lastAt)
      .slice(0, Math.max(0, perPc));
    // Ordem de abertura = da atividade mais antiga para a mais recente.
    chosen.sort((a, b) => a.lastAt - b.lastAt);
    chosen.forEach((candidate, index) => out.push({
      pc,
      path: candidate.path,
      name: candidate.name,
      openedAt: now + index,
    }));
  }
  return out.slice(-MAX_OPEN_PROJECTS);
}

// ---------------------------------------------------------------- agentes recentes

function sanitizeAgent(raw: unknown): KnownAgent | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const id = text(value.id, 300);
  const pc = text(value.pc, 120);
  const project = cleanPath(text(value.project, 3_000));
  const name = text(value.name, 80);
  if (!id || !pc || !project || !name) return undefined;
  const provider: Provider = value.provider === 'codex' || value.provider === 'opencode' || value.provider === 'external' ? value.provider : 'claude';
  const status = text(value.status, 40);
  const cost = typeof value.costUSD === 'number' && Number.isFinite(value.costUSD) && value.costUSD >= 0 ? value.costUSD : undefined;
  return {
    id,
    pc,
    project,
    name,
    provider,
    lastSeen: time(value.lastSeen),
    ...(value.title ? { title: text(value.title, 300) } : {}),
    ...(value.sessionId ? { sessionId: text(value.sessionId, 300) } : {}),
    ...(value.taskId ? { taskId: text(value.taskId, 300) } : {}),
    ...(status ? { status } : {}),
    ...(cost !== undefined ? { costUSD: cost } : {}),
  };
}

export function parseKnownAgents(raw: unknown): KnownAgent[] {
  const list = Array.isArray(raw) ? raw : [];
  const byKey = new Map<string, KnownAgent>();
  for (const item of list) {
    const agent = sanitizeAgent(item);
    if (!agent) continue;
    const key = `${projectKey(agent.pc, agent.project)}|${agent.id}`;
    const current = byKey.get(key);
    if (!current || agent.lastSeen >= current.lastSeen) byKey.set(key, agent);
  }
  return [...byKey.values()].sort((a, b) => b.lastSeen - a.lastSeen);
}

export function loadKnownAgents(storage: StorageLike | null | undefined): KnownAgent[] {
  return parseKnownAgents(readJson(storage, KNOWN_AGENTS_KEY));
}

export function saveKnownAgents(storage: StorageLike | null | undefined, list: readonly KnownAgent[]): void {
  if (!storage) return;
  try {
    storage.setItem(KNOWN_AGENTS_KEY, JSON.stringify(parseKnownAgents(list).slice(0, MAX_KNOWN_AGENTS)));
  } catch {
    // Sem armazenamento: o cache vale só até recarregar.
  }
}

export type KnownAgentInput = Omit<KnownAgent, 'lastSeen'> & { lastSeen?: number };

/**
 * Junta o que está vivo agora ao cache. O último estado conhecido vence apenas se for mais recente; o custo é
 * preservado quando a nova leitura não traz um valor. Corte final: mais recentes primeiro e no máximo 40 por projeto.
 */
export function rememberAgents(current: readonly KnownAgent[], inputs: readonly KnownAgentInput[], now = Date.now()): KnownAgent[] {
  const byKey = new Map<string, KnownAgent>();
  for (const item of parseKnownAgents(current)) byKey.set(`${projectKey(item.pc, item.project)}|${item.id}`, item);
  for (const input of inputs) {
    const agent = sanitizeAgent({ ...input, lastSeen: input.lastSeen ?? now });
    if (!agent) continue;
    const key = `${projectKey(agent.pc, agent.project)}|${agent.id}`;
    const currentAgent = byKey.get(key);
    if (!currentAgent || agent.lastSeen >= currentAgent.lastSeen) {
      byKey.set(key, {
        ...currentAgent,
        ...agent,
        costUSD: agent.costUSD ?? currentAgent?.costUSD,
      });
    }
  }
  const sorted = [...byKey.values()].sort((a, b) => b.lastSeen - a.lastSeen);
  const perProject = new Map<string, number>();
  const kept: KnownAgent[] = [];
  for (const agent of sorted) {
    const key = projectKey(agent.pc, agent.project);
    const count = perProject.get(key) ?? 0;
    if (count >= MAX_AGENTS_PER_PROJECT) continue;
    perProject.set(key, count + 1);
    kept.push(agent);
    if (kept.length >= MAX_KNOWN_AGENTS) break;
  }
  return kept;
}

export function removeKnownAgent(list: readonly KnownAgent[], pc: string, path: string, id: string): KnownAgent[] {
  const key = `${projectKey(pc, path)}|${id}`;
  return parseKnownAgents(list).filter((agent) => `${projectKey(agent.pc, agent.project)}|${agent.id}` !== key);
}

export function knownAgentsFor(list: readonly KnownAgent[], pc: string, path: string): KnownAgent[] {
  const key = projectKey(pc, path);
  return list.filter((agent) => projectKey(agent.pc, agent.project) === key);
}

// ---------------------------------------------------------------- fechado/aberto da setinha

export function loadCollapsedProjects(storage: StorageLike | null | undefined): Set<string> {
  const raw = readJson(storage, COLLAPSED_PROJECTS_KEY);
  return new Set(Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : []);
}

export function saveCollapsedProjects(storage: StorageLike | null | undefined, keys: ReadonlySet<string>): void {
  if (!storage) return;
  try {
    storage.setItem(COLLAPSED_PROJECTS_KEY, JSON.stringify([...keys].slice(-200)));
  } catch {
    // Preferência opcional.
  }
}

// ---------------------------------------------------------------- busca de projetos

/** Junta candidatos de várias fontes (sala, histórico, Worker, pasta escolhida), sem duplicar caminho. */
export function mergeProjectCandidates(...lists: ReadonlyArray<readonly ProjectCandidate[]>): ProjectCandidate[] {
  const byKey = new Map<string, ProjectCandidate>();
  for (const list of lists) {
    for (const candidate of list) {
      const path = cleanPath(candidate.path);
      if (!path) continue;
      const pc = cleanPc(candidate.pc);
      const key = projectKey(pc, path);
      const current = byKey.get(key);
      if (!current) {
        byKey.set(key, { ...candidate, pc, path, name: candidate.name.trim() || projectFolderName(path) });
        continue;
      }
      current.lastAt = Math.max(current.lastAt, candidate.lastAt);
      current.activeCount = Math.max(current.activeCount ?? 0, candidate.activeCount ?? 0);
      current.sessions = Math.max(current.sessions ?? 0, candidate.sessions ?? 0);
      if (!current.name) current.name = candidate.name;
    }
  }
  return [...byKey.values()].sort((a, b) => b.lastAt - a.lastAt || a.name.localeCompare(b.name));
}

/** Filtro da busca de projeto: nome, caminho e PC, sem diferenciar maiúsculas nem acentos. */
export function filterProjectCandidates(list: readonly ProjectCandidate[], query: string, limit = 30): ProjectCandidate[] {
  const terms = normalizeSearch(query).split(/\s+/).filter(Boolean);
  return list
    .filter((candidate) => {
      if (!terms.length) return true;
      const hay = normalizeSearch(`${candidate.name} ${candidate.path} ${candidate.pc}`);
      return terms.every((term) => hay.includes(term));
    })
    .slice(0, limit);
}

// ---------------------------------------------------------------- motores (selo direto)

export type Engine = 'opencode' | 'codex' | 'claude';

export function engineOf(provider: Provider | undefined): Engine {
  return provider === 'codex' ? 'codex' : provider === 'opencode' || provider === 'external' ? 'opencode' : 'claude';
}

export function engineLabel(engine: Engine): string {
  return engine === 'opencode' ? 'OPENCODE' : engine === 'codex' ? 'CODEX' : 'CLAUDE';
}

/** Motores presentes no projeto, na ordem fixa dos selos. */
export function enginesOf(providers: ReadonlyArray<Provider | undefined>): Engine[] {
  const found = new Set(providers.map(engineOf));
  return (['opencode', 'codex', 'claude'] as const).filter((engine) => found.has(engine));
}

/** Custo total do projeto (soma dos agentes que informam custo). */
export function totalCost(agents: ReadonlyArray<{ costUSD?: number }>): number {
  return agents.reduce((sum, agent) => sum + (typeof agent.costUSD === 'number' && Number.isFinite(agent.costUSD) ? Math.max(0, agent.costUSD) : 0), 0);
}
