// Integração do Cadastro Central de Projetos com Diretores e Especialistas.
// Funções puras: resolvem um encaminhamento pelo projectId estável, identificam diretor responsável,
// computador e local autorizado/confirmado, e devolvem ambiguidades e locais pendentes explicitamente.
// Nunca resolvem `R:` por suposição, nunca alteram o catálogo e nunca executam tarefas.
import {
  findMatchingComputers,
  projectPathKey,
  projectUnconfirmed,
  validateProjectPath,
  type CatalogComputer,
  type ProjectCatalogFile,
  type ProjectLocation,
  type ProjectRecord,
} from './project-catalog';

export const PROJECT_FORWARDING_REASONS = [
  'integration-disabled',
  'project-not-found',
  'project-inactive',
  'project-archived',
  'project-unconfirmed',
  'director-mismatch',
  'computer-not-found',
  'computer-offline',
  'location-not-found',
  'location-unauthorized',
  'location-unconfirmed',
  'location-computer-mismatch',
  'path-invalid',
  'path-mismatch',
  'pilot-not-enabled',
] as const;
export type ProjectForwardingReason = typeof PROJECT_FORWARDING_REASONS[number];

export const PROJECT_FORWARDING_AMBIGUITY_REASONS = ['computer-ambiguous', 'path-ambiguous', 'location-ambiguous'] as const;
export type ProjectForwardingAmbiguityReason = typeof PROJECT_FORWARDING_AMBIGUITY_REASONS[number];

export interface ProjectIntegrationDirectorRef {
  id?: string;
  pc?: string;
  name?: string;
}

export interface ProjectIntegrationWorkerRef {
  id: string;
  name?: string;
  status?: string;
}

/** Lote piloto: ativação gradual por projeto e local já autorizado/confirmado no catálogo. */
export interface ProjectIntegrationPilotScope {
  projectId: string;
  locationId: string;
}

export type ProjectIntegrationMode = 'catalog' | 'legacy';

export type ProjectForwardingClassification =
  | { mode: 'legacy'; message?: string }
  | {
      mode: 'catalog-required';
      projectId: string;
      locationId?: string;
      projectName: string;
      message: string;
      candidates?: ProjectForwardingCandidate[];
    };

export interface ProjectIntegrationLocation {
  locationId: string;
  computerId: string;
  computerLabel?: string;
  path: string;
  role: ProjectLocation['role'];
  authorized: boolean;
  confirmed: boolean;
  /** Só é verdadeiro com authorized=true E lastConfirmedAt > 0. */
  forwardable: boolean;
  lastConfirmedAt?: number;
  lastConfirmedBy?: string;
  notes?: string;
}

export interface ProjectIntegrationProjectView {
  projectId: string;
  projectName: string;
  kind: ProjectRecord['kind'];
  status: ProjectRecord['status'];
  confirmed: boolean;
  responsibleDirectorId?: string;
  responsibleDirectorName?: string;
  originComputerId: string;
  originComputerLabel?: string;
  locations: ProjectIntegrationLocation[];
  authorizedLocations: ProjectIntegrationLocation[];
  unauthorizedLocations: ProjectIntegrationLocation[];
  automationCount: number;
}

export interface ProjectForwardingInput {
  projectId: string;
  directorId?: string;
  computerId?: string;
  pc?: string;
  path?: string;
  locationId?: string;
}

export type ProjectForwardingCandidate = {
  projectId: string;
  projectName: string;
  locationId?: string;
  computerId?: string;
  computerLabel?: string;
  path?: string;
};

export interface ProjectForwardingResolved {
  status: 'resolved';
  matchedBy: 'projectId';
  integrationMode: 'catalog';
  projectId: string;
  projectName: string;
  directorId?: string;
  directorName?: string;
  computerId: string;
  computerLabel?: string;
  computerHostname?: string;
  computerOnline: true;
  locationId: string;
  path: string;
  location: ProjectIntegrationLocation;
  project: ProjectIntegrationProjectView;
}

export interface ProjectForwardingAmbiguous {
  status: 'ambiguous';
  reason: ProjectForwardingAmbiguityReason;
  message: string;
  candidates: ProjectForwardingCandidate[];
  project?: ProjectIntegrationProjectView;
  integrationMode?: ProjectIntegrationMode;
}

