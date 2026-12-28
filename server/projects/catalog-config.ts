// Feature flag do Cadastro Central de Projetos: desligado por padrão (FX_PROJECT_CATALOG_ENABLED=0).
export interface ProjectCatalogConfig {
  enabled: boolean;
}

function isOn(value: string | undefined): boolean {
  return !!value && /^(1|true|yes|sim|on)$/i.test(value.trim());
}

export function parseProjectCatalogConfig(env: NodeJS.ProcessEnv = process.env): ProjectCatalogConfig {
  return { enabled: isOn(env.FX_PROJECT_CATALOG_ENABLED) };
}
