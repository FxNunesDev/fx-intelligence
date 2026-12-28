// Sessões arquivadas no OpenCode (lista do servidor): o cache local de agentes recentes não deve
// mostrar de novo quem já foi arquivado.
let archived = new Set<string>();
let loaded = false;
let pending: Promise<void> | null = null;

export function loadArchivedSessions(): Promise<void> {
  if (loaded) return Promise.resolve();
  if (pending) return pending;
  pending = fetch('/api/archived-sessions', { cache: 'no-store' })
    .then(async (res) => {
      if (!res.ok) return;
      const body = await res.json().catch(() => ({})) as { sessionIds?: unknown };
      const list = Array.isArray(body.sessionIds) ? body.sessionIds.filter((x): x is string => typeof x === 'string') : [];
      // Mescla em vez de substituir: uma marcação feita enquanto a busca estava em voo não pode ser apagada pela resposta.
      archived = new Set([...list, ...archived]);
      loaded = true;
    })
    .catch(() => undefined)
    .then(() => { pending = null; });
  return pending;
}

export function markSessionArchived(sessionId: string | undefined): void {
  if (!sessionId) return;
  archived.add(sessionId);
}

export function isArchivedAgent(agent: { sessionId?: string; id?: string }): boolean {
  if (agent.sessionId && archived.has(agent.sessionId)) return true;
  if (agent.id && archived.has(agent.id)) return true;
  return false;
}