export interface ProjectForwardingBlocked {
  status: 'blocked';
  reason: ProjectForwardingReason;
  message: string;
  project?: ProjectIntegrationProjectView;
  unauthorizedLocations?: ProjectIntegrationLocation[];
  details?: Record<string, unknown>;
  integrationMode?: ProjectIntegrationMode;
}

export type ProjectForwardingResolution = ProjectForwardingResolved | ProjectForwardingAmbiguous | ProjectForwardingBlocked;

export interface ResolveProjectForwardingOptions {
  catalog: Pick<ProjectCatalogFile, 'computers' | 'projects'>;
  directors?: readonly ProjectIntegrationDirectorRef[];
  workers?: readonly ProjectIntegrationWorkerRef[];
  automationCounts?: ReadonlyMap<string, number>;
}

function clean(value: unknown, max = 2_000): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
}

function computerLabelOf(computers: readonly CatalogComputer[], computerId: string, fallbackName?: string): string | undefined {
  const computer = computers.find((item) => item.id === computerId);
  if (computer) return `${computer.label}${computer.hostname && computer.hostname !== computer.label ? ` (${computer.hostname})` : ''}`;
  return fallbackName || undefined;
}

function locationView(location: ProjectLocation, computers: readonly CatalogComputer[]): ProjectIntegrationLocation {
  const authorized = location.authorized === true;
  const confirmed = typeof location.lastConfirmedAt === 'number' && location.lastConfirmedAt > 0;
  return {
    locationId: location.id,
    computerId: location.computerId,
    ...(computerLabelOf(computers, location.computerId, location.computerName) ? { computerLabel: computerLabelOf(computers, location.computerId, location.computerName) } : {}),
    path: location.path,
    role: location.role,
    authorized,
    confirmed,
    forwardable: authorized && confirmed,
    ...(confirmed ? { lastConfirmedAt: location.lastConfirmedAt } : {}),
    ...(location.lastConfirmedBy ? { lastConfirmedBy: location.lastConfirmedBy } : {}),
    ...(location.notes ? { notes: location.notes } : {}),
  };
}

function resolveDirectorName(
  responsibleDirectorId: string | undefined,
  originComputer: CatalogComputer | undefined,
  directors: readonly ProjectIntegrationDirectorRef[] | undefined,
): string | undefined {
  if (responsibleDirectorId) {
    const key = responsibleDirectorId.trim().toLowerCase();
    const found = directors?.find((director) =>
      (director.id ?? '').trim().toLowerCase() === key || (director.pc ?? '').trim().toLowerCase() === key);
    if (found?.name) return clean(found.name, 120);
  }
  return originComputer?.directorName;
}

export function buildProjectIntegrationView(
  project: ProjectRecord,
  computers: readonly CatalogComputer[],
  directors?: readonly ProjectIntegrationDirectorRef[],
  automationCounts?: ReadonlyMap<string, number>,
): ProjectIntegrationProjectView {
  const originComputer = computers.find((item) => item.id === project.originComputerId);
  const responsibleDirectorId = project.responsibleDirectorId ?? originComputer?.directorId ?? project.originComputerId;
  const responsibleDirectorName = resolveDirectorName(responsibleDirectorId, originComputer, directors);
  const locations = project.locations.map((location) => locationView(location, computers));
  return {
    projectId: project.id,
    projectName: project.name,
    kind: project.kind,
    status: project.status,
    confirmed: !projectUnconfirmed(project),
    ...(responsibleDirectorId ? { responsibleDirectorId } : {}),
    ...(responsibleDirectorName ? { responsibleDirectorName } : {}),
    originComputerId: project.originComputerId,
    ...(computerLabelOf(computers, project.originComputerId) ? { originComputerLabel: computerLabelOf(computers, project.originComputerId) } : {}),
    locations,
    authorizedLocations: locations.filter((location) => location.forwardable),
    unauthorizedLocations: locations.filter((location) => !location.forwardable),
    automationCount: automationCounts?.get(project.id) ?? 0,
  };
}

