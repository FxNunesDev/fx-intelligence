import { describe, expect, it } from 'vitest';
import type { DuplicateGroupView, ProjectRecord } from './project-catalog';
import { buildProjectReviewQueue, duplicateReviewHints } from './project-review';

function project(id: string, overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id, name: id, kind: 'project', status: 'inactive', statusChangedAt: 1,
    originComputerId: 'local', locations: [], aliases: [], tags: [],
    origin: { kind: 'manual', at: 1 }, createdAt: 1, updatedAt: 1, ...overrides,
  };
}
function group(key: string, ids: string[], decision?: 'separate' | 'defer'): DuplicateGroupView {
  return {
    groupKey: key, kind: 'alias-collision', key, message: '', entries: [], projectIds: ids,
    ...(decision ? { decision: { id: key, groupKey: key, kind: 'alias-collision', key,
      projectIds: ids, decision, decidedAt: 1, decidedBy: 'operator' } } : {}),
  };
}
describe('fila de revisão', () => {
  it('explica relações de caminho sem presumir identidade entre computadores', () => {
    const base = group('test', ['a', 'b']);
    base.kind = 'multi-location-pending';
    base.entries = [
      { projectId: 'a', projectName: 'A', status: 'inactive', computerId: 'pc1', path: 'C:/app' },
      { projectId: 'b', projectName: 'B', status: 'inactive', computerId: 'pc1', path: 'C:/app/sub' },
      { projectId: 'c', projectName: 'C', status: 'inactive', computerId: 'pc2', path: 'C:/app' },
    ];
    expect(duplicateReviewHints(base)).toEqual(['nested-paths', 'different-computers']);
    base.entries = [base.entries[0], { ...base.entries[1], path: 'C:/application' }];
    expect(duplicateReviewHints(base)).toEqual(['compare-records']);
  });
  it('prioriza ativos e mantém decisões separadas e adiadas distintas', () => {
    const projects = [project('a'), project('b', { status: 'active' }), project('c', { status: 'archived' })];
    const queue = buildProjectReviewQueue(projects, [group('resolved', ['a', 'b'], 'separate'), group('later', ['a', 'b'], 'defer')]);
    expect(queue.map((item) => item.projectId)).toEqual(['b', 'a']);
    expect(queue[0].duplicateGroupKeys).toEqual(['later']);
    expect(queue[0].reasons).toEqual(['project-unconfirmed', 'duplicate']);
  });
  it('omite projetos confirmados sem pendências e identifica locais não autorizados', () => {
    const location = { id: 'loc', computerId: 'local', path: 'C:\\work', pathAliases: [], role: 'primary' as const,
      authorized: false, origin: { kind: 'manual' as const, at: 1 }, createdAt: 1, updatedAt: 1 };
    const queue = buildProjectReviewQueue([
      project('done', { lastConfirmedAt: 1 }),
      project('pending', { lastConfirmedAt: 1, locations: [location] }),
    ], []);
    expect(queue).toMatchObject([{ projectId: 'pending', reasons: ['location-unconfirmed'], pendingLocationIds: ['loc'] }]);
  });
});
