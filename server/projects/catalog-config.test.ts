import { describe, expect, it } from 'vitest';
import { parseProjectCatalogConfig } from './catalog-config';

describe('parseProjectCatalogConfig', () => {
  it('fica desligado por padrão e com valores falsos', () => {
    expect(parseProjectCatalogConfig({})).toEqual({ enabled: false });
    expect(parseProjectCatalogConfig({ FX_PROJECT_CATALOG_ENABLED: '0' })).toEqual({ enabled: false });
    expect(parseProjectCatalogConfig({ FX_PROJECT_CATALOG_ENABLED: 'off' })).toEqual({ enabled: false });
    expect(parseProjectCatalogConfig({ FX_PROJECT_CATALOG_ENABLED: ' ' })).toEqual({ enabled: false });
  });

  it('liga somente com valores positivos explícitos', () => {
    for (const value of ['1', 'true', 'TRUE', 'yes', 'sim', 'on']) {
      expect(parseProjectCatalogConfig({ FX_PROJECT_CATALOG_ENABLED: value }), value).toEqual({ enabled: true });
    }
  });
});