function blocked(
  reason: ProjectForwardingReason,
  message: string,
  project?: ProjectIntegrationProjectView,
  details?: Record<string, unknown>,
): ProjectForwardingBlocked {
  return {
    status: 'blocked',
    reason,
    message,
    ...(project ? { project, unauthorizedLocations: project.unauthorizedLocations } : {}),
    ...(details && Object.keys(details).length ? { details } : {}),
  };
}

function candidateOfLocation(computers: readonly CatalogComputer[], project: ProjectRecord, location: ProjectLocation): ProjectForwardingCandidate {
  const computerLabel = computerLabelOf(computers, location.computerId, location.computerName);
  return {
    projectId: project.id,
    projectName: project.name,
    locationId: location.id,
    computerId: location.computerId,
    ...(computerLabel ? { computerLabel } : {}),
    path: location.path,
  };
}

function isWorkerOnline(computer: CatalogComputer, workers: readonly ProjectIntegrationWorkerRef[] | undefined): boolean {
  if (computer.kind === 'local' || computer.id === 'local') return true;
  const matches = (workers ?? []).filter((worker) => {
    const id = worker.id?.trim().toLowerCase();
    const name = worker.name?.trim().toLowerCase();
    return id === computer.id.toLowerCase()
      || (!!name && (name === computer.hostname.toLowerCase() || name === computer.label.toLowerCase()));
  });
  return matches.some((worker) => worker.status === 'online');
}

/**
 * Resolve um encaminhamento de Diretor/Especialista pelo `projectId` estável.
 * Retorna `resolved` somente quando o projeto está ativo/confirmado, o diretor solicitante é o
 * responsável, o computador está online e existe local autorizado E confirmado compatível.
 * `R:` nunca é expandido nem presumido: só casa com o caminho literal cadastrado.
 */
