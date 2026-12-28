import { describe, expect, it } from 'vitest';
import { permitsCatalogLocation } from './project-integration-scope';

describe('escopo de integração no painel', () => {
  it('mostra apenas o par de projeto e local ativo da lista', () => {
    const scope = { enabled: true, pilotScopeMode: 'allowlist' as const, pilots: [
      { projectId: 'prj_a', locationId: 'loc_a', active: true },
      { projectId: 'prj_b', locationId: 'loc_b', active: false },
    ] };
    expect(permitsCatalogLocation(scope, 'prj_a', 'loc_a')).toBe(true);
    expect(permitsCatalogLocation(scope, 'prj_a', 'loc_b')).toBe(false);
    expect(permitsCatalogLocation(scope, 'prj_b', 'loc_b')).toBe(false);
  });
  it('não libera sem escopo ou com integração desligada', () => {
    expect(permitsCatalogLocation({ enabled: true }, 'prj_a', 'loc_a')).toBe(false);
    expect(permitsCatalogLocation({ enabled: true, pilotScopeMode: 'allowlist', pilots: [] }, 'prj_a', 'loc_a')).toBe(false);
    expect(permitsCatalogLocation({ enabled: false, pilotScopeMode: 'all' }, 'prj_a', 'loc_a')).toBe(false);
  });
});
