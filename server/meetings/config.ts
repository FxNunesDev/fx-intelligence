// Feature flag da Sala de Reunião: desligada por padrão.
export interface MeetingsConfig {
  enabled: boolean;
}

function isOn(value: string | undefined): boolean {
  return !!value && /^(1|true|yes|sim|on)$/i.test(value.trim());
}

export function parseMeetingsConfig(env: NodeJS.ProcessEnv = process.env): MeetingsConfig {
  return { enabled: isOn(env.FX_MEETINGS_ENABLED) };
}