export function resolveProjectForForwarding(
  options: ResolveProjectForwardingOptions,
  input: ProjectForwardingInput,
): ProjectForwardingResolution {
  const projectId = clean(input?.projectId, 120);
  const catalog = options.catalog;
  const project = projectId ? catalog.projects.find((item) => item.id === projectId) : undefined;
  if (!project) {
    return blocked('project-not-found', projectId
      ? `Projeto não encontrado pelo projectId estável (${projectId}).`
      : 'projectId estável é obrigatório para o encaminhamento integrado.');
  }
  const view = buildProjectIntegrationView(project, catalog.computers, options.directors, options.automationCounts);
  if (project.status === 'archived') {
    return blocked('project-archived', `Projeto ${project.name} está arquivado e não aceita novos encaminhamentos.`, view);
  }
  if (project.status !== 'active') {
    return blocked('project-inactive', `Projeto ${project.name} está inativo e não aceita novos encaminhamentos.`, view);
  }
  if (projectUnconfirmed(project)) {
    return blocked('project-unconfirmed', `Projeto ${project.name} não foi confirmado por um humano.`, view);
  }

  const requestedDirector = clean(input.directorId, 120);
  const responsibleId = view.responsibleDirectorId;
  if (requestedDirector && (!responsibleId || requestedDirector.toLowerCase() !== responsibleId.toLowerCase())) {
    return blocked(
      'director-mismatch',
      `O diretor ${requestedDirector} não é o responsável pelo projeto ${project.name}.`,
      view,
      { expectedDirectorId: responsibleId ?? null, actualDirectorId: requestedDirector, expectedDirectorName: view.responsibleDirectorName ?? null },
    );
  }

  const requestedComputerRef = clean(input.computerId, 120) || clean(input.pc, 120);
  let scopedComputer: CatalogComputer | undefined;
  if (requestedComputerRef) {
    const matches = findMatchingComputers(catalog.computers, requestedComputerRef);
    if (!matches.length) {
      return blocked('computer-not-found', `Computador ${requestedComputerRef} não encontrado no catálogo.`, view, { computerRef: requestedComputerRef });
    }
    if (matches.length > 1) {
      return {
        status: 'ambiguous',
        reason: 'computer-ambiguous',
        message: `O computador ${requestedComputerRef} corresponde a mais de um cadastro; informe o computador exato.`,
        candidates: matches.map((computer) => ({ projectId: '', projectName: computer.label, computerId: computer.id })),
        project: view,
      };
    }
    scopedComputer = matches[0];
  }

  const locationId = clean(input.locationId, 120);
  let explicitLocation: ProjectLocation | undefined;
  if (locationId) {
    explicitLocation = project.locations.find((location) => location.id === locationId);
    if (!explicitLocation) {
      return blocked('location-not-found', `Local ${locationId} não pertence ao projeto ${project.name}.`, view, { locationId });
    }
    if (scopedComputer && explicitLocation.computerId !== scopedComputer.id) {
      return blocked(
        'location-computer-mismatch',
        `O local ${locationId} não pertence ao computador selecionado.`,
        view,
        { locationId, locationComputerId: explicitLocation.computerId, computerId: scopedComputer.id },
      );
    }
  }

  // Espaços internos fazem parte do nome; controles e comprimento são validados abaixo.
  const rawPath = typeof input.path === 'string' ? input.path.trim() : '';
  let matchedPathLocations: ProjectLocation[] | undefined;
  if (rawPath) {
    const valid = validateProjectPath(rawPath);
    if (!valid.ok) {
      return blocked('path-invalid', `Caminho inválido para encaminhamento: ${valid.reason}.`, view, { path: rawPath, pathReason: valid.reason });
    }
    const pathKey = projectPathKey(valid.path);
    const matches: Array<{ project: ProjectRecord; location: ProjectLocation }> = [];
    const seen = new Set<string>();
    for (const candidateProject of catalog.projects) {
      for (const location of candidateProject.locations) {
        // Letras de unidade pertencem ao computador. O mesmo R: em outro PC
        // não torna ambíguo um caminho quando o computador já foi informado.
        if (scopedComputer && location.computerId !== scopedComputer.id) continue;
        const exact = projectPathKey(location.path) === pathKey;
        const alias = location.pathAliases.some((item) => projectPathKey(item) === pathKey);
        if (!exact && !alias) continue;
        const key = `${candidateProject.id}:${location.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        matches.push({ project: candidateProject, location });
      }
    }
    if (matches.length > 1) {
      return {
        status: 'ambiguous',
        reason: 'path-ambiguous',
        message: `O caminho ${rawPath} corresponde a mais de um local; o encaminhamento não escolhe nenhum automaticamente.`,
        candidates: matches.map((match) => candidateOfLocation(catalog.computers, match.project, match.location)),
        project: view,
      };
    }
    if (!matches.length) {
      return blocked('path-mismatch', `O caminho ${rawPath} não corresponde a nenhum local cadastrado para o projeto ${project.name}.`, view, {
        path: rawPath,
        ...(scopedComputer ? { computerId: scopedComputer.id } : {}),
      });
    }
    const match = matches[0];
    if (match.project.id !== project.id) {
      return blocked('path-mismatch', `O caminho ${rawPath} pertence ao projeto ${match.project.name}, não a ${project.name}.`, view, {
        path: rawPath,
        candidate: candidateOfLocation(catalog.computers, match.project, match.location),
      });
    }
    matchedPathLocations = [match.location];
    if (explicitLocation && explicitLocation.id !== match.location.id) {
      return blocked('path-mismatch', `O caminho ${rawPath} não corresponde ao local informado (${locationId}).`, view, {
        path: rawPath, locationId, matchedLocationId: match.location.id,
      });
    }
  }

  let candidates: ProjectLocation[];
  if (explicitLocation) {
    candidates = [explicitLocation];
  } else if (matchedPathLocations) {
    candidates = matchedPathLocations;
  } else if (scopedComputer) {
    candidates = project.locations.filter((location) => location.computerId === scopedComputer.id);
  } else {
    candidates = [...project.locations];
  }

  if (!candidates.length) {
    return blocked('location-not-found', scopedComputer
      ? `O projeto ${project.name} não possui local cadastrado no computador ${scopedComputer.label}.`
      : `O projeto ${project.name} não possui locais cadastrados.`, view);
  }

  const eligible = candidates.filter((location) => location.authorized === true
    && typeof location.lastConfirmedAt === 'number' && location.lastConfirmedAt > 0);
  let chosen: ProjectLocation | undefined;
  if (candidates.length === 1) {
    chosen = candidates[0];
  } else if (eligible.length === 1) {
    // Um único local autorizado/confirmado entre locais pendentes: escolhe só o autorizado e
    // mantém os demais visíveis em unauthorizedLocations (ex.: Portal NOTEBOOK x R: pendente).
    chosen = eligible[0];
  } else if (eligible.length === 0) {
    return blocked('location-unauthorized', `Nenhum local autorizado e confirmado para ${project.name} na seleção informada.`, view);
  } else {
    return {
      status: 'ambiguous',
      reason: 'location-ambiguous',
      message: `O projeto ${project.name} possui mais de um local autorizado na seleção; informe computador, caminho ou localId.`,
      candidates: eligible.map((location) => candidateOfLocation(catalog.computers, project, location)),
      project: view,
    };
  }

  if (scopedComputer && chosen.computerId !== scopedComputer.id) {
    return blocked('location-computer-mismatch', `O local selecionado não pertence ao computador ${scopedComputer.label}.`, view, {
      locationId: chosen.id, locationComputerId: chosen.computerId, computerId: scopedComputer.id,
    });
  }
  if (explicitLocation && explicitLocation.id !== chosen.id) {
    return blocked('path-mismatch', 'O caminho informado não corresponde ao local selecionado.', view, {
      locationId, selectedLocationId: chosen.id,
    });
  }

  const computer = catalog.computers.find((item) => item.id === chosen.computerId);
  if (!computer && !scopedComputer) {
    return blocked('computer-not-found', `Computador do local ${chosen.path} não encontrado no catálogo.`, view, { computerId: chosen.computerId });
  }
  const chosenComputer = computer ?? scopedComputer!;
  if (!isWorkerOnline(chosenComputer, options.workers)) {
    return blocked('computer-offline', `O computador ${chosenComputer.label} está offline; o encaminhamento foi bloqueado.`, view, {
      computerId: chosenComputer.id, computerLabel: chosenComputer.label,
    });
  }

  const chosenView = view.locations.find((location) => location.locationId === chosen.id)!;
  if (!chosenView.authorized) {
    return blocked('location-unauthorized', `O local ${chosen.path} não está autorizado; o encaminhamento integrado foi bloqueado.`, view, {
      locationId: chosen.id, computerId: chosen.computerId, path: chosen.path,
    });
  }
  if (!chosenView.confirmed) {
    return blocked('location-unconfirmed', `O local ${chosen.path} não foi confirmado por um humano; o encaminhamento integrado foi bloqueado.`, view, {
      locationId: chosen.id, computerId: chosen.computerId, path: chosen.path,
    });
  }

  return {
    status: 'resolved',
    matchedBy: 'projectId',
    integrationMode: 'catalog',
    projectId: project.id,
    projectName: project.name,
    ...(view.responsibleDirectorId ? { directorId: view.responsibleDirectorId } : {}),
    ...(view.responsibleDirectorName ? { directorName: view.responsibleDirectorName } : {}),
    computerId: chosenComputer.id,
    computerLabel: chosenComputer.label,
    computerHostname: chosenComputer.hostname,
    computerOnline: true,
    locationId: chosen.id,
    path: chosen.path,
    location: chosenView,
    project: view,
  };
}

/** Mapeia a resolução para o status HTTP de um encaminhamento bloqueado/ambíguo. */
export function projectForwardingErrorStatus(resolution: ProjectForwardingResolution): number {
  if (resolution.status === 'resolved') return 200;
  if (resolution.status === 'ambiguous') return 409;
  switch (resolution.reason) {
    case 'project-not-found':
    case 'computer-not-found':
    case 'location-not-found':
      return 404;
    case 'location-unauthorized':
    case 'location-unconfirmed':
    case 'location-computer-mismatch':
    case 'director-mismatch':
    case 'path-invalid':
    case 'path-mismatch':
      return 403;
    case 'integration-disabled':
      return 503;
    default:
      return 409;
  }
}
