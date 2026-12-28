// Catálogo de computadores/aliases e ponte de resolução do Cadastro Central de Projetos.
// Lê diretores/Workers apenas em memória; nunca altera directors.json, fx-workers.json ou Workers.
import type { CatalogComputer, ProjectCatalogFile } from '../../shared/project-catalog';
import { resolveAutomationProject, resolveProjectRef } from '../../shared/project-catalog';

export const KNOWN_COMPUTER_IDS = {
  local: 'local',
  srv: '00000000-0000-4000-8000-0000000000a1',
  win10: '00000000-0000-4000-8000-0000000000a2',
  escritorio: '00000000-0000-4000-8000-0000000000a3',
} as const;

export const DEFAULT_CATALOG_COMPUTERS: readonly CatalogComputer[] = [
  {
    id: KNOWN_COMPUTER_IDS.local,
    hostname: 'NOTEBOOK',
    label: 'NOTEBOOK',
    aliases: ['NOTEBOOK', 'local', 'NOTEBOOK (local)'],
    kind: 'local',
    directorId: 'local',
    updatedAt: 0,
  },
  {
    id: KNOWN_COMPUTER_IDS.srv,
    hostname: 'SERVIDOR',
    label: 'SRV',
    aliases: ['SRV', 'SERVIDOR'],
    kind: 'worker',
    updatedAt: 0,
  },
  {
    id: KNOWN_COMPUTER_IDS.win10,
    hostname: 'PC-REMOTO',
    label: 'PC-REMOTO',
    aliases: ['PC-REMOTO', 'WIN10'],
    kind: 'worker',
    updatedAt: 0,
  },
  {
    id: KNOWN_COMPUTER_IDS.escritorio,
    hostname: 'PC-ESCRITORIO',
    label: 'PC ESCRITORIO',
    aliases: ['PC ESCRITORIO', 'PC-ESCRITORIO', 'ESCRITORIO'],
    kind: 'worker',
    updatedAt: 0,
  },
];

export interface DirectorLike {
  id?: string;
  pc?: string;
  pcName?: string;
  name?: string;
}

export interface WorkerLike {
  id: string;
  name?: string;
}

export interface BuildComputersInput {
  directors?: readonly DirectorLike[];
  workers?: readonly WorkerLike[];
  stored?: readonly CatalogComputer[];
  now?: number;
}

function clean(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function dedupe(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const cleanValue = clean(value, 160);
    const key = cleanValue.toLowerCase();
    if (!cleanValue || seen.has(key)) continue;
    seen.add(key);
    out.push(cleanValue);
  }
  return out;
}

function labelFor(hostname: string): string {
  if (hostname === 'SERVIDOR') return 'SRV';
  if (hostname === 'PC-ESCRITORIO') return 'PC ESCRITORIO';
  return hostname || 'PC';
}

function defaultFor(id: string): CatalogComputer {
  return DEFAULT_CATALOG_COMPUTERS.find((item) => item.id === id) ?? {
    id,
    hostname: id === 'local' ? 'NOTEBOOK' : id,
    label: id === 'local' ? 'NOTEBOOK' : id,
    aliases: id === 'local' ? ['local', 'NOTEBOOK'] : [id],
    kind: id === 'local' ? 'local' : 'worker',
    updatedAt: 0,
  };
}

/**
 * Junta os computadores conhecidos (tabela estável + store + diretores/Workers ao vivo) sem escrever
 * em nenhum arquivo. Mantém aliases customizados do store e acrescenta hostname/rótulo/diretor atuais.
 */
export function buildCatalogComputers(input: BuildComputersInput = {}): CatalogComputer[] {
  const now = input.now ?? Date.now();
  const map = new Map<string, CatalogComputer>();
  const add = (computer: CatalogComputer) => {
    const current = map.get(computer.id);
    if (!current) {
      map.set(computer.id, { ...computer, aliases: dedupe(computer.aliases), updatedAt: computer.updatedAt || now });
      return;
    }
    map.set(computer.id, {
      ...current,
      hostname: computer.hostname || current.hostname,
      label: computer.label || current.label,
      aliases: dedupe([...current.aliases, ...computer.aliases]),
      kind: computer.kind || current.kind,
      ...(computer.directorId ? { directorId: computer.directorId } : {}),
      ...(computer.directorName ? { directorName: computer.directorName } : {}),
      updatedAt: now,
    });
  };
  for (const item of input.stored ?? []) {
    const id = clean(item.id, 120);
    if (!id) continue;
    add({
      id,
      hostname: clean(item.hostname, 160) || id,
      label: clean(item.label, 120) || labelFor(clean(item.hostname, 160) || id),
      aliases: Array.isArray(item.aliases) ? item.aliases.map((value) => clean(value, 160)).filter(Boolean) : [],
      kind: item.kind === 'local' ? 'local' : 'worker',
      ...(item.directorId ? { directorId: clean(item.directorId, 120) } : {}),
      ...(item.directorName ? { directorName: clean(item.directorName, 120) } : {}),
      updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : now,
    });
  }
  for (const worker of input.workers ?? []) {
    const id = clean(worker?.id, 120);
    if (!id) continue;
    const base = defaultFor(id);
    const hostname = clean(worker.name, 160) || base.hostname;
    const label = base.label && base.label !== id ? base.label : labelFor(hostname);
    add({
      ...base,
      hostname,
      label,
      aliases: dedupe([...base.aliases, hostname]),
      kind: id === 'local' ? 'local' : 'worker',
      updatedAt: now,
    });
  }
  for (const director of input.directors ?? []) {
    const id = clean(director?.pc || director?.id, 120);
    if (!id) continue;
    const base = defaultFor(id);
    const existing = map.get(id);
    const hostname = existing?.hostname || base.hostname || (id === 'local' ? 'NOTEBOOK' : id);
    const label = existing?.label && existing.label !== id
      ? existing.label
      : (clean(director.pcName, 120) || base.label || labelFor(hostname));
    add({
      ...base,
      hostname,
      label,
      aliases: dedupe([...base.aliases, ...(existing?.aliases ?? []), director.pcName ?? '', director.name ?? '']),
      kind: id === 'local' ? 'local' : 'worker',
      directorId: id,
      directorName: clean(director.name, 120) || undefined,
      updatedAt: now,
    });
  }
  if (!map.size) {
    for (const item of DEFAULT_CATALOG_COMPUTERS) add({ ...item, updatedAt: now });
  }
  return [...map.values()].sort((a, b) => a.label.localeCompare(b.label, 'pt-BR') || a.id.localeCompare(b.id));
}

export function resolveCatalogProject(catalog: Pick<ProjectCatalogFile, 'computers' | 'projects'>, input: Parameters<typeof resolveProjectRef>[1]) {
  return resolveProjectRef(catalog, input);
}

export function resolveCatalogAutomation(catalog: Pick<ProjectCatalogFile, 'computers' | 'projects'>, task: Parameters<typeof resolveAutomationProject>[1]) {
  return resolveAutomationProject(catalog, task);
}
