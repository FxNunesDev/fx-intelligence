import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../../shared/i18n';
import type { CatalogComputer, DuplicateGroupView, ProjectRecord } from '../../../shared/project-catalog';
import {
  DEFAULT_PROJECT_QUERY,
  assertActor,
  buildCatalogQueryUrl,
  buildDecisionPayload,
  buildLocationEditPayload,
  buildProjectEditPayload,
  canActivateProject,
  computerLabel,
  directorDisplay,
  duplicateKindLabel,
  duplicatePendingCount,
  formatDateTime,
  locationSummary,
  parseAliasList,
  parseLineList,
  projectEditForm,
  projectIndicators,
  statusLabel,
} from './projects-model';

afterEach(() => setLocale('pt-BR'));

const computers: CatalogComputer[] = [
  { id: 'local', hostname: 'NOTEBOOK', label: 'NOTEBOOK', aliases: ['NOTEBOOK'], kind: 'local', directorId: 'local', directorName: 'ATLAS', updatedAt: 1 },
  { id: 'w-srv', hostname: 'SERVIDOR', label: 'SRV', aliases: ['SRV'], kind: 'worker', directorId: 'w-srv', directorName: 'ORION', updatedAt: 1 },
];

function project(extra: Partial<ProjectRecord> = {}): ProjectRecord {
  const now = 1_790_000_000_000;
  return {
    id: 'prj_00000000-0000-4000-8000-000000000001',
    name: 'Projeto Teste',
    kind: 'project',
    aliases: ['teste', 'Projeto Teste'],
    status: 'inactive',
    statusChangedAt: now,
    originComputerId: 'local',
    locations: [{
      id: 'loc_00000000-0000-4000-8000-000000000002', computerId: 'local', computerName: 'NOTEBOOK', path: 'C:\\Teste',
      pathAliases: [], role: 'primary', authorized: false, origin: { kind: 'seed', at: now }, createdAt: now, updatedAt: now,
    }],
    tags: ['financeiro'], origin: { kind: 'seed', at: now }, createdAt: now, updatedAt: now,
    ...extra,
  };
}

