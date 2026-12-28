import { describe, expect, it } from 'vitest';
import {
  PROJECT_CATALOG_FILE_VERSION,
  catalogCounts,
  dedupeAliases,
  detectProjectDuplicates,
  linkAutomationTasks,
  normalizeProjectText,
  projectMatchesFilters,
  projectPathKey,
  projectView,
  resolveAutomationProject,
  resolveProjectRef,
  sortProjectViews,
  validateProjectPath,
  withDuplicateDecisions,
  type CatalogComputer,
  type ProjectCatalogFile,
  type ProjectLocation,
  type ProjectRecord,
} from './project-catalog';

const now = 1_790_000_000_000;

function computer(id: string, hostname: string, label: string, aliases: string[] = [], extra: Partial<CatalogComputer> = {}): CatalogComputer {
  return { id, hostname, label, aliases, kind: id === 'local' ? 'local' : 'worker', updatedAt: now, ...extra };
}

function location(id: string, computerId: string, path: string, extra: Partial<ProjectLocation> = {}): ProjectLocation {
  const valid = validateProjectPath(path);
  if (!valid.ok) throw new Error(valid.reason);
  return {
    id,
    computerId,
    path: valid.path,
    pathAliases: [],
    role: 'primary',
    authorized: true,
    origin: { kind: 'manual', at: now },
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

function project(id: string, name: string, locations: ProjectLocation[], extra: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id,
    name,
    kind: 'project',
    aliases: [],
    status: 'inactive',
    statusChangedAt: now,
    originComputerId: locations[0]?.computerId ?? 'local',
    locations,
    tags: [],
    origin: { kind: 'manual', at: now },
    createdAt: now,
    updatedAt: now,
    ...extra,
  };
}

const computers: CatalogComputer[] = [
  computer('local', 'NOTEBOOK', 'NOTEBOOK', ['NOTEBOOK', 'local'], { directorId: 'local', directorName: 'ATLAS' }),
  computer('w-srv', 'SERVIDOR', 'SRV', ['SRV', 'SERVIDOR'], { directorId: 'w-srv', directorName: 'ORION' }),
  computer('w-win', 'PC-REMOTO', 'PC-REMOTO', ['PC-REMOTO'], { directorId: 'w-win', directorName: 'VEGA' }),
];

function baseCatalog(): ProjectCatalogFile {
  return {
    version: PROJECT_CATALOG_FILE_VERSION,
    updatedAt: now,
    computers,
    projects: [
      project('prj_alpha', 'Portal Gestor', [location('loc_alpha', 'local', 'C:\\Projetos\\portal_gestor')], {
        aliases: ['Portal Gestor', 'portal_gestor', 'PROJETOS/rotina'],
        status: 'active',
        tags: ['financeiro'],
        knowledge: { aliases: ['Portal Gestor'], scopeProjectNames: [], noteFolders: ['Empresa Modelo/Desktop/Docs/PORTAL'] },
        lastConfirmedAt: now,
        lastSeenAt: now - 1000,
      }),
      project('prj_beta', 'EmpresaModelo', [location('loc_beta', 'w-srv', 'C:\\EmpresaModelo', { pathAliases: ['R:\\EmpresaModelo'] })], {
        aliases: ['EmpresaModelo'],
        status: 'inactive',
        tags: ['financeiro'],
        lastSeenAt: now - 5000,
      }),
      project('prj_gamma', 'Compartilhado A', [location('loc_gamma', 'local', 'C:\\Compartilhado')], { status: 'active' }),
      project('prj_delta', 'Compartilhado B', [location('loc_delta', 'w-srv', 'C:\\Compartilhado')], { status: 'inactive' }),
      project('prj_same_a', 'Homônimo A', [location('loc_sa', 'local', 'C:\\A\\homonimo')], { aliases: ['nome compartilhado'] }),
      project('prj_same_b', 'Homônimo B', [location('loc_sb', 'w-srv', 'C:\\B\\homonimo')], { aliases: ['nome compartilhado'] }),
      project('prj_child', 'sigma_reverse', [location('loc_child', 'w-srv', 'C:\\Users\\adm\\REDE\\sigma_reverse')], { status: 'active' }),
      project('prj_workspace', 'REDE workspace', [location('loc_ws', 'w-srv', 'C:\\Users\\adm\\REDE')], { kind: 'workspace' }),
      project('prj_collision_a', 'Colisão A', [location('loc_ca', 'w-win', 'C:\\Mesmo')]),
      project('prj_collision_b', 'Colisão B', [location('loc_cb', 'w-win', 'C:\\Mesmo')]),
    ],
  };
}

describe('caminho canônico e normalização', () => {
  it('canonicaliza Windows e POSIX mantendo a chave com barras e minúsculas', () => {
    expect(validateProjectPath('c:/Projetos/A/')).toEqual({ ok: true, path: 'C:\\Projetos\\A', key: 'c:/projetos/a' });
    expect(validateProjectPath('C:\\Projetos\\A\\sub\\..')).toEqual({ ok: false, reason: 'parent_traversal' });
    expect(validateProjectPath('/home/user/app/')).toEqual({ ok: true, path: '/home/user/app', key: '/home/user/app' });
    expect(projectPathKey('C:\\Projetos\\A\\')).toBe('c:/projetos/a');
  });

  it('rejeita caminhos vazios, raiz de disco, UNC, relativos, NUL e caracteres inválidos', () => {
    expect(validateProjectPath('')).toEqual({ ok: false, reason: 'empty' });
    expect(validateProjectPath('C:\\')).toEqual({ ok: false, reason: 'root_path' });
    expect(validateProjectPath('C:')).toEqual({ ok: false, reason: 'relative' });
    expect(validateProjectPath('/')).toEqual({ ok: false, reason: 'root_path' });
    expect(validateProjectPath('\\\\servidor\\share')).toEqual({ ok: false, reason: 'unc' });
    expect(validateProjectPath('projeto')).toEqual({ ok: false, reason: 'relative' });
    expect(validateProjectPath('C:\\a\\..\\b')).toEqual({ ok: false, reason: 'parent_traversal' });
    expect(validateProjectPath('C:\\a\u0000b')).toEqual({ ok: false, reason: 'nul_or_control' });
    expect(validateProjectPath('C:\\a<b')).toEqual({ ok: false, reason: 'invalid_characters' });
    expect(validateProjectPath(`C:\\${'a'.repeat(2100)}`)).toEqual({ ok: false, reason: 'too_long' });
  });

  it('normaliza texto sem acento e deduplica aliases', () => {
    expect(normalizeProjectText('Portal Gestor — ROTINA')).toBe('portal gestor rotina');
    expect(dedupeAliases(['APP Monitor', 'app-monitor', ' APP Monitor ', 'APP Monitor BR', ''])).toEqual(['APP Monitor', 'APP Monitor BR']);
  });
});

describe('resolução de projetos com ambiguidade explícita', () => {
  const catalog = baseCatalog();

  it('resolve por caminho canônico no computador correto (inclui caixa/barras diferentes)', () => {
    const r = resolveProjectRef(catalog, { computerId: 'w-srv', path: 'c:/empresamodelo/' });
    expect(r).toMatchObject({ status: 'resolved', projectId: 'prj_beta', matchedBy: 'path', locationId: 'loc_beta', authorized: true });
  });

  it('resolve por pathAlias e por apelido de computador', () => {
    const r = resolveProjectRef(catalog, { computerName: 'SERVIDOR', path: 'R:\\EmpresaModelo' });
    expect(r).toMatchObject({ status: 'resolved', projectId: 'prj_beta', matchedBy: 'path-alias', confidence: 'alias' });
  });

  it('mantém ambíguo o mesmo caminho em computadores diferentes quando o PC não é informado', () => {
    const r = resolveProjectRef(catalog, { path: 'C:\\Compartilhado' });
    expect(r.status).toBe('ambiguous');
    if (r.status === 'ambiguous') {
      expect(r.reason).toBe('path-ambiguous');
      expect(r.candidates.map((item) => item.projectId).sort()).toEqual(['prj_delta', 'prj_gamma']);
    }
    expect(resolveProjectRef(catalog, { computerId: 'w-srv', path: 'C:\\Compartilhado' })).toMatchObject({ status: 'resolved', projectId: 'prj_delta' });
  });

  it('caminho inválido retorna invalid e não escolhe outro projeto', () => {
    expect(resolveProjectRef(catalog, { computerId: 'local', path: 'C:\\', projectName: 'Portal Gestor' })).toEqual({ status: 'invalid', reason: 'root_path' });
    expect(resolveProjectRef(catalog, { computerId: 'local', path: 'C:\\NaoExiste', projectName: 'Portal Gestor' })).toEqual({ status: 'not_found', reason: 'path-not-found' });
    expect(resolveProjectRef(catalog, { computerId: 'local', path: 'C:\\NaoExiste', projectName: 'Portal Gestor', allowNameFallback: true })).toMatchObject({
      status: 'resolved', projectId: 'prj_alpha', matchedBy: 'name-alias', confidence: 'alias',
    });
  });

  it('resolve por alias único, mas fica ambíguo quando o nome/alias existe em mais de um projeto', () => {
    expect(resolveProjectRef(catalog, { computerId: 'local', projectName: 'PROJETOS/rotina' })).toMatchObject({
      status: 'resolved', projectId: 'prj_alpha', matchedBy: 'name-alias',
    });
    const amb = resolveProjectRef(catalog, { projectName: 'nome compartilhado' });
    expect(amb.status).toBe('ambiguous');
    if (amb.status === 'ambiguous') expect(amb.reason).toBe('name-ambiguous');
    expect(resolveProjectRef(catalog, { computerId: 'w-srv', projectName: 'nome compartilhado' })).toMatchObject({ status: 'resolved', projectId: 'prj_same_b' });
  });

  it('computador desconhecido retorna not_found (computer-not-found)', () => {
    expect(resolveProjectRef(catalog, { computerId: 'nao-existe', path: 'C:\\Projetos\\portal_gestor' })).toEqual({ status: 'not_found', reason: 'computer-not-found' });
  });
});

describe('vínculo de automação por prefixo mais longo e computador', () => {
  const catalog = baseCatalog();

  it('escolhe o local mais específico no mesmo computador e ignora caminho de outro PC', () => {
    const child = resolveAutomationProject(catalog, {
      id: 't1', computerId: 'w-srv', projectName: 'sigma_reverse',
      workingDirectory: 'C:\\Users\\adm\\REDE\\sigma_reverse\\logs',
      scriptPath: 'C:\\Users\\adm\\REDE\\sigma_reverse\\rodar.bat',
    });
    expect(child).toMatchObject({ status: 'resolved', projectId: 'prj_child', matchedBy: 'path', locationId: 'loc_child' });
    const otherPc = resolveAutomationProject(catalog, {
      id: 't2', computerId: 'local', projectName: 'sigma_reverse',
      scriptPath: 'C:\\Users\\adm\\REDE\\sigma_reverse\\rodar.bat',
    });
    expect(otherPc).toEqual({ status: 'unassigned', reason: 'no-match' });
    const localName = resolveAutomationProject(catalog, { id: 't2b', computerId: 'local', projectName: 'Portal Gestor' });
    expect(localName).toMatchObject({ status: 'resolved', projectId: 'prj_alpha', matchedBy: 'name-alias' });
  });

  it('não mistura homônimos de PCs diferentes e deixa ambíguo o conflito no mesmo PC', () => {
    const a = resolveAutomationProject(catalog, { id: 't3', computerId: 'local', projectName: 'Compartilhado A', workingDirectory: 'C:\\Compartilhado' });
    expect(a).toMatchObject({ status: 'resolved', projectId: 'prj_gamma' });
    const conflictSamePc = resolveAutomationProject(catalog, {
      id: 't4', computerId: 'w-win', projectName: 'x', workingDirectory: 'C:\\Mesmo\\sub',
    });
    expect(conflictSamePc.status).toBe('ambiguous');
    if (conflictSamePc.status === 'ambiguous') expect(conflictSamePc.reason).toBe('path-ambiguous');
  });

  it('retorna unassigned para tarefa sem caminho, caminho inválido ou ferramenta sem projeto', () => {
    expect(resolveAutomationProject(catalog, { id: 't5', computerId: 'local' })).toEqual({ status: 'unassigned', reason: 'no-path' });
    expect(resolveAutomationProject(catalog, { id: 't6', computerId: 'local', workingDirectory: 'C:\\' })).toEqual({ status: 'unassigned', reason: 'invalid-path' });
    expect(resolveAutomationProject(catalog, { id: 't7', computerId: 'local', projectName: 'Worker' })).toEqual({ status: 'unassigned', reason: 'no-path' });
    expect(resolveAutomationProject(catalog, { id: 't8', computerId: 'nao-existe', workingDirectory: 'C:\\x' })).toEqual({ status: 'unassigned', reason: 'computer-not-found' });
  });

  it('linkAutomationTasks devolve contagens por projeto sem modificar tarefas', () => {
    const tasks = [
      { id: 'a', computerId: 'w-srv', workingDirectory: 'C:\\Users\\adm\\REDE\\sigma_reverse' },
      { id: 'b', computerId: 'w-srv', workingDirectory: 'C:\\Users\\adm\\REDE' },
      { id: 'c', computerId: 'local', projectName: 'Worker' },
    ];
    const { links, counts } = linkAutomationTasks(catalog, tasks);
    expect(links.get('a')).toMatchObject({ status: 'resolved', projectId: 'prj_child' });
    expect(links.get('b')).toMatchObject({ status: 'resolved', projectId: 'prj_workspace' });
    expect(links.get('c')).toMatchObject({ status: 'unassigned' });
    expect(counts.get('prj_child')).toBe(1);
    expect(counts.get('prj_workspace')).toBe(1);
  });
});

describe('busca, filtros, visão e contagens', () => {
  const catalog = baseCatalog();
  const counts = new Map([['prj_beta', 2]]);

  it('busca sem acento por nome/alias/caminho/computador/diretor e filtra campos', () => {
    const alpha = catalog.projects[0];
    expect(projectMatchesFilters(alpha, computers, { query: 'PORTAL' })).toBe(true);
    expect(projectMatchesFilters(alpha, computers, { query: 'PROJETOS' })).toBe(true);
    expect(projectMatchesFilters(alpha, computers, { query: 'ATLAS' })).toBe(true);
    expect(projectMatchesFilters(alpha, computers, { query: 'srv' })).toBe(false);
    expect(projectMatchesFilters(alpha, computers, { status: 'active' })).toBe(true);
    expect(projectMatchesFilters(alpha, computers, { status: 'inactive' })).toBe(false);
    expect(projectMatchesFilters(alpha, computers, { kind: 'project' })).toBe(true);
    expect(projectMatchesFilters(alpha, computers, { source: 'manual' })).toBe(true);
    expect(projectMatchesFilters(alpha, computers, { tag: 'financeiro' })).toBe(true);
    expect(projectMatchesFilters(alpha, computers, { hasKnowledge: true })).toBe(true);
    expect(projectMatchesFilters(alpha, computers, { unconfirmed: false })).toBe(true);
    expect(projectMatchesFilters(alpha, computers, { authorized: true })).toBe(true);
    expect(projectMatchesFilters(alpha, computers, { computer: 'NOTEBOOK' })).toBe(true);
    expect(projectMatchesFilters(alpha, computers, { director: 'ORION' })).toBe(false);
    expect(projectMatchesFilters(alpha, computers, { director: 'ATLAS' })).toBe(true);
  });

  it('filtra por automação vinculada e monta visão com contadores e rótulos', () => {
    const beta = catalog.projects[1];
    expect(projectMatchesFilters(beta, computers, { hasAutomation: true }, counts)).toBe(true);
    expect(projectMatchesFilters(beta, computers, { hasAutomation: false }, counts)).toBe(false);
    expect(projectMatchesFilters(beta, computers, { unconfirmed: true })).toBe(true);
    expect(projectMatchesFilters(beta, computers, { authorized: false })).toBe(false);
    const view = projectView(beta, computers, counts);
    expect(view).toMatchObject({ automationCount: 2, automationLinked: true, unconfirmed: true, hasKnowledge: false });
    expect(view.computerLabels).toEqual(['SRV (SERVIDOR)']);
  });

  it('ordena, pagina por ordenação pura e conta estados/não confirmados', () => {
    const views = catalog.projects.map((item) => projectView(item, computers, counts));
    expect(sortProjectViews(views, 'name').map((item) => item.name)).toEqual([...views].map((item) => item.name).sort((a, b) => a.localeCompare(b, 'pt-BR')));
    expect(sortProjectViews(views, 'lastSeen')[0].id).toBe('prj_alpha');
    expect(sortProjectViews(views, 'confirmed')[0].id).toBe('prj_alpha');
    expect(catalogCounts(catalog.projects)).toMatchObject({ active: 3, inactive: 7, archived: 0, unconfirmed: 9 });
  });
});

describe('revisão de duplicidades', () => {
  const catalog = baseCatalog();

  it('detecta alias compartilhado, mesmo caminho em PCs diferentes e multi-local sem unir nada', () => {
    const projects: ProjectRecord[] = [
      ...catalog.projects.filter((item) => item.id === 'prj_same_a' || item.id === 'prj_same_b' || item.id === 'prj_gamma' || item.id === 'prj_delta'),
      project('prj_multi', 'Multi Local', [
        location('loc_m1', 'local', 'C:\\Multi\\A', { role: 'primary' }),
        location('loc_m2', 'w-srv', 'C:\\Multi\\B', { role: 'deploy' }),
      ]),
    ];
    const groups = detectProjectDuplicates(projects, computers);
    expect(groups.some((group) => group.kind === 'alias-collision' && group.key === 'nome compartilhado')).toBe(true);
    expect(groups.some((group) => group.kind === 'same-path-different-computers' && group.key === 'C:\\Compartilhado')).toBe(true);
    expect(groups.some((group) => group.kind === 'multi-location-pending' && group.key === 'Multi Local')).toBe(true);
    // Arquivados e já unidos não entram na revisão.
    const archived = projects.map((item) => item.id === 'prj_same_b' ? { ...item, status: 'archived' as const } : item);
    expect(detectProjectDuplicates(archived, computers).some((group) => group.key === 'nome compartilhado')).toBe(false);
    const merged = projects.map((item) => item.id === 'prj_same_b' ? { ...item, status: 'archived' as const, mergedIntoId: 'prj_same_a' } : item);
    expect(detectProjectDuplicates(merged, computers).some((group) => group.key === 'nome compartilhado')).toBe(false);
  });

  it('junta a decisão humana mais recente a cada grupo', () => {
    const groups = detectProjectDuplicates(catalog.projects, computers);
    const target = groups.find((group) => group.kind === 'alias-collision');
    expect(target).toBeDefined();
    if (!target) return;
    const views = withDuplicateDecisions(groups, [
      { id: 'dd_1', groupKey: target.groupKey, kind: target.kind, key: target.key, projectIds: target.projectIds, decision: 'defer', decidedBy: 'Ana', decidedAt: 10 },
      { id: 'dd_2', groupKey: target.groupKey, kind: target.kind, key: target.key, projectIds: target.projectIds, decision: 'separate', decidedBy: 'Bia', decidedAt: 20 },
    ]);
    const view = views.find((group) => group.groupKey === target.groupKey);
    expect(view?.decision).toMatchObject({ decision: 'separate', decidedBy: 'Bia', decidedAt: 20 });
  });
});
