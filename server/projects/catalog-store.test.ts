import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { ProjectCatalogError, ProjectCatalogStore } from './catalog-store';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function setup() {
  const tmp = tempDir('fx-project-catalog-store-');
  cleanups.push(tmp.cleanup);
  let now = 1_790_000_000_000;
  let n = 0;
  const file = join(tmp.dir, 'project-catalog.json');
  const store = new ProjectCatalogStore(file, { now: () => ++now, uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}` });
  store.ensureComputer({ id: 'local', hostname: 'NOTEBOOK', label: 'NOTEBOOK', aliases: ['NOTEBOOK'], kind: 'local', directorId: 'local', directorName: 'ATLAS' });
  store.ensureComputer({ id: 'w-srv', hostname: 'SERVIDOR', label: 'SRV', aliases: ['SRV'], kind: 'worker', directorId: 'w-srv', directorName: 'ORION' });
  return { tmp, file, store };
}

describe('ProjectCatalogStore', () => {
  it('separa local com auditoria sem ativar o novo projeto ou alterar os demais locais', () => {
    const { file, store } = setup();
    const original = store.createProject({ name: 'Monitor', locations: [
      { computerId: 'w-srv', path: 'C:\\Monitor' },
      { computerId: 'local', path: 'R:\\Monitor', role: 'deploy' },
    ] });
    const sourceLocation = original.locations[0];
    const moved = original.locations[1];
    store.confirmProject(original.id, 'Ana');
    store.confirmLocation(original.id, sourceLocation.id, 'Ana');
    store.setProjectStatus(original.id, 'active', 'Ana');
    store.confirmLocation(original.id, moved.id, 'Ana');
    expect(() => store.splitLocation(original.id, moved.id, { name: 'Monitor local', actor: 'Ana' })).toThrow();
    const result = store.splitLocation(original.id, moved.id, { name: 'Monitor local', actor: 'Ana', confirmSplit: true });
    expect(result.source).toMatchObject({ id: original.id, status: 'active' });
    expect(result.source.locations).toHaveLength(1);
    expect(result.source.locations[0]).toMatchObject({ id: sourceLocation.id, authorized: true, role: 'primary' });
    expect(result.project).toMatchObject({ status: 'inactive', originComputerId: 'local' });
    expect(result.project.locations[0]).toMatchObject({ id: moved.id, authorized: false, role: 'primary' });
    expect(result.project.locations[0].lastConfirmedAt).toBeUndefined();
    expect(result.project.lastConfirmedAt).toBeUndefined();
    const reloaded = new ProjectCatalogStore(file);
    expect(reloaded.listAudit(original.id)).toContainEqual(expect.objectContaining({
      action: 'split', actor: 'Ana', locationId: moved.id, targetProjectId: result.project.id,
    }));
    expect(reloaded.getProject(result.project.id)).toEqual(result.project);
  });

  it('não remove o último local autorizado de projeto ativo e desfaz a tentativa', () => {
    const { store } = setup();
    const p = store.createProject({ name: 'Ativo', locations: [
      { computerId: 'local', path: 'C:\\Ativo' }, { computerId: 'w-srv', path: 'C:\\Outro' },
    ] });
    store.confirmProject(p.id, 'Ana');
    store.confirmLocation(p.id, p.locations[0].id, 'Ana');
    store.setProjectStatus(p.id, 'active', 'Ana');
    const before = store.exportFile();
    expect(() => store.splitLocation(p.id, p.locations[0].id, { name: 'Separado', actor: 'Ana', confirmSplit: true })).toThrow();
    expect(store.exportFile()).toEqual(before);
  });

  it('cria registro independente somente em revisão e com auditoria explícita', () => {
    const { store } = setup();
    expect(() => store.createDraftProject({ name: 'FX-ROTINA', computerId: 'local', path: 'R:\\FX-ROTINA', actor: 'Ana' })).toThrow();
    const p = store.createDraftProject({ name: 'FX-ROTINA', computerId: 'local', path: 'R:\\FX-ROTINA', actor: 'Ana', confirmCreate: true });
    expect(p).toMatchObject({ status: 'inactive' });
    expect(p.locations[0]).toMatchObject({ authorized: false, path: 'R:\\FX-ROTINA' });
    expect(store.listAudit(p.id)[0]).toMatchObject({ action: 'create', actor: 'Ana' });
    expect(() => store.createDraftProject({ name: 'Duplicado', computerId: 'local', path: 'R:\\FX-ROTINA', actor: 'Ana', confirmCreate: true })).toThrow();
  });
  it('gera ID estável prj_<uuid>, local loc_<uuid>, importa inativo e não autorizado por padrão e persiste atômico', () => {
    const { tmp, file, store } = setup();
    const created = store.createProject({
      name: 'Projeto Alpha',
      aliases: ['alpha', 'Alpha'],
      locations: [{ computerId: 'local', path: 'C:/Projetos/Alpha/' }],
    });
    expect(created.id).toMatch(/^prj_[A-Za-z0-9-]{8,}$/);
    expect(created.id).toContain('00000000-0000-4000-8000-000000000001');
    expect(created.status).toBe('inactive');
    expect(created.lastConfirmedAt).toBeUndefined();
    expect(created.aliases).toEqual(['alpha']);
    expect(created.locations).toHaveLength(1);
    expect(created.locations[0]).toMatchObject({ computerId: 'local', path: 'C:\\Projetos\\Alpha', authorized: false, role: 'primary' });
    expect(created.locations[0].id).toMatch(/^loc_[A-Za-z0-9-]{8,}$/);
    expect(created.responsibleDirectorId).toBe('local');
    expect(created.originComputerId).toBe('local');

    expect(existsSync(file)).toBe(true);
    expect(readdirSync(tmp.dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as { version: number; generatedAt?: number; computers: unknown[]; projects: Array<{ id: string }> };
    expect(parsed.version).toBe(1);
    expect(parsed.projects[0].id).toBe(created.id);

    const reloaded = new ProjectCatalogStore(file);
    expect(reloaded.getProject(created.id)).toEqual(created);
    expect(reloaded.listProjects()).toHaveLength(1);
    expect(reloaded.listComputers().map((item) => item.id).sort()).toEqual(['local', 'w-srv']);
  });

  it('impede local duplicado no mesmo computador mesmo com caixa/barra diferente, mas permite o mesmo caminho em outro PC', () => {
    const { store } = setup();
    store.createProject({ name: 'Alpha', locations: [{ computerId: 'local', path: 'C:\\Projetos\\Alpha' }] });
    expect(() => store.createProject({ name: 'Outro', locations: [{ computerId: 'local', path: 'c:/projetos/alpha/' }] })).toThrowError(ProjectCatalogError);
    try {
      store.createProject({ name: 'Outro', locations: [{ computerId: 'local', path: 'c:/projetos/alpha/' }] });
    } catch (error) {
      expect((error as ProjectCatalogError).status).toBe(409);
    }
    const otherPc = store.createProject({ name: 'Alpha no SRV', locations: [{ computerId: 'w-srv', path: 'C:\\Projetos\\Alpha' }] });
    expect(otherPc.locations[0].computerId).toBe('w-srv');
    expect(store.findByLocation('local', 'c:\\projetos\\alpha\\')).toMatchObject({ project: { name: 'Alpha' } });
  });

  it('rejeita caminhos inválidos, computador inexistente, raiz e projeto sem locais', () => {
    const { store } = setup();
    for (const path of ['C:\\', 'C:\\a\\..\\b', '\\\\servidor\\share', 'relativo', '']) {
      expect(() => store.createProject({ name: 'X', locations: [{ computerId: 'local', path }] }), path).toThrowError(ProjectCatalogError);
    }
    expect(() => store.createProject({ name: 'X', locations: [{ computerId: 'nao-existe', path: 'C:\\X' }] })).toThrowError(/Computador não encontrado/);
    expect(() => store.createProject({ name: 'X', locations: [] })).toThrowError(/ao menos um local/);
    expect(() => store.createProject({ name: '', locations: [{ computerId: 'local', path: 'C:\\X' }] })).toThrowError(/nome/);
  });

  it('normaliza papéis, aliases, tags, knowledge e evita código repetido e múltiplos primários', () => {
    const { store } = setup();
    const created = store.createProject({
      name: 'Multi',
      code: 'MUL',
      kind: 'tooling',
      aliases: ['Multi', 'multi', ' OUTRO '],
      tags: ['Tooling', 'tooling', 'fx'],
      knowledge: { aliases: ['Multi', 'multi'], scopeProjectNames: [], noteFolders: ['Pasta/Notas'] },
      locations: [
        { computerId: 'local', path: 'C:\\Multi' },
        { computerId: 'local', path: 'C:\\Multi\\Sub', role: 'secondary' },
      ],
    });
    expect(created).toMatchObject({ code: 'MUL', kind: 'tooling' });
    expect(created.aliases).toEqual(['Multi', 'OUTRO']);
    expect(created.tags).toEqual(['Tooling', 'fx']);
    expect(created.knowledge).toEqual({ aliases: ['Multi'], scopeProjectNames: [], noteFolders: ['Pasta/Notas'] });
    expect(created.locations.map((location) => location.role)).toEqual(['primary', 'secondary']);
    expect(() => store.createProject({ name: 'Outro', code: 'mul', locations: [{ computerId: 'local', path: 'C:\\Outro' }] })).toThrowError(/Código/);
    expect(() => store.createProject({
      name: 'Dois primários',
      locations: [
        { computerId: 'local', path: 'C:\\P1', role: 'primary' },
        { computerId: 'local', path: 'C:\\P2', role: 'primary' },
      ],
    })).toThrowError(/primário/);
    expect(() => store.createProject({ name: 'Pai inexistente', parentProjectId: 'prj_nao_existe_123', locations: [{ computerId: 'local', path: 'C:\\Filho' }] })).toThrowError(/Projeto-pai/);
  });

  it('carrega arquivo corrompido sem derrubar e tolera campos desconhecidos', () => {
    const { tmp, file } = setup();
    writeFileSync(file, '{não é json', 'utf8');
    expect(() => new ProjectCatalogStore(file)).not.toThrow();
    expect(new ProjectCatalogStore(file).listProjects()).toEqual([]);

    const validFile = join(tmp.dir, 'valid.json');
    writeFileSync(validFile, JSON.stringify({
      version: 1,
      updatedAt: 123,
      futureField: true,
      computers: [{ id: 'local', hostname: 'NOTEBOOK', label: 'NOTEBOOK', aliases: ['local'], kind: 'local', updatedAt: 1, extra: 'ignorado' }],
      projects: [
        {
          id: 'prj_00000000-0000-4000-8000-000000000001',
          name: 'Carregado',
          kind: 'project',
          aliases: ['carregado'],
          status: 'inactive',
          originComputerId: 'local',
          locations: [{ id: 'loc_00000000-0000-4000-8000-000000000002', computerId: 'local', path: 'C:\\Carregado', role: 'primary', authorized: false, createdAt: 1, updatedAt: 1 }],
          createdAt: 1,
          updatedAt: 1,
          extra: 'ignorado',
        },
        { id: 'ruim', name: 'ID inválido', locations: [] },
      ],
    }), 'utf8');
    const loaded = new ProjectCatalogStore(validFile);
    expect(loaded.listProjects()).toHaveLength(1);
    expect(loaded.getProject('prj_00000000-0000-4000-8000-000000000001')).toMatchObject({
      name: 'Carregado', status: 'inactive', originComputerId: 'local',
    });
    expect(loaded.listProjects()[0]).not.toHaveProperty('extra');
  });
});

describe('ProjectCatalogStore — edição, confirmação, status, duplicidades e rollback', () => {
  it('exige actor e registra edição e confirmação com quem e quando', () => {
    const { file, store } = setup();
    const created = store.createProject({ name: 'Alpha', aliases: ['a'], locations: [{ computerId: 'local', path: 'C:\\Alpha' }] });
    expect(() => store.editProject(created.id, { name: 'Sem ator' }, '')).toThrowError(/actor/);
    const edited = store.editProject(created.id, {
      name: 'Alpha Editado',
      code: 'ALP',
      aliases: ['Alpha Editado', 'alpha antigo'],
      tags: ['financeiro'],
      notes: 'nota editada',
      responsibleDirectorId: 'w-srv',
    }, 'Ana');
    expect(edited).toMatchObject({ name: 'Alpha Editado', code: 'ALP', aliases: ['Alpha Editado', 'alpha antigo'], tags: ['financeiro'], notes: 'nota editada', responsibleDirectorId: 'w-srv' });
    expect(edited.lastConfirmedAt).toBeUndefined();
    const confirmed = store.confirmProject(created.id, 'Ana');
    expect(confirmed.lastConfirmedBy).toBe('Ana');
    expect(confirmed.lastConfirmedAt).toBeGreaterThan(0);
    const audit = store.listAudit(created.id);
    expect(audit.some((entry) => entry.action === 'edit' && entry.actor === 'Ana')).toBe(true);
    expect(audit[0]).toMatchObject({ action: 'confirm', actor: 'Ana', projectId: created.id });
    const reloaded = new ProjectCatalogStore(file);
    expect(reloaded.getProject(created.id)).toMatchObject({ name: 'Alpha Editado', lastConfirmedBy: 'Ana' });
    expect(reloaded.listAudit(created.id).some((entry) => entry.action === 'edit')).toBe(true);
  });

  it('confirma local individualmente, só ativa após projeto + local confirmado, e permite desativar/arquivar/reativar', () => {
    const { store } = setup();
    const project = store.createProject({ name: 'Estado', locations: [{ computerId: 'local', path: 'C:\\Estado' }] });
    expect(() => store.setProjectStatus(project.id, 'active', 'Ana')).toThrowError(/confirme/i);
    expect(() => store.confirmProject(project.id, '')).toThrowError(/actor/);
    store.confirmProject(project.id, 'Ana');
    expect(() => store.setProjectStatus(project.id, 'active', 'Ana')).toThrowError(/local autorizado/i);
    const withLocation = store.confirmLocation(project.id, project.locations[0].id, 'Bia');
    expect(withLocation.locations[0]).toMatchObject({ authorized: true, lastConfirmedBy: 'Bia' });
    expect(withLocation.locations[0].lastConfirmedAt).toBeGreaterThan(0);
    const active = store.setProjectStatus(project.id, 'active', 'Ana', 'Liberado para uso');
    expect(active).toMatchObject({ status: 'active', statusReason: 'Liberado para uso', lastConfirmedBy: 'Ana' });
    const inactive = store.setProjectStatus(project.id, 'inactive', 'Ana');
    expect(inactive.status).toBe('inactive');
    const archived = store.setProjectStatus(project.id, 'archived', 'Ana', 'Fora de uso');
    expect(archived.status).toBe('archived');
    const restored = store.setProjectStatus(project.id, 'active', 'Bia', 'Rollback de arquivamento');
    expect(restored.status).toBe('active');
    const actions = store.listAudit(project.id).map((entry) => entry.action);
    expect(actions.filter((action) => action === 'status').length).toBeGreaterThanOrEqual(4);
    expect(store.listAudit(project.id).some((entry) => entry.action === 'location-confirm' && entry.actor === 'Bia')).toBe(true);
  });

  it('edita local validando caminho, papel e duplicidade por computador (mesmo caminho em PCs diferentes é permitido)', () => {
    const { store } = setup();
    const p1 = store.createProject({ name: 'P1', locations: [{ computerId: 'local', path: 'C:\\P1' }] });
    const p2 = store.createProject({
      name: 'P2',
      locations: [
        { computerId: 'local', path: 'C:\\P2', role: 'primary' },
        { computerId: 'local', path: 'C:\\P2\\Sub', role: 'secondary' },
      ],
    });
    expect(() => store.editLocation(p1.id, p1.locations[0].id, { path: 'C:\\' }, 'Ana')).toThrowError(/inválido/i);
    expect(() => store.editLocation(p1.id, p1.locations[0].id, { path: 'C:\\P2' }, 'Ana')).toThrowError(/já pertence/i);
    expect(() => store.editLocation(p1.id, p1.locations[0].id, { role: 'secondary' }, 'Ana')).toThrowError(/local primário/i);
    expect(store.editLocation(p2.id, p2.locations[1].id, { role: 'primary' }, 'Ana').locations.map((l) => l.role)).toEqual(['secondary', 'primary']);
    const edited = store.editLocation(p1.id, p1.locations[0].id, {
      path: 'c:/P1/Renomeado/',
      pathAliases: ['R:\\P1', 'C:\\P1\\Renomeado'],
      notes: 'local ajustado',
      authorized: false,
    }, 'Ana');
    expect(edited.locations[0]).toMatchObject({ path: 'C:\\P1\\Renomeado', pathAliases: ['R:\\P1'], notes: 'local ajustado', authorized: false });
    // Mesmo caminho em outro PC é permitido.
    const otherPc = store.createProject({ name: 'Outro PC', locations: [{ computerId: 'w-srv', path: 'C:\\P2' }] });
    expect(otherPc.locations[0].path).toBe('C:\\P2');
    const editedCross = store.editLocation(otherPc.id, otherPc.locations[0].id, { path: 'C:\\P1\\Renomeado' }, 'Ana');
    expect(editedCross.locations[0].path).toBe('C:\\P1\\Renomeado');
    expect(store.listAudit(p1.id).some((entry) => entry.action === 'location-edit' && entry.locationId === p1.locations[0].id)).toBe(true);
  });

  it('revisa duplicidades com decisão explícita e só une manualmente com confirmação; persiste decisão e auditoria', () => {
    const { file, store } = setup();
    const a = store.createProject({ name: 'Duplicado A', aliases: ['alias-compartilhado'], locations: [{ computerId: 'local', path: 'C:\\Dup' }] });
    const b = store.createProject({ name: 'Duplicado B', aliases: ['alias-compartilhado'], locations: [{ computerId: 'w-srv', path: 'C:\\Dup' }] });
    const groups = store.listDuplicateGroups();
    const aliasGroup = groups.find((group) => group.kind === 'alias-collision' && group.key === 'alias-compartilhado');
    expect(aliasGroup).toBeDefined();
    if (!aliasGroup) return;
    expect(groups.some((group) => group.kind === 'same-path-different-computers' && group.key === 'C:\\Dup')).toBe(true);
    const separated = store.decideDuplicate({ groupKey: aliasGroup.groupKey, decision: 'separate', actor: 'Ana', note: 'São distintos' });
    expect(separated.decision).toMatchObject({ decision: 'separate', decidedBy: 'Ana', projectIds: [a.id, b.id].sort() });
    expect(store.listDuplicateGroups().find((group) => group.groupKey === aliasGroup.groupKey)?.decision).toMatchObject({ decision: 'separate', decidedBy: 'Ana' });
    const deferred = store.decideDuplicate({ groupKey: aliasGroup.groupKey, decision: 'defer', actor: 'Bia', note: 'Aguardar confirmação' });
    expect(deferred.decision).toMatchObject({ decision: 'defer', decidedBy: 'Bia' });
    expect(() => store.decideDuplicate({ groupKey: aliasGroup.groupKey, decision: 'merge', actor: 'Bia', sourceProjectId: b.id, targetProjectId: a.id })).toThrowError(/Confirme explicitamente/);
    expect(() => store.decideDuplicate({ groupKey: aliasGroup.groupKey, decision: 'merge', actor: 'Bia', sourceProjectId: a.id, targetProjectId: a.id, confirmMerge: true })).toThrowError(/diferentes/);
    const merged = store.decideDuplicate({
      groupKey: aliasGroup.groupKey, decision: 'merge', actor: 'Bia', note: 'União manual revisada',
      sourceProjectId: b.id, targetProjectId: a.id, confirmMerge: true,
    });
    expect(merged.decision).toMatchObject({ decision: 'merge', decidedBy: 'Bia', sourceProjectId: b.id, targetProjectId: a.id, mergedIntoProjectId: a.id });
    expect(merged.project).toMatchObject({ id: a.id });
    expect(merged.project?.locations).toHaveLength(2);
    const source = store.getProject(b.id);
    expect(source).toMatchObject({ status: 'archived', mergedIntoId: a.id });
    expect(source?.locations).toEqual([]);
    const target = store.getProject(a.id);
    expect(target?.aliases).toEqual(expect.arrayContaining(['Duplicado B', 'alias-compartilhado']));
    expect(target?.locations.map((location) => location.computerId).sort()).toEqual(['local', 'w-srv']);
    // A união preserva apenas o local primário do destino; o primário trazido da origem vira secundário.
    expect(target?.locations.filter((location) => location.role === 'primary')).toHaveLength(1);
    expect(target?.locations.find((location) => location.computerId === 'local')?.role).toBe('primary');
    expect(target?.locations.find((location) => location.computerId === 'w-srv')?.role).toBe('secondary');
    expect(store.listAudit(b.id).find((entry) => entry.action === 'merge')?.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({ field: expect.stringContaining(':role'), from: 'primary', to: 'secondary' }),
    ]));
    expect(store.listDuplicateGroups().some((group) => group.projectIds.includes(b.id))).toBe(false);
    expect(() => store.editProject(b.id, { name: 'Não pode' }, 'Ana')).toThrowError(/unido manualmente/);
    expect(() => store.setProjectStatus(b.id, 'active', 'Ana')).toThrowError(/unido manualmente/);
    expect(store.listAudit(b.id).some((entry) => entry.action === 'merge' && entry.actor === 'Bia')).toBe(true);
    expect(store.listAudit(a.id).some((entry) => entry.action === 'duplicate-decision' && entry.actor === 'Bia')).toBe(true);
    const reloaded = new ProjectCatalogStore(file);
    expect(reloaded.getProject(b.id)).toMatchObject({ status: 'archived', mergedIntoId: a.id, locations: [] });
    expect(reloaded.exportFile().duplicateDecisions?.some((decision) => decision.groupKey === aliasGroup.groupKey && decision.decision === 'merge')).toBe(true);
  });

  it('invalida confirmação/autorização ao mudar caminho ou computador, reavalia estado ativo e exige nova confirmação explícita', () => {
    const { file, store } = setup();
    const project = store.createProject({ name: 'Protegido', locations: [{ computerId: 'local', path: 'C:\\Protegido' }] });
    store.confirmProject(project.id, 'Ana');
    store.confirmLocation(project.id, project.locations[0].id, 'Bia');
    store.setProjectStatus(project.id, 'active', 'Ana');
    // PATCH authorized:true nunca substitui a confirmação explícita.
    expect(() => store.editLocation(project.id, project.locations[0].id, { authorized: true }, 'Ana')).toThrowError(/confirmação explícita/i);
    // Alterar o caminho do único local autorizado invalida confirmação/autorização e desativa o projeto.
    const moved = store.editLocation(project.id, project.locations[0].id, { path: 'C:\\Protegido\\Novo' }, 'Ana');
    expect(moved.status).toBe('inactive');
    expect(moved.locations[0]).toMatchObject({ path: 'C:\\Protegido\\Novo', authorized: false });
    expect(moved.locations[0].lastConfirmedAt).toBeUndefined();
    expect(moved.locations[0].lastConfirmedBy).toBeUndefined();
    expect(moved.statusReason).toMatch(/perdeu o último local/i);
    const audit = store.listAudit(project.id);
    expect(audit.some((entry) => entry.action === 'location-edit' && entry.changes?.some((change) => change.field === 'authorized' && change.to === 'false'))).toBe(true);
    expect(audit.some((entry) => entry.action === 'location-edit' && entry.changes?.some((change) => change.field === 'lastConfirmedBy' && change.from === 'Bia'))).toBe(true);
    expect(audit.some((entry) => entry.action === 'status' && entry.changes?.some((change) => change.from === 'active' && change.to === 'inactive'))).toBe(true);
    // Reautorizar exige confirmação explícita do local; reativar passa a funcionar depois.
    expect(() => store.setProjectStatus(project.id, 'active', 'Ana')).toThrowError(/confirme o projeto e ao menos um local autorizado/i);
    const reconfirmed = store.confirmLocation(project.id, project.locations[0].id, 'Carla');
    expect(reconfirmed.locations[0]).toMatchObject({ authorized: true, lastConfirmedBy: 'Carla' });
    expect(store.setProjectStatus(project.id, 'active', 'Ana').status).toBe('active');
    // Alterar o computador do local também invalida e desativa se for o último local autorizado.
    const movedPc = store.editLocation(project.id, project.locations[0].id, { computerId: 'w-srv' }, 'Ana');
    expect(movedPc.status).toBe('inactive');
    expect(movedPc.locations[0]).toMatchObject({ computerId: 'w-srv', computerName: 'SERVIDOR', authorized: false });
    expect(movedPc.locations[0].lastConfirmedAt).toBeUndefined();
    // Revogar autorização via PATCH:false também invalida confirmação e reavalia estado.
    store.confirmLocation(project.id, project.locations[0].id, 'Carla');
    store.setProjectStatus(project.id, 'active', 'Ana');
    const revoked = store.editLocation(project.id, project.locations[0].id, { authorized: false }, 'Ana');
    expect(revoked.status).toBe('inactive');
    expect(revoked.locations[0]).toMatchObject({ authorized: false });
    expect(revoked.locations[0].lastConfirmedAt).toBeUndefined();
    expect(revoked.locations[0].lastConfirmedBy).toBeUndefined();
    const reloaded = new ProjectCatalogStore(file);
    expect(reloaded.getProject(project.id)).toMatchObject({ status: 'inactive' });
    expect(reloaded.getProject(project.id)?.locations[0]).toMatchObject({ computerId: 'w-srv', authorized: false });
    expect(reloaded.listAudit(project.id).length).toBeGreaterThanOrEqual(6);
  });

  it('mantém estado em memória se a gravação falhar (rollback atômico)', () => {
    const { tmp } = setup();
    const file = join(tmp.dir, 'rollback.json');
    const broken = new ProjectCatalogStore(file);
    broken.ensureComputer({ id: 'local', hostname: 'NOTEBOOK', label: 'NOTEBOOK', aliases: ['local'], kind: 'local' });
    const p = broken.createProject({ name: 'Antes', locations: [{ computerId: 'local', path: 'C:\\Antes' }] });
    // Troca o arquivo de destino por um diretório para forçar falha real na gravação/rename.
    rmSync(file, { force: true });
    mkdirSync(file, { recursive: true });
    expect(() => broken.editProject(p.id, { name: 'Depois' }, 'Ana')).toThrowError(/gravar/i);
    expect(broken.getProject(p.id)?.name).toBe('Antes');
    expect(broken.listAudit(p.id)).toEqual([]);
    expect(() => broken.confirmProject(p.id, 'Ana')).toThrowError(/gravar/i);
    expect(broken.getProject(p.id)?.lastConfirmedAt).toBeUndefined();
    expect(broken.listAudit(p.id)).toEqual([]);
    // Validação inválida também não altera o estado.
    expect(() => broken.editLocation(p.id, p.locations[0].id, { path: 'C:\\' }, 'Ana')).toThrowError();
    expect(broken.getProject(p.id)?.locations[0].path).toBe('C:\\Antes');
  });
});
