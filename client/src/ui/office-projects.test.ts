import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addOpenProject,
  engineLabel,
  engineOf,
  enginesOf,
  filterProjectCandidates,
  isProjectOpen,
  knownAgentsFor,
  loadKnownAgents,
  loadOpenProjects,
  mergeProjectCandidates,
  openProjectsInitialized,
  parseOpenProjects,
  projectKey,
  rememberAgents,
  removeKnownAgent,
  removeOpenProject,
  saveKnownAgents,
  saveOpenProjects,
  seedOpenProjects,
  totalCost,
  OPEN_PROJECTS_KEY,
} from './office-projects';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => void data.set(key, value)),
    data,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('projetos abertos', () => {
  it('ESCPROJ-01: normaliza caminho, remove duplicata e mantém a abertura mais antiga', () => {
    const list = parseOpenProjects([
      { pc: 'local', path: 'C:\\Projetos\\A\\', name: 'A', openedAt: 20 },
      { pc: 'local', path: 'C:\\Projetos\\A', name: 'A de novo', openedAt: 10 },
      { pc: 'w1', path: 'C:\\Loja', name: '', openedAt: 5 },
      null,
      { pc: '', path: '' },
    ]);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ pc: 'w1', name: 'Loja' });
    expect(list[1]).toMatchObject({ pc: 'local', path: 'C:\\Projetos\\A', name: 'A de novo', openedAt: 10 });
  });

  it('ESCPROJ-02: abrir, detectar e fechar usam a mesma chave sem diferenciar caixa', () => {
    let list = addOpenProject([], { pc: 'local', path: 'C:\\Projetos\\APP', name: 'APP', openedAt: 1 });
    expect(isProjectOpen(list, 'local', 'c:\\projetos\\app\\')).toBe(true);
    list = addOpenProject(list, { pc: 'local', path: 'C:\\Projetos\\app', name: 'APP novo', openedAt: 2 });
    expect(list).toHaveLength(1);
    expect(list[0]?.name).toBe('APP novo');
    list = removeOpenProject(list, 'local', 'c:\\projetos\\app');
    expect(list).toEqual([]);
  });

  it('ESCPROJ-03: grava e lê do armazenamento; chave ausente = primeira carga', () => {
    const storage = memoryStorage();
    expect(openProjectsInitialized(storage)).toBe(false);
    expect(loadOpenProjects(storage)).toEqual([]);
    saveOpenProjects(storage, [{ pc: 'local', path: 'C:\\A', name: 'A', openedAt: 1 }]);
    expect(openProjectsInitialized(storage)).toBe(true);
    expect(storage.data.get(OPEN_PROJECTS_KEY)).toContain('C:\\\\A');
    expect(loadOpenProjects(storage)).toHaveLength(1);
  });

  it('ESCPROJ-04: primeira carga semeia no máximo 4 por PC, ativos primeiro, na ordem de uso', () => {
    const seeded = seedOpenProjects([
      { pc: 'local', path: 'C:\\A', name: 'A', lastAt: 10 },
      { pc: 'local', path: 'C:\\B', name: 'B', lastAt: 50, active: true },
      { pc: 'local', path: 'C:\\C', name: 'C', lastAt: 30 },
      { pc: 'local', path: 'C:\\D', name: 'D', lastAt: 20 },
      { pc: 'local', path: 'C:\\E', name: 'E', lastAt: 5 },
      { pc: 'w1', path: 'C:\\X', name: 'X', lastAt: 1 },
    ], 4, 1000);
    const local = seeded.filter((item) => item.pc === 'local');
    expect(local.map((item) => item.name)).toEqual(['A', 'D', 'C', 'B']);
    expect(seeded.at(-1)).toMatchObject({ pc: 'w1', name: 'X' });
  });
});

