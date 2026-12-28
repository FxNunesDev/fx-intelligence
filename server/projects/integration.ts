// Serviço da integração do Cadastro Central de Projetos com Diretores, Especialistas e SL REUNIÃO.
// A resolução pura fica em shared/project-integration.ts; aqui ficam a leitura do store vivo,
// o status e o bloqueio por feature flag (FX_PROJECT_INTEGRATION_ENABLED=0 por padrão).
import {
  buildProjectIntegrationView,
  projectForwardingErrorStatus,
  resolveProjectForForwarding,
  type ProjectForwardingClassification,
  type ProjectForwardingInput,
  type ProjectForwardingResolution,
  type ProjectIntegrationDirectorRef,
  type ProjectIntegrationPilotScope,
  type ProjectIntegrationWorkerRef,
} from '../../shared/project-integration';
import { findMatchingComputers, linkAutomationTasks, pathKeyWithin, projectPathKey, validateProjectPath, type CatalogAutomationInput, type CatalogComputer, type ProjectCatalogFile, type ProjectRecord } from '../../shared/project-catalog';
import { tr } from '../../shared/i18n';
import type { ProjectCatalogStore } from './catalog-store';

export type {
  ProjectForwardingInput,
  ProjectForwardingResolution,
  ProjectForwardingResolved,
  ProjectForwardingBlocked,
  ProjectForwardingAmbiguous,
  ProjectForwardingClassification,
  ProjectIntegrationMode,
  ProjectIntegrationPilotScope,
} from '../../shared/project-integration';
export { projectForwardingErrorStatus };

export type ProjectForwardingResolver = (input: ProjectForwardingInput) => ProjectForwardingResolution;
export type ProjectForwardingClassifier = (input: { pc?: string; path?: string }) => ProjectForwardingClassification;

export interface ProjectIntegrationServiceOptions {
  enabled: boolean;
  /** Allowlist do lote piloto (projeto + local autorizado). Ausente = todos os projetos ativos (compatibilidade); [] = nenhum. */
  pilots?: readonly ProjectIntegrationPilotScope[];
  /** Pastas autorizadas por computador. Só locais confirmados do catálogo entram no escopo. */
  roots?: ReadonlyArray<{ computer: string; path: string }>;
  store?: ProjectCatalogStore;
  /** Catálogo vivo opcional (computadores com rótulos/diretores e projetos). */
  catalog?: () => Pick<ProjectCatalogFile, 'computers' | 'projects'> | undefined;
  computers?: () => CatalogComputer[];
  directors?: { list(): readonly ProjectIntegrationDirectorRef[] } | readonly ProjectIntegrationDirectorRef[];
  workers?: { list(): readonly ProjectIntegrationWorkerRef[] } | readonly ProjectIntegrationWorkerRef[];
  automationTasks?: () => ReadonlyArray<Partial<CatalogAutomationInput> & Pick<CatalogAutomationInput, 'computerId'>>;
}

function listOf<T>(source: { list(): readonly T[] } | readonly T[] | undefined): readonly T[] {
  if (!source) return [];
  return Array.isArray(source) ? source : (source as { list(): readonly T[] }).list();
}

function blockedDisabled(message: string): ProjectForwardingResolution {
  return { status: 'blocked', reason: 'integration-disabled', message };
}

export class ProjectIntegrationService {
  readonly enabled: boolean;

  constructor(private readonly options: ProjectIntegrationServiceOptions) {
    this.enabled = options.enabled;
  }

  private catalog(): Pick<ProjectCatalogFile, 'computers' | 'projects'> | undefined {
    const live = this.options.catalog?.();
    if (live) return live;
    const store = this.options.store;
    if (!store) return undefined;
    const computers = this.options.computers ? this.options.computers() : store.listComputers();
    return { computers, projects: store.listProjects() };
  }

  private scopes(catalog: Pick<ProjectCatalogFile, 'computers' | 'projects'> | undefined): readonly ProjectIntegrationPilotScope[] | undefined {
    if (this.options.pilots === undefined && !this.options.roots?.length) return undefined;
    const scopes = [...(this.options.pilots ?? [])];
    if (!catalog) return scopes;
    for (const root of this.options.roots ?? []) {
      const matches = findMatchingComputers(catalog.computers, root.computer);
      const parent = validateProjectPath(root.path);
      if (matches.length !== 1 || !parent.ok) continue;
      for (const project of catalog.projects) {
        if (project.status !== 'active' || !project.lastConfirmedAt) continue;
        for (const location of project.locations) {
          const path = validateProjectPath(location.path);
          if (location.computerId !== matches[0].id || !location.authorized || !location.lastConfirmedAt ||
              !path.ok || !pathKeyWithin(path.key, parent.key)) continue;
          if (!scopes.some((scope) => scope.projectId === project.id && scope.locationId === location.id)) {
            scopes.push({ projectId: project.id, locationId: location.id });
          }
        }
      }
    }
    return scopes;
  }

