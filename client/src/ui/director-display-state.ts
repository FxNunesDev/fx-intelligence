interface DisplayDelegation {
  id: string;
  status: string;
  createdAt?: number;
  finishedAt?: number;
  auto?: boolean;
}

/** Uma falha de execução ligada ao pedido atual deve aparecer também na lista. */
export function currentDelegationFailure(delegations: readonly DisplayDelegation[], thread: readonly DisplayMessage[]): boolean {
  const request = [...thread].reverse().find(message => message.role === 'ceo' && message.text?.trim());
  const latest = [...delegations].filter(item => item.finishedAt || item.createdAt)
    .sort((a, b) => (b.finishedAt ?? b.createdAt ?? 0) - (a.finishedAt ?? a.createdAt ?? 0))[0];
  return !!latest && latest.status === 'failed' && (latest.finishedAt ?? latest.createdAt ?? 0) >= (request?.at ?? 0);
}

interface DisplayMessage {
  role: string;
  text: string;
  at?: number;
  kind?: string;
  delegationId?: string;
}

interface DisplayQueueItem {
  id: string;
  status: string;
  createdAt: number;
  recordedAt?: number;
}

/** Falhas antigas permanecem na fila para revisão, sem marcar respostas posteriores como falhas. */
export function currentDirectorFailure(
  queue: readonly DisplayQueueItem[], thread: readonly DisplayMessage[],
): boolean {
  const latest = [...thread].reverse().find(m => ['ceo', 'director', 'agent'].includes(m.role) && m.text?.trim());
  return queue.some(item => {
    if (item.status !== 'failed') return false;
    if (latest?.role === 'ceo' && latest.delegationId === 'inbox:' + item.id) return true;
    return (item.recordedAt ?? item.createdAt) > (latest?.at ?? 0);
  });
}

/** Uma proposta antiga continua no histórico sem sinalizar uma espera atual. */
export function currentDirectorProposal(
  delegations: readonly DisplayDelegation[], thread: readonly DisplayMessage[],
): DisplayDelegation | undefined {
  const latest = [...thread].reverse().find((message) =>
    ['ceo', 'director', 'agent'].includes(message.role) && message.text?.trim());
  return [...delegations].reverse().find((proposal) => {
    if (proposal.status !== 'proposed' || proposal.auto || !proposal.createdAt) return false;
    if (!latest?.at || proposal.createdAt >= latest.at) return true;
    if (latest.role === 'director' && latest.delegationId === proposal.id
      && /(?:confirm|aprova|autoriza)/i.test(latest.text)) return true;
    return latest.role === 'director' && /(?:aguardando confirmação|situação atual)/i.test(latest.text);
  });
}

/** Separa propostas aguardando confirmação das delegações realmente em execução. */
export function directorDelegationSummary(delegations: readonly DisplayDelegation[]): { proposed: number; running: number } {
  let proposed = 0;
  let running = 0;
  for (const item of delegations) {
    if (item.status === 'proposed') proposed += 1;
    else if (['dispatching', 'sent', 'working'].includes(item.status)) running += 1;
  }
  return { proposed, running };
}
