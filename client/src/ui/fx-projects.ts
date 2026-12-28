// Nome de exibição de cada projeto do FX Worker. Fica no navegador, por Worker e caminho, para o mesmo
// projeto manter o nome nas próximas tarefas. Sem nome salvo, usa o nome da pasta.
import { pickName } from '../../../shared/names';

function key(workerId: string): string { return `fx:project-names:${workerId}`; }
function agentKey(workerId: string): string { return `fx:agent-names:${workerId}`; }
function taskAgentKey(workerId: string): string { return `fx:task-agent-names:${workerId}`; }
function projectsKey(workerId: string): string { return `fx:worker-projects:${workerId}`; }

export interface SavedWorkerProject { path: string; touched: number }

/** Pastas já escolhidas para um Worker (salvas neste navegador). */
export function loadWorkerProjects(workerId: string): SavedWorkerProject[] {
  try {
    const value = JSON.parse(localStorage.getItem(projectsKey(workerId)) ?? '[]') as SavedWorkerProject[];
    return Array.isArray(value) ? value.filter((item) => item && typeof item.path === 'string') : [];
  } catch {
    return [];
  }
}

/** Guarda a pasta no topo da lista daquele Worker. */
export function rememberWorkerProject(workerId: string, path: string): void {
  const projects = loadWorkerProjects(workerId).filter((item) => item.path.toLowerCase() !== path.toLowerCase());
  projects.unshift({ path, touched: Date.now() });
  try { localStorage.setItem(projectsKey(workerId), JSON.stringify(projects.slice(0, 12))); } catch { /* preferência opcional */ }
}

/** Nome curto do PC na interface. */
export function pcDisplayName(workerId: string | undefined, name: string): string {
  if (!workerId) return 'NOTEBOOK';
  if (name === 'SERVIDOR') return 'SRV';
  if (name === 'PC-ESCRITORIO') return 'PC ESCRITORIO';
  return name;
}

export function folderName(path: string): string {
  const clean = path.trim().replace(/[\\/]+$/, '');
  // A raiz de um disco não é um projeto chamado "C:": mostre que é a raiz.
  if (/^[A-Za-z]:$/.test(clean)) return `Raiz ${clean}\\`;
  return clean.split(/[\\/]/).filter(Boolean).at(-1) || clean || path;
}

/** Nome de projeto sem confundir a pasta raiz do Windows ("C:") com um projeto. */
export function projectFolderLabel(path: string): string {
  return folderName(path);
}

export function loadProjectNames(workerId: string): Record<string, string> {
  try {
    const value = JSON.parse(localStorage.getItem(key(workerId)) ?? '{}') as Record<string, unknown>;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const out: Record<string, string> = {};
    for (const [path, name] of Object.entries(value)) if (typeof name === 'string' && name.trim()) out[path] = name.trim();
    return out;
  } catch {
    return {};
  }
}

export function loadAgentNames(workerId: string): Record<string, string> {
  try {
    const value = JSON.parse(localStorage.getItem(agentKey(workerId)) ?? '{}') as Record<string, unknown>;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const out: Record<string, string> = {};
    for (const [path, name] of Object.entries(value)) if (typeof name === 'string' && name.trim()) out[path] = name.trim();
    return out;
  } catch {
    return {};
  }
}

/** Nome do agente por tarefa (a mesma pasta pode ter tarefas com nomes diferentes). */
export function loadTaskAgentNames(workerId: string): Record<string, string> {
  try {
    const value = JSON.parse(localStorage.getItem(taskAgentKey(workerId)) ?? '{}') as Record<string, unknown>;
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    const out: Record<string, string> = {};
    for (const [taskId, name] of Object.entries(value)) if (typeof name === 'string' && name.trim()) out[taskId] = name.trim();
    return out;
  } catch {
    return {};
  }
}

export function projectDisplayName(workerId: string, path: string): string {
  const saved = loadProjectNames(workerId)[path];
  const root = /^[A-Za-z]:[\\/]*$/.test(path.trim());
  if (saved && !(root && /^[A-Za-z]:$/.test(saved))) return saved;
  return folderName(path);
}

/**
 * Nome humano de um agente de tarefa de Worker. Prefere o nome canônico vindo do servidor
 * (`task.agentName`), depois um nome de tarefa salvo localmente (legado) e, por fim, um nome
 * determinístico pelo id da tarefa. Nunca usa o nome da pasta/projeto como nome de pessoa.
 */
export function taskAgentName(task: { id?: string; project?: string; agentName?: string }, workerId?: string): string {
  const server = typeof task.agentName === 'string' ? task.agentName.trim() : '';
  if (server) return server;
  const taskId = task.id ?? '';
  if (workerId && taskId) {
    const saved = loadTaskAgentNames(workerId)[taskId];
    if (saved) return saved;
  }
  return pickName(taskId || task.project || workerId || 'agente', new Set()).name;
}

/** Nome humano de agente: tarefa usa o nome canônico da tarefa; sem tarefa, nunca cai no nome da pasta. */
export function agentDisplayName(workerId: string, path: string, taskId?: string): string {
  if (taskId) {
    const taskName = loadTaskAgentNames(workerId)[taskId];
    if (taskName) return taskName;
    return pickName(taskId, new Set()).name;
  }
  return pickName(`${workerId}:${path}`, new Set()).name;
}

export function setProjectName(workerId: string, path: string, name: string): void {
  const names = loadProjectNames(workerId);
  const clean = name.trim();
  if (clean) names[path] = clean.slice(0, 60);
  else delete names[path];
  try { localStorage.setItem(key(workerId), JSON.stringify(names)); } catch { /* preferência opcional */ }
}

export function setAgentName(workerId: string, path: string, name: string): void {
  const names = loadAgentNames(workerId);
  const clean = name.trim();
  if (clean) names[path] = clean.slice(0, 60);
  else delete names[path];
  try { localStorage.setItem(agentKey(workerId), JSON.stringify(names)); } catch { /* preferência opcional */ }
}

/** Grava o nome só daquela tarefa, sem mexer nas outras tarefas da mesma pasta. */
export function setTaskAgentName(workerId: string, taskId: string, name: string): void {
  const names = loadTaskAgentNames(workerId);
  const clean = name.trim();
  if (clean) names[taskId] = clean.slice(0, 60);
  else delete names[taskId];
  try { localStorage.setItem(taskAgentKey(workerId), JSON.stringify(names)); } catch { /* preferência opcional */ }
}