  status(): {
    enabled: boolean;
    catalog: boolean;
    projects: number;
    activeProjects: number;
    computers: number;
    directors: number;
    workersOnline: number;
    automationLinks: number;
    pilotScopeMode: 'all' | 'allowlist';
    pilots: Array<{
      projectId: string;
      locationId: string;
      projectName?: string;
      computerId?: string;
      path?: string;
      active: boolean;
    }>;
  } {
    if (!this.enabled) {
      return {
        enabled: false, catalog: false, projects: 0, activeProjects: 0, computers: 0, directors: 0, workersOnline: 0,
        automationLinks: 0, pilotScopeMode: 'allowlist', pilots: [],
      };
    }
    const catalog = this.catalog();
    const directors = listOf(this.options.directors);
    const workers = listOf(this.options.workers);
    let automationLinks = 0;
    if (catalog && this.options.automationTasks) {
      const links = linkAutomationTasks(catalog, this.options.automationTasks() as readonly CatalogAutomationInput[]);
      automationLinks = [...links.counts.values()].reduce((sum, value) => sum + value, 0);
    }
    const pilots = (this.scopes(catalog) ?? []).map((scope) => {
      const project = catalog?.projects.find((item) => item.id === scope.projectId);
      const location = project?.locations.find((item) => item.id === scope.locationId);
      return {
        projectId: scope.projectId,
        locationId: scope.locationId,
        ...(project ? { projectName: project.name } : {}),
        ...(location ? { computerId: location.computerId, path: location.path } : {}),
        active: project?.status === 'active' && location?.authorized === true
          && typeof location.lastConfirmedAt === 'number' && location.lastConfirmedAt > 0,
      };
    });
    return {
      enabled: this.enabled,
      catalog: !!catalog,
      projects: catalog?.projects.length ?? 0,
      activeProjects: catalog?.projects.filter((project) => project.status === 'active').length ?? 0,
      computers: catalog?.computers.length ?? 0,
      directors: directors.length,
      workersOnline: workers.filter((worker) => worker.status === 'online').length,
      automationLinks,
      pilotScopeMode: this.scopes(catalog) === undefined ? 'all' : 'allowlist',
      pilots,
    };
  }

  resolveForwarding(input: ProjectForwardingInput): ProjectForwardingResolution {
    if (!this.enabled) {
      return blockedDisabled('Integração do catálogo de projetos desligada (FX_PROJECT_INTEGRATION_ENABLED=0).');
    }
    const catalog = this.catalog();
    if (!catalog) {
      return blockedDisabled('Catálogo de projetos indisponível (FX_PROJECT_CATALOG_ENABLED=0 ou não configurado).');
    }
    const directors = listOf(this.options.directors);
    const workers = listOf(this.options.workers);
    let automationCounts: ReadonlyMap<string, number> | undefined;
    if (this.options.automationTasks) {
      automationCounts = linkAutomationTasks(catalog, this.options.automationTasks() as readonly CatalogAutomationInput[]).counts;
    }
    const pilots = this.scopes(catalog);
    if (pilots !== undefined) {
      const projectId = typeof input.projectId === 'string' ? input.projectId.trim() : '';
      const project = catalog.projects.find((item) => item.id === projectId);
      if (project) {
        const scopes = pilots.filter((scope) => scope.projectId === project.id);
        if (!scopes.length) {
          const view = buildProjectIntegrationView(project, catalog.computers, directors, automationCounts);
          return {
            status: 'blocked',
            reason: 'pilot-not-enabled',
            integrationMode: 'legacy',
            message: tr('Projeto {0} não está no lote piloto de integração; use o fluxo legado sem projectId.', [project.name]),
            project: view,
            unauthorizedLocations: view.unauthorizedLocations,
            details: { projectId: project.id, pilotScopeMode: 'allowlist', pilots: [...pilots] },
          };
        }
      }
    }
    const resolution = resolveProjectForForwarding({ catalog, directors, workers, ...(automationCounts ? { automationCounts } : {}) }, input);
    if (resolution.status === 'resolved' && pilots !== undefined) {
      const allowed = pilots.some((scope) => scope.projectId === resolution.projectId && scope.locationId === resolution.locationId);
      if (!allowed) {
        return {
          status: 'blocked',
          reason: 'pilot-not-enabled',
          integrationMode: 'catalog',
          message: tr('O local {0} não está liberado no lote piloto de integração.', [resolution.path]),
          project: resolution.project,
          unauthorizedLocations: resolution.project.unauthorizedLocations,
          details: { projectId: resolution.projectId, locationId: resolution.locationId, path: resolution.path, pilots: [...pilots] },
        };
      }
    }
    return resolution;
  }

