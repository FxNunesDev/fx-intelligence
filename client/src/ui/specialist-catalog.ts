import { normalizeProjectKey, type SpecialistProfile } from '../../../shared/specialists';

export interface SpecialistCatalogLocation {
  id: string;
  computerId: string;
  path: string;
  authorized?: boolean;
  lastConfirmedAt?: number;
}

export interface SpecialistCatalogProject {
  id: string;
  name: string;
  status?: string;
  responsibleDirectorId?: string;
  locations?: SpecialistCatalogLocation[];
}

export function specialistCatalogTargets(projects: readonly SpecialistCatalogProject[]) {
  return projects.filter((project) => project.status === 'active').flatMap((project) =>
    (project.locations ?? []).filter((location) => location.authorized === true
      && typeof location.lastConfirmedAt === 'number' && location.lastConfirmedAt > 0)
      .map((location) => ({ project, location, key: `${project.id}:${location.id}` })));
}

export function specialistTargetAllowed(
  target: ReturnType<typeof specialistCatalogTargets>[number],
  profile: Pick<SpecialistProfile, 'allowedPcs' | 'allowedProjects'>,
  computerLabel: string,
): boolean {
  const pcs = profile.allowedPcs.map((pc) => pc.trim().toLowerCase());
  return (pcs.includes(target.location.computerId.toLowerCase()) || pcs.includes(computerLabel.toLowerCase()))
    && profile.allowedProjects.some((path) => normalizeProjectKey(path) === normalizeProjectKey(target.location.path));
}