describe('agentes recentes', () => {
  it('ESCAGT-01: guarda custo, mantém o custo antigo quando a leitura nova não traz e não duplica', () => {
    const first = rememberAgents([], [
      { id: 'a', pc: 'local', project: 'C:\\A', name: 'Ana', provider: 'opencode', lastSeen: 10, costUSD: 1.25 },
    ], 100);
    const second = rememberAgents(first, [
      { id: 'a', pc: 'local', project: 'C:\\A', name: 'Ana', provider: 'opencode', lastSeen: 20, title: 'Nova tarefa' },
    ], 100);
    expect(second).toHaveLength(1);
    expect(second[0]).toMatchObject({ name: 'Ana', title: 'Nova tarefa', costUSD: 1.25, lastSeen: 20 });
  });

  it('ESCAGT-02: leitura mais velha não apaga o estado mais novo', () => {
    const first = rememberAgents([], [
      { id: 'a', pc: 'local', project: 'C:\\A', name: 'Ana', provider: 'codex', lastSeen: 50, status: 'idle' },
    ], 100);
    const second = rememberAgents(first, [
      { id: 'a', pc: 'local', project: 'C:\\A', name: 'Ana', provider: 'codex', lastSeen: 10, status: 'working' },
    ], 100);
    expect(second[0]).toMatchObject({ status: 'idle', lastSeen: 50 });
  });

  it('ESCAGT-03: arquivar só tira aquele agente do projeto e o cache sobrevive ao recarregar', () => {
    const storage = memoryStorage();
    const list = rememberAgents([], [
      { id: 'a', pc: 'local', project: 'C:\\A', name: 'Ana', provider: 'opencode', lastSeen: 10 },
      { id: 'b', pc: 'w1', project: 'C:\\B', name: 'Bia', provider: 'codex', lastSeen: 20 },
    ], 100);
    saveKnownAgents(storage, list);
    expect(loadKnownAgents(storage)).toHaveLength(2);
    const after = removeKnownAgent(loadKnownAgents(storage), 'local', 'C:\\A', 'a');
    expect(after).toHaveLength(1);
    expect(knownAgentsFor(after, 'w1', 'C:\\B')).toHaveLength(1);
  });
});

describe('busca de projetos', () => {
  it('ESCBUS-01: junta fontes, usa a atividade mais recente e remove duplicata por caixa', () => {
    const merged = mergeProjectCandidates(
      [{ pc: 'local', path: 'C:\\Projetos\\App', name: 'App', lastAt: 10, sessions: 2 }],
      [{ pc: 'local', path: 'c:\\projetos\\app\\', name: 'App', lastAt: 30, activeCount: 1 }],
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ lastAt: 30, sessions: 2, activeCount: 1 });
  });

  it('ESCBUS-02: filtra por nome/caminho sem acento e sem caixa', () => {
    const list = [
      { pc: 'local', path: 'C:\\PROJETOS\\pedidos', name: 'pedidos_gestor', lastAt: 2 },
      { pc: 'w1', path: 'C:\\LojaApp', name: 'Loja', lastAt: 1 },
    ];
    expect(filterProjectCandidates(list, 'PEDIDOS')).toHaveLength(1);
    expect(filterProjectCandidates(list, 'PROJETOS').at(0)?.name).toBe('pedidos_gestor');
    expect(filterProjectCandidates(list, 'loja w1').at(0)?.name).toBe('Loja');
  });
});

describe('selos e custo', () => {
  it('ESCSELO-01: OpenCode/Codex/Claude viram selos diretos, na ordem fixa', () => {
    expect(engineOf(undefined)).toBe('claude');
    expect(engineOf('external')).toBe('opencode');
    expect(engineLabel(engineOf('codex'))).toBe('CODEX');
    expect(enginesOf(['codex', 'opencode', 'codex', undefined])).toEqual(['opencode', 'codex', 'claude']);
  });

  it('ESCCUSTO-01: soma só custos válidos do projeto', () => {
    expect(totalCost([{ costUSD: 1.2 }, {}, { costUSD: 0.3 }])).toBeCloseTo(1.5);
    expect(totalCost([{ costUSD: -1 }, { costUSD: Number.NaN }])).toBe(0);
  });

  it('ESCPROJ-05: chave estável usa caminho sem barra final', () => {
    expect(projectKey('local', 'C:\\A\\')).toBe(projectKey('local', 'c:\\a'));
  });
});