  /**
   * Classifica um encaminhamento sem projectId: projetos/locais do lote piloto exigem o fluxo
   * integrado (projectId); os demais projetos continuam pelo fluxo legado.
   */
  classifyForwarding(input: { pc?: string; path?: string }): ProjectForwardingClassification {
    if (!this.enabled) return { mode: 'legacy' };
    const catalog = this.catalog();
    if (!catalog) return { mode: 'legacy' };
    const rawPath = typeof input.path === 'string' ? input.path.trim() : '';
    if (!rawPath) return { mode: 'legacy' };
    const pathKey = projectPathKey(rawPath);
    if (!pathKey) return { mode: 'legacy' };
    let scopedComputerId: string | undefined;
    const pcRef = typeof input.pc === 'string' ? input.pc.trim() : '';
    if (pcRef) {
      const matches = findMatchingComputers(catalog.computers, pcRef);
      if (matches.length === 1) scopedComputerId = matches[0].id;
    }
    const pilots = this.scopes(catalog);
    const pilotProjectIds = pilots === undefined ? undefined : new Set(pilots.map((scope) => scope.projectId));
    const candidates: Array<{ project: ProjectRecord; location: (typeof catalog.projects)[number]['locations'][number] }> = [];
    for (const project of catalog.projects) {
      if (pilotProjectIds && !pilotProjectIds.has(project.id)) continue;
      for (const location of project.locations) {
        if (scopedComputerId && location.computerId !== scopedComputerId) continue;
        const matches = projectPathKey(location.path) === pathKey
          || location.pathAliases.some((alias) => projectPathKey(alias) === pathKey);
        if (matches) candidates.push({ project, location });
      }
    }
    if (!candidates.length) return { mode: 'legacy' };
    if (candidates.length > 1) {
      return {
        mode: 'catalog-required',
        projectId: candidates[0].project.id,
        locationId: candidates[0].location.id,
        projectName: candidates[0].project.name,
        message: tr('O caminho {0} é ambíguo no catálogo; informe o projectId estável do projeto do lote piloto.', [rawPath]),
        candidates: candidates.map(({ project, location }) => ({
          projectId: project.id, projectName: project.name, locationId: location.id,
          computerId: location.computerId, path: location.path,
        })),
      };
    }
    const match = candidates[0];
    return {
      mode: 'catalog-required',
      projectId: match.project.id,
      locationId: match.location.id,
      projectName: match.project.name,
      message: tr('O projeto {0} está no lote piloto de integração; use o fluxo do catálogo com o projectId estável (o fluxo legado não pode ser usado para esse projeto).', [match.project.name]),
    };
  }

  /** Pré-visualização para a UI: projeto + locais autorizados/pendentes, sem executar nada. */
  previewProject(projectId: string): {
    enabled: boolean;
    project?: ReturnType<typeof buildProjectIntegrationView>;
    resolution?: ProjectForwardingResolution;
  } {
    if (!this.enabled) return { enabled: false };
    const catalog = this.catalog();
    if (!catalog) return { enabled: false };
    const project = catalog.projects.find((item: ProjectRecord) => item.id === projectId.trim());
    if (!project) return { enabled: true, resolution: this.resolveForwarding({ projectId }) };
    const directors = listOf(this.options.directors);
    return {
      enabled: true,
      project: buildProjectIntegrationView(project, catalog.computers, directors),
      resolution: this.resolveForwarding({ projectId }),
    };
  }
}

export function createProjectForwardingResolver(service: ProjectIntegrationService): ProjectForwardingResolver {
  return (input) => service.resolveForwarding(input);
}

export function createProjectForwardingClassifier(service: ProjectIntegrationService): ProjectForwardingClassifier {
  return (input) => service.classifyForwarding(input);
}
