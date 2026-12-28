import { describe, expect, it } from 'vitest';
import { parseProjectIntegrationConfig, parseProjectIntegrationPilots, parseProjectIntegrationRoots } from './integration-config';

describe('parseProjectIntegrationConfig', () => {
  it('aceita somente pastas absolutas válidas vinculadas a um computador', () => {
    expect(parseProjectIntegrationRoots(JSON.stringify([
      { computer: 'PC-REMOTO', path: 'R:\\PROJETOS-REMOTOS' },
      { computer: 'PC-REMOTO', path: 'R:\\..\\outro' },
      { computer: '', path: 'C:\\Projeto' },
    ]))).toEqual([{ computer: 'PC-REMOTO', path: 'R:\\PROJETOS-REMOTOS' }]);
    expect(parseProjectIntegrationRoots('inválido')).toEqual([]);
  });
  it('fica desligada por padrão e não liga com valor falsos', () => {
    expect(parseProjectIntegrationConfig({})).toEqual({ enabled: false, pilots: [] });
    expect(parseProjectIntegrationConfig({ FX_PROJECT_CATALOG_ENABLED: '1', FX_PROJECT_INTEGRATION_ENABLED: '0' })).toEqual({ enabled: false, pilots: [] });
    expect(parseProjectIntegrationConfig({ FX_PROJECT_CATALOG_ENABLED: '1', FX_PROJECT_INTEGRATION_ENABLED: 'off' })).toEqual({ enabled: false, pilots: [] });
    expect(parseProjectIntegrationConfig({ FX_PROJECT_CATALOG_ENABLED: '1', FX_PROJECT_INTEGRATION_ENABLED: ' ' })).toEqual({ enabled: false, pilots: [] });
  });

  it('exige o catálogo ligado além da integração explícita', () => {
    expect(parseProjectIntegrationConfig({ FX_PROJECT_INTEGRATION_ENABLED: '1' })).toEqual({ enabled: false, pilots: [] });
    expect(parseProjectIntegrationConfig({ FX_PROJECT_CATALOG_ENABLED: '0', FX_PROJECT_INTEGRATION_ENABLED: '1' })).toEqual({ enabled: false, pilots: [] });
    expect(parseProjectIntegrationConfig({ FX_PROJECT_CATALOG_ENABLED: '1', FX_PROJECT_INTEGRATION_ENABLED: '1' })).toEqual({ enabled: true, pilots: [] });
    expect(parseProjectIntegrationConfig({ FX_PROJECT_CATALOG_ENABLED: 'true', FX_PROJECT_INTEGRATION_ENABLED: 'yes' })).toEqual({ enabled: true, pilots: [] });
  });

  it('aceita apenas pares explícitos e remove repetições', () => {
    expect(parseProjectIntegrationPilots('prj_a:loc_b,prj_a=loc_b;inválido prj_c:loc_d')).toEqual([
      { projectId: 'prj_a', locationId: 'loc_b' }, { projectId: 'prj_c', locationId: 'loc_d' },
    ]);
    expect(parseProjectIntegrationPilots('prj_a:*')).toEqual([]);
  });
});
