/** Telas cuja visibilidade é observada no navegador. Não representa execução de tarefas. */
export const CONTROL_SCREENS = [
  'conversations', 'directors', 'specialists', 'meetings', 'projects', 'automations',
  'workers', 'computers', 'share', 'deliveries', 'agent-controls', 'health', 'audit',
  'terminal', 'shell', 'settings', 'world', 'details',
] as const;
export type ControlScreen = typeof CONTROL_SCREENS[number];
export function isControlScreen(value: unknown): value is ControlScreen {
  return typeof value === 'string' && (CONTROL_SCREENS as readonly string[]).includes(value);
}
