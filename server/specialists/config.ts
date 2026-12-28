// Feature flag dos especialistas sob demanda: desligado por padrão.
export interface SpecialistsConfig {
  enabled: boolean;
}

function isOn(value: string | undefined): boolean {
  return !!value && /^(1|true|yes|sim|on)$/i.test(value.trim());
}

export function parseSpecialistsConfig(env: NodeJS.ProcessEnv = process.env): SpecialistsConfig {
  return { enabled: isOn(env.FX_SPECIALISTS_ENABLED) };
}
