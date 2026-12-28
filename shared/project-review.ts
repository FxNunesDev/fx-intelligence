import type { DuplicateGroupView, ProjectRecord } from './project-catalog';
import { pathKeyWithin, projectPathKey } from './project-catalog';

export type ProjectReviewReason = 'project-unconfirmed' | 'location-unconfirmed' | 'duplicate';
export interface ProjectReviewItem {
  projectId: string;
  name: string;
  status: ProjectRecord['status'];
  origin: ProjectRecord['origin']['kind'];
  responsibleDirectorId?: string;
  locations: Array<{ id: string; computerId: string; path: string; authorized: boolean; confirmed: boolean }>;
  reasons: ProjectReviewReason[];
  pendingLocationIds: string[];
  duplicateGroupKeys: string[];
}

export type DuplicateReviewHint = 'nested-paths' | 'different-computers' | 'same-path' | 'alias-collision' | 'compare-records';

/** Evidências estruturais para revisão humana. Caminhos iguais em PCs distintos não provam identidade. */
export function duplicateReviewHints(group: DuplicateGroupView): DuplicateReviewHint[] {
  const hints = new Set<DuplicateReviewHint>();
  if (group.kind === 'alias-collision') hints.add('alias-collision');
  for (let i = 0; i < group.entries.length; i++) {
    const a = group.entries[i];
    for (const b of group.entries.slice(i + 1)) {
      if (a.computerId && b.computerId && a.computerId !== b.computerId) {
        hints.add('different-computers');
        continue;
      }
      if (!a.computerId || !b.computerId || !a.path || !b.path) continue;
      const x = projectPathKey(a.path);
      const y = projectPathKey(b.path);
      if (x === y && x) hints.add('same-path');
      else if (pathKeyWithin(x, y) || pathKeyWithin(y, x)) hints.add('nested-paths');
    }
  }
  if (!hints.size) hints.add('compare-records');
  return [...hints];
}

/** Somente uma visão de revisão. Nenhuma decisão ou autorização é inferida. */
export function buildProjectReviewQueue(
  projects: readonly ProjectRecord[],
  groups: readonly DuplicateGroupView[],
): ProjectReviewItem[] {
  const pendingGroups = groups.filter((group) => !group.decision || group.decision.decision === 'defer');
  return projects.filter((project) => project.status !== 'archived' && !project.mergedIntoId).flatMap((project) => {
    const pendingLocationIds = project.locations.filter((location) => !location.authorized || !location.lastConfirmedAt).map((location) => location.id);
    const duplicateGroupKeys = pendingGroups.filter((group) => group.projectIds.includes(project.id)).map((group) => group.groupKey);
    const reasons: ProjectReviewReason[] = [];
    if (!project.lastConfirmedAt) reasons.push('project-unconfirmed');
    if (pendingLocationIds.length) reasons.push('location-unconfirmed');
    if (duplicateGroupKeys.length) reasons.push('duplicate');
    return reasons.length ? [{
      projectId: project.id, name: project.name, status: project.status, origin: project.origin.kind,
      ...(project.responsibleDirectorId ? { responsibleDirectorId: project.responsibleDirectorId } : {}),
      locations: project.locations.map((location) => ({
        id: location.id, computerId: location.computerId, path: location.path,
        authorized: location.authorized, confirmed: !!location.lastConfirmedAt,
      })),
      reasons, pendingLocationIds, duplicateGroupKeys,
    }] : [];
  }).sort((a, b) => Number(b.status === 'active') - Number(a.status === 'active')
    || b.reasons.length - a.reasons.length || a.name.localeCompare(b.name, 'pt-BR') || a.projectId.localeCompare(b.projectId));
}
