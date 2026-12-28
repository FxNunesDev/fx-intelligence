// Identidade única dos agentes entre Escritório, Diretoria, Conversas e cena.
// - Agente local: o nome é sempre `agent.name` vindo do servidor (names.json).
// - Tarefa de Worker: o nome é `task.agentName` vindo do servidor (nome humano único por tarefa).
// - Projeto/pasta é lugar, nunca nome de pessoa.
import type { AgentInfo, RoomInfo } from '../../../shared/types';
import type { OfficeProject } from './office-projects';
import { folderName, projectDisplayName, taskAgentName } from './fx-projects';

export interface TaskLike {
  id?: string;
  title?: string;
  project?: string;
  agentName?: string;
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

/** Tarefa exibida para um agente local (título da sessão ou atividade atual). */
export function localAgentTask(agent: Pick<AgentInfo, 'title' | 'activity'>): string {
  return clean(agent.title) || clean(agent.activity?.text) || 'Sem tarefa em execução';
}

/** Tarefa exibida para uma tarefa de Worker. */
export function workerAgentTask(task: Pick<TaskLike, 'title'>): string {
  return clean(task.title) || 'Sem tarefa em execução';
}

/** Nome humano canônico de um agente de tarefa de Worker. */
export function workerAgentName(task: TaskLike, workerId?: string): string {
  return taskAgentName(task, workerId);
}

export interface ProjectLabelInput {
  rooms?: ReadonlyArray<Pick<RoomInfo, 'id' | 'path' | 'name'>>;
  openProjects?: readonly OfficeProject[];
}

export type PcTone = 'notebook' | 'aut' | 'srv' | 'fat' | 'other';

export interface PcVisual {
  /** Rótulo curto usado na Tela Conversas: NOTEBOOK, PC AUT, SRV, PC ESC. */
  label: string;
  tone: PcTone;
  /** Nome completo/original do PC (tooltip). */
  full: string;
}

/** Identidade visual do PC na Tela Conversas (mesmo agrupamento do Escritório). */
export function pcVisual(pc: string, rawName = ''): PcVisual {
  const source = `${rawName} ${pc}`.toLocaleLowerCase('pt-BR');
  // PC AUT = computador remoto / PC Automações (PC-REMOTO). O notebook local continua NOTEBOOK.
  if (pc === 'local' || source.includes('notebook')) return { label: 'NOTEBOOK', tone: 'notebook', full: rawName || 'NOTEBOOK' };
  if (source.includes('srv') || source.includes('servidor')) return { label: 'SRV', tone: 'srv', full: rawName || 'SERVIDOR' };
  if (source.includes('escritorio') || source.includes('pc-escritorio')) return { label: 'PC ESC', tone: 'fat', full: rawName || 'PC ESCRITORIO' };
  if (source.includes('pc-remoto') || source.includes('automacoes') || source.includes('automações') || source.includes('automacao') || source.includes('automação')) {
    return { label: 'PC AUT', tone: 'aut', full: rawName || 'PC-REMOTO' };
  }
  return { label: (rawName || pc || 'PC').toLocaleUpperCase('pt-BR').slice(0, 12), tone: 'other', full: rawName || pc };
}

function isDriveRoot(path: string): boolean {
  return /^[A-Za-z]:[\\/]*$/.test(path.trim());
}

function usableName(name: string | undefined, path: string): string {
  const value = clean(name);
  if (!value) return '';
  if (isDriveRoot(path) && /^[A-Za-z]:$/.test(value)) return '';
  return value;
}

/**
 * Nome do projeto/pasta igual ao usado no Escritório: sala do snapshot para o NOTEBOOK,
 * projeto aberto/nome salvo para Worker e, por fim, o nome da pasta (com a raiz tratada).
 */
export function resolveProjectLabel(pc: string, path: string, input: ProjectLabelInput = {}): string {
  const raw = typeof path === 'string' ? path.trim() : '';
  if (!raw) return 'Sem projeto';
  const normalized = raw.replace(/[\\/]+$/, '');
  const lower = raw.toLocaleLowerCase('pt-BR');
  const lowerNoSlash = normalized.toLocaleLowerCase('pt-BR');
  const open = input.openProjects?.find((project) => project.pc === pc
    && (project.path.toLocaleLowerCase('pt-BR') === lower || project.path.replace(/[\\/]+$/, '').toLocaleLowerCase('pt-BR') === lowerNoSlash));
  if (pc === 'local') {
    const room = input.rooms?.find((item) => item.id === raw || item.path === raw || item.id === normalized || item.path === normalized);
    return usableName(room?.name, raw) || usableName(open?.name, raw) || folderName(raw);
  }
  return usableName(open?.name, raw) || usableName(projectDisplayName(pc, raw), raw) || folderName(raw);
}
