// Presença remota (FX Workers) compartilhada entre a lateral, o topo e o estado vazio.
// A lateral atualiza esta lista a cada consulta; o topo e o overlay leem no próximo render.
export interface FxPresenceAgent {
  workerId: string;
  workerName: string;
  taskId: string;
  agentName: string;
  project: string;
  state: string;
}

let agents: FxPresenceAgent[] = [];

export function setFxPresence(next: FxPresenceAgent[]): void {
  agents = next;
}

export function getFxPresence(): FxPresenceAgent[] {
  return agents;
}

export function hasFxPresence(): boolean {
  return agents.length > 0;
}
