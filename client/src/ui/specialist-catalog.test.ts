import { describe, expect, it } from 'vitest';
import { specialistCatalogTargets, specialistTargetAllowed } from './specialist-catalog';

describe('catálogo transversal de especialistas', () => {
  it('inclui locais confirmados de qualquer projeto ativo, sem liberar locais pendentes', () => {
    const targets = specialistCatalogTargets([
      { id: 'a', name: 'A', status: 'active', locations: [
        { id: '1', computerId: 'local', path: 'C:\\A', authorized: true, lastConfirmedAt: 1 },
        { id: '2', computerId: 'win', path: 'R:\\A', authorized: false, lastConfirmedAt: 1 },
      ] },
      { id: 'b', name: 'B', status: 'active', locations: [{ id: '3', computerId: 'win', path: 'R:\\B', authorized: true, lastConfirmedAt: 2 }] },
      { id: 'c', name: 'C', status: 'inactive', locations: [{ id: '4', computerId: 'local', path: 'C:\\C', authorized: true, lastConfirmedAt: 1 }] },
    ]);
    expect(targets.map((target) => target.key)).toEqual(['a:1', 'b:3']);
    expect(specialistTargetAllowed(targets[1], { allowedPcs: ['win'], allowedProjects: ['R:\\B'] }, 'WIN')).toBe(true);
    expect(specialistTargetAllowed(targets[1], { allowedPcs: ['local'], allowedProjects: ['R:\\B'] }, 'WIN')).toBe(false);
  });
});
