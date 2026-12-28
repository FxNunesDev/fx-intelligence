import { describe, expect, it } from 'vitest';
import {
  buildProjectIntegrationView,
  resolveProjectForForwarding,
  type ResolveProjectForwardingOptions,
} from './project-integration';
import type { CatalogComputer, ProjectCatalogFile, ProjectLocation, ProjectRecord } from './project-catalog';

const NOTE_PATH = 'C:\\Projetos\\portal_gestor';
const R_PATH = 'R:\\PROJETOS-REMOTOS\\portal_gestor';

function computer(patch: Partial<CatalogComputer> & { id: string }): CatalogComputer {
  return {
    hostname: patch.id === 'local' ? 'NOTEBOOK' : 'PC-REMOTO',
    label: patch.id === 'local' ? 'NOTEBOOK' : 'PC-REMOTO',
    aliases: [],
    kind: patch.id === 'local' ? 'local' : 'worker',
    directorId: patch.id,
    directorName: patch.id === 'local' ? 'ATLAS' : 'VEGA',
    updatedAt: 1,
    ...patch,
  };
}

function location(patch: Partial<ProjectLocation> & { id: string; computerId: string; path: string }): ProjectLocation {
  return {
    pathAliases: [],
    role: 'primary',
    authorized: false,
    origin: { kind: 'seed', at: 1 },
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

function project(patch: Partial<ProjectRecord> & { id: string; name: string; locations: ProjectLocation[] }): ProjectRecord {
  return {
    kind: 'project',
    aliases: [],
    status: 'active',
    statusChangedAt: 1,
    responsibleDirectorId: 'local',
    originComputerId: 'local',
    tags: [],
    origin: { kind: 'seed', at: 1 },
    lastConfirmedAt: 1_000,
    lastConfirmedBy: 'Revisor',
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  };
}

function fixture() {
  const computers = [computer({ id: 'local' }), computer({ id: 'w-win' })];
  const ant = project({
    id: 'prj_ant',
    name: 'Portal Gestor',
    aliases: ['portal_gestor'],
    locations: [
      location({ id: 'loc_note', computerId: 'local', path: NOTE_PATH, authorized: true, lastConfirmedAt: 1_000, lastConfirmedBy: 'Revisor' }),
      location({ id: 'loc_r', computerId: 'w-win', path: R_PATH, role: 'deploy', authorized: false, notes: 'R: pendente' }),
    ],
  });
  const inactive = project({
    id: 'prj_inactive', name: 'Projeto Inativo', status: 'inactive',
    locations: [location({ id: 'loc_inactive', computerId: 'local', path: 'C:\\Projetos\\Inativo', authorized: true, lastConfirmedAt: 1_000 })],
  });
  const amb1 = project({
    id: 'prj_amb1', name: 'Ambíguo A',
    locations: [location({ id: 'loc_amb1', computerId: 'local', path: 'C:\\Projetos\\Compartilhado', authorized: true, lastConfirmedAt: 1_000 })],
  });
  const amb2 = project({
    id: 'prj_amb2', name: 'Ambíguo B',
    locations: [location({ id: 'loc_amb2', computerId: 'local', path: 'C:\\Projetos\\Compartilhado', authorized: true, lastConfirmedAt: 1_000 })],
  });
  const multi = project({
    id: 'prj_multi', name: 'Dois Autorizados',
    locations: [
      location({ id: 'loc_m1', computerId: 'local', path: 'C:\\Projetos\\M1', authorized: true, lastConfirmedAt: 1_000 }),
      location({ id: 'loc_m2', computerId: 'local', path: 'C:\\Projetos\\M2', authorized: true, lastConfirmedAt: 1_000 }),
    ],
  });
  const remote = project({
    id: 'prj_remote', name: 'Projeto Remoto', responsibleDirectorId: 'w-win', originComputerId: 'w-win',
    locations: [location({ id: 'loc_remote', computerId: 'w-win', path: 'C:\\Remoto', authorized: true, lastConfirmedAt: 1_000 })],
  });
  const catalog: Pick<ProjectCatalogFile, 'computers' | 'projects'> = { computers, projects: [ant, inactive, amb1, amb2, multi, remote] };
  const base: ResolveProjectForwardingOptions = {
    catalog,
    directors: [{ id: 'local', name: 'ATLAS' }, { id: 'w-win', name: 'VEGA' }],
    workers: [{ id: 'w-win', name: 'PC-REMOTO', status: 'online' }],
    automationCounts: new Map([['prj_ant', 12]]),
  };
  return { base, catalog, ant, inactive, amb1, multi, remote };
}

describe('integração do catálogo de projetos — resolvedor puro', () => {
  it('resolve projeto ativo e local autorizado pelo projectId estável, com diretor responsável, computador e automações em leitura', () => {
    const { base } = fixture();
    const result = resolveProjectForForwarding(base, { projectId: 'prj_ant', directorId: 'local' });
    expect(result.status).toBe('resolved');
    if (result.status !== 'resolved') return;
    expect(result).toMatchObject({
      matchedBy: 'projectId', projectId: 'prj_ant', projectName: 'Portal Gestor',
      directorId: 'local', directorName: 'ATLAS',
      computerId: 'local', computerLabel: 'NOTEBOOK', locationId: 'loc_note', path: NOTE_PATH,
    });
    expect(result.project.automationCount).toBe(12);
    expect(result.project.authorizedLocations.map((item) => item.locationId)).toEqual(['loc_note']);
    expect(result.project.unauthorizedLocations.map((item) => item.locationId)).toEqual(['loc_r']);
    expect(result.project.responsibleDirectorId).toBe('local');
    expect(result.project.responsibleDirectorName).toBe('ATLAS');
  });

  it('bloqueia projeto inativo e projeto arquivado mesmo com local autorizado', () => {
    const { base, inactive } = fixture();
    const result = resolveProjectForForwarding(base, { projectId: inactive.id, directorId: 'local' });
    expect(result).toMatchObject({ status: 'blocked', reason: 'project-inactive' });
    if (result.status === 'blocked') {
      expect(result.project?.status).toBe('inactive');
      expect(result.project?.authorizedLocations).toHaveLength(1);
    }
    const archived = resolveProjectForForwarding({
      ...base,
      catalog: { ...base.catalog, projects: base.catalog.projects.map((item) => item.id === inactive.id ? { ...item, status: 'archived' as const } : item) },
    }, { projectId: inactive.id, directorId: 'local' });
    expect(archived).toMatchObject({ status: 'blocked', reason: 'project-archived' });
  });

  it('expõe caminho ambíguo com candidatos e nunca escolhe um projeto automaticamente', () => {
    const { base } = fixture();
    const result = resolveProjectForForwarding(base, { projectId: 'prj_amb1', directorId: 'local', pc: 'local', path: 'C:\\Projetos\\Compartilhado' });
    expect(result).toMatchObject({ status: 'ambiguous', reason: 'path-ambiguous' });
    if (result.status !== 'ambiguous') return;
    expect(result.candidates.map((candidate) => candidate.projectId).sort()).toEqual(['prj_amb1', 'prj_amb2']);
    expect(result.project?.projectId).toBe('prj_amb1');
  });

  it('mostra ambiguidade de local quando há mais de um local autorizado sem seletor e não escolhe nenhum', () => {
    const { base } = fixture();
    const result = resolveProjectForForwarding(base, { projectId: 'prj_multi', directorId: 'local' });
    expect(result).toMatchObject({ status: 'ambiguous', reason: 'location-ambiguous' });
    if (result.status === 'ambiguous') expect(result.candidates).toHaveLength(2);
  });

  it('bloqueia local R: pendente no PC-REMOTO online e não resolve R: por suposição', () => {
    const { base } = fixture();
    const remote = resolveProjectForForwarding(base, { projectId: 'prj_ant', directorId: 'local', pc: 'w-win', path: R_PATH });
    expect(remote).toMatchObject({ status: 'blocked', reason: 'location-unauthorized' });
    if (remote.status === 'blocked') {
      expect(remote.unauthorizedLocations?.map((item) => item.path)).toContain(R_PATH);
      expect(remote.details).toMatchObject({ locationId: 'loc_r', computerId: 'w-win', path: R_PATH });
    }
    const guessed = resolveProjectForForwarding(base, {
      projectId: 'prj_ant', directorId: 'local', pc: 'w-win', path: 'C:\\Projetos\\Remotos\\portal_gestor',
    });
    expect(guessed).toMatchObject({ status: 'blocked', reason: 'path-mismatch' });
    const root = resolveProjectForForwarding(base, { projectId: 'prj_ant', directorId: 'local', pc: 'w-win', path: 'R:\\' });
    expect(root).toMatchObject({ status: 'blocked', reason: 'path-invalid' });
  });

  it('distingue o mesmo caminho em computadores diferentes quando o PC é explícito', () => {
    const { base } = fixture();
    const catalog = {
      ...base.catalog,
      projects: [...base.catalog.projects, project({
        id: 'prj_other_pc', name: 'Outro computador',
        locations: [location({ id: 'loc_other_pc', computerId: 'local', path: R_PATH, authorized: true, lastConfirmedAt: 1_000 })],
      })],
    };
    const remote = resolveProjectForForwarding({ ...base, catalog }, { projectId: 'prj_ant', pc: 'PC-REMOTO', path: R_PATH });
    expect(remote).toMatchObject({ status: 'blocked', reason: 'location-unauthorized' });
    const local = resolveProjectForForwarding({ ...base, catalog }, { projectId: 'prj_other_pc', pc: 'NOTEBOOK', path: R_PATH });
    expect(local).toMatchObject({ status: 'resolved', computerId: 'local', locationId: 'loc_other_pc' });
    const unspecified = resolveProjectForForwarding({ ...base, catalog }, { projectId: 'prj_ant', path: R_PATH });
    expect(unspecified).toMatchObject({ status: 'ambiguous', reason: 'path-ambiguous' });
  });

  it('preserva espaços internos do caminho e rejeita caracteres de controle', () => {
    const { base } = fixture();
    const path = 'R:\\PYTHON  AUTOMACOES\\portal_gestor';
    const catalog = {
      ...base.catalog,
      projects: [...base.catalog.projects, project({
        id: 'prj_spaces', name: 'Espaços',
        locations: [location({ id: 'loc_spaces', computerId: 'w-win', path, authorized: true, lastConfirmedAt: 1_000 })],
      })],
    };
    expect(resolveProjectForForwarding({ ...base, catalog }, { projectId: 'prj_spaces', pc: 'PC-REMOTO', path }))
      .toMatchObject({ status: 'resolved', path });
    expect(resolveProjectForForwarding({ ...base, catalog }, { projectId: 'prj_spaces', pc: 'PC-REMOTO', path: 'R:\\PYTHON\n AUTOMACOES\\portal_gestor' }))
      .toMatchObject({ status: 'blocked', reason: 'path-invalid' });
  });

  it('valida PC-REMOTO online e offline para local remoto autorizado', () => {
    const { base, remote } = fixture();
    const online = resolveProjectForForwarding(base, { projectId: remote.id, directorId: 'w-win', pc: 'w-win', path: 'C:\\Remoto' });
    expect(online).toMatchObject({ status: 'resolved', projectId: remote.id, computerId: 'w-win', path: 'C:\\Remoto', directorName: 'VEGA' });

    const offline = resolveProjectForForwarding({
      ...base,
      workers: [{ id: 'w-win', name: 'PC-REMOTO', status: 'offline' }],
    }, { projectId: remote.id, directorId: 'w-win', pc: 'w-win', path: 'C:\\Remoto' });
    expect(offline).toMatchObject({ status: 'blocked', reason: 'computer-offline' });
    if (offline.status === 'blocked') expect(offline.details).toMatchObject({ computerId: 'w-win' });

    const noWorker = resolveProjectForForwarding({ ...base, workers: [] }, { projectId: remote.id, directorId: 'w-win', pc: 'w-win', path: 'C:\\Remoto' });
    expect(noWorker).toMatchObject({ status: 'blocked', reason: 'computer-offline' });
  });

  it('bloqueia diretor que não é o responsável e mantém o responsável visível', () => {
    const { base } = fixture();
    const result = resolveProjectForForwarding(base, { projectId: 'prj_ant', directorId: 'w-win' });
    expect(result).toMatchObject({ status: 'blocked', reason: 'director-mismatch' });
    if (result.status === 'blocked') {
      expect(result.project?.responsibleDirectorId).toBe('local');
      expect(result.project?.responsibleDirectorName).toBe('ATLAS');
    }
  });

  it('mostra locais pendentes na visão sem alterar o catálogo', () => {
    const { base, catalog, ant } = fixture();
    const before = JSON.stringify(catalog);
    const view = buildProjectIntegrationView(ant, catalog.computers, base.directors, base.automationCounts);
    expect(view).toMatchObject({
      projectId: 'prj_ant', projectName: 'Portal Gestor', responsibleDirectorName: 'ATLAS',
      automationCount: 12,
    });
    expect(view.locations.map((item) => ({ id: item.locationId, forwardable: item.forwardable }))).toEqual([
      { id: 'loc_note', forwardable: true },
      { id: 'loc_r', forwardable: false },
    ]);
    resolveProjectForForwarding(base, { projectId: 'prj_ant', directorId: 'local', pc: 'w-win', path: R_PATH });
    expect(JSON.stringify(catalog)).toBe(before);
  });
});