describe('painel PROJETOS — consulta e formulários puros', () => {
  it('monta URL de busca/filtros com parâmetros válidos e padrões', () => {
    expect(buildCatalogQueryUrl(DEFAULT_PROJECT_QUERY)).toBe('/api/project-catalog?sort=name&limit=200&offset=0');
    const url = buildCatalogQueryUrl({
      ...DEFAULT_PROJECT_QUERY,
      q: '  Portal  ', status: 'inactive', kind: 'tooling', computer: 'SRV', director: 'ORION',
      hasAutomation: true, hasKnowledge: true, unconfirmed: true, authorized: true,
      sort: 'updated', limit: 50, offset: 10,
    });
    expect(url).toContain('q=Portal');
    expect(url).toContain('status=inactive');
    expect(url).toContain('kind=tooling');
    expect(url).toContain('computer=SRV');
    expect(url).toContain('director=ORION');
    expect(url).toContain('hasAutomation=1');
    expect(url).toContain('hasKnowledge=1');
    expect(url).toContain('unconfirmed=1');
    expect(url).toContain('authorized=1');
    expect(url).toContain('sort=updated');
    expect(url).toContain('limit=50');
    expect(url).toContain('offset=10');
  });

  it('lê aliases/tags e caminhos, remove vazios/duplicados e exige operador', () => {
    expect(parseAliasList(' alpha, Alpha\nbeta; gama ')).toEqual(['alpha', 'beta', 'gama']);
    expect(parseLineList('R:\\A\nR:\\B\nr:\\a\n')).toEqual(['R:\\A', 'R:\\B']);
    expect(() => assertActor('  ')).toThrowError(/operador/);
    expect(assertActor(' Ana ')).toBe('Ana');
  });

  it('monta payload de edição do projeto validando nome e operador', () => {
    const form = projectEditForm(project());
    expect(form).toMatchObject({ name: 'Projeto Teste', aliases: 'teste\nProjeto Teste', responsibleDirectorId: '' });
    expect(() => buildProjectEditPayload({ ...form, name: '   ' }, 'Ana')).toThrowError(/nome/);
    expect(() => buildProjectEditPayload(form, '')).toThrowError(/operador/);
    const payload = buildProjectEditPayload({
      ...form, name: '  Novo Nome ', code: ' ', aliases: 'a, b', tags: 'financeiro, novo', notes: ' obs ',
      responsibleDirectorId: '', originComputerId: 'local', parentProjectId: '',
    }, ' Ana ');
    expect(payload).toEqual({
      actor: 'Ana', name: 'Novo Nome', code: null, kind: 'project', aliases: ['a', 'b'], tags: ['financeiro', 'novo'],
      notes: 'obs', responsibleDirectorId: null, originComputerId: 'local', parentProjectId: null,
    });
  });

  it('monta payload de local e decisão de duplicidade com validações', () => {
    expect(buildLocationEditPayload({ computerId: ' local ', path: ' C:\\Novo ', pathAliases: 'R:\\A\nR:\\A', role: 'primary', notes: ' n ' }, 'Ana')).toEqual({
      actor: 'Ana', computerId: 'local', path: 'C:\\Novo', pathAliases: ['R:\\A'], role: 'primary', notes: 'n',
    });
    expect(() => buildLocationEditPayload({ computerId: '', path: 'C:\\Novo', pathAliases: '', role: 'primary', notes: '' }, 'Ana')).toThrowError(/computador/);
    expect(() => buildLocationEditPayload({ computerId: 'local', path: ' ', pathAliases: '', role: 'primary', notes: '' }, 'Ana')).toThrowError(/caminho/);
    expect(buildDecisionPayload('grp', 'separate', 'Ana', { note: ' ok ' })).toEqual({ actor: 'Ana', groupKey: 'grp', decision: 'separate', note: 'ok' });
    expect(() => buildDecisionPayload('grp', 'merge', 'Ana', { sourceProjectId: 'a', targetProjectId: 'b' })).toThrowError(/Confirme/);
    expect(() => buildDecisionPayload('grp', 'merge', 'Ana', { sourceProjectId: 'a', targetProjectId: 'a', confirmMerge: true })).toThrowError(/diferentes/);
    expect(buildDecisionPayload('grp', 'merge', 'Ana', { sourceProjectId: 'a', targetProjectId: 'b', confirmMerge: true })).toMatchObject({
      actor: 'Ana', groupKey: 'grp', decision: 'merge', sourceProjectId: 'a', targetProjectId: 'b', confirmMerge: true,
    });
  });

  it('formata rótulos/indicadores e regra de ativação', () => {
    expect(statusLabel('active')).toBe('Ativo');
    expect(duplicateKindLabel('same-path-different-computers')).toContain('PCs diferentes');
    expect(formatDateTime(undefined)).toBe('—');
    expect(directorDisplay('w-srv', computers)).toBe('ORION · SRV');
    expect(computerLabel('w-srv', computers)).toBe('SRV (SERVIDOR)');
    const now = 1_790_000_000_000;
    const draft = project();
    expect(canActivateProject(draft)).toBe(false);
    expect(locationSummary(draft)).toContain('0 autorizado');
    const confirmed = project({
      lastConfirmedAt: now,
      locations: [{ ...draft.locations[0], authorized: true, lastConfirmedAt: now, lastConfirmedBy: 'Ana' }],
    });
    expect(canActivateProject(confirmed)).toBe(true);
    expect(canActivateProject({ ...confirmed, mergedIntoId: 'prj_outro_123' })).toBe(false);
    const groups: DuplicateGroupView[] = [
      { groupKey: 'g1', kind: 'alias-collision', key: 'a', message: 'm', entries: [], projectIds: ['p1', 'p2'] },
      { groupKey: 'g2', kind: 'alias-collision', key: 'b', message: 'm', entries: [], projectIds: ['p1', 'p2'], decision: { id: 'd', groupKey: 'g2', kind: 'alias-collision', key: 'b', projectIds: ['p1', 'p2'], decision: 'separate', decidedBy: 'Ana', decidedAt: now } },
      { groupKey: 'g3', kind: 'alias-collision', key: 'c', message: 'm', entries: [], projectIds: ['p1', 'p2'], decision: { id: 'd', groupKey: 'g3', kind: 'alias-collision', key: 'c', projectIds: ['p1', 'p2'], decision: 'defer', decidedBy: 'Ana', decidedAt: now } },
    ];
    expect(duplicatePendingCount(groups)).toBe(2);
    expect(projectIndicators({ active: 1, inactive: 2, archived: 3, unconfirmed: 4 }, groups).map((item) => item.value)).toEqual([1, 2, 3, 4, 2]);
  });

  it('traduz rótulos do painel em inglês', () => {
    setLocale('en');
    expect(statusLabel('inactive')).toBe('Inactive');
    expect(formatDateTime(0)).toBe('—');
  });
});
