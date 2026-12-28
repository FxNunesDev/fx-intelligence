// Escopo publicado pelo servidor para a integração gradual do catálogo.
export interface ProjectIntegrationScopeStatus {
  enabled?: boolean;
  pilotScopeMode?: 'all' | 'allowlist';
  pilots?: Array<{ projectId: string; locationId: string; active?: boolean }>;
}

export function permitsCatalogLocation(status: ProjectIntegrationScopeStatus, projectId: string, locationId: string): boolean {
  if (!status.enabled) return false;
  if (status.pilotScopeMode === 'all') return true;
  return status.pilotScopeMode === 'allowlist' && (status.pilots ?? []).some((pilot) =>
    pilot.active === true && pilot.projectId === projectId && pilot.locationId === locationId);
}
