import type { TerminalEntry, TerminalInit } from '../../../shared/types';

/** Obtém uma fotografia do histórico pelo mesmo acesso local usado pelo terminal. */
export function readConversationTranscript(agentId: string): Promise<TerminalInit> {
  return new Promise((resolve, reject) => {
    const stream = new EventSource(`/api/agents/${encodeURIComponent(agentId)}/terminal`);
    const finish = (result?: TerminalInit): void => {
      clearTimeout(timer);
      stream.close();
      if (result) resolve(result);
      else reject(new Error());
    };
    const timer = setTimeout(() => finish(), 10_000);
    stream.addEventListener('init', (event) => {
      try {
        const data = JSON.parse((event as MessageEvent<string>).data) as TerminalInit;
        finish(Array.isArray(data.entries) ? data : undefined);
      } catch { finish(); }
    });
    stream.addEventListener('error', () => finish());
  });
}

/** Separa mensagens humanas e respostas dos registros técnicos do mesmo turno. */
export function conversationTurns(entries: readonly TerminalEntry[]): Array<{ messages: TerminalEntry[]; activity: TerminalEntry[] }> {
  const turns: Array<{ messages: TerminalEntry[]; activity: TerminalEntry[] }> = [];
  for (const entry of entries) {
    if (!turns.length || entry.kind === 'user') turns.push({ messages: [], activity: [] });
    const turn = turns[turns.length - 1];
    if (entry.kind === 'user' || entry.kind === 'assistant') turn.messages.push(entry);
    else turn.activity.push(entry);
  }
  return turns;
}
