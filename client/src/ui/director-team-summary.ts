/** Apresentação compacta das delegações, sem expor a saída técnica dos agentes. */
export interface TeamSummaryDelegation {
  id: string; targetKey: string; targetName: string; projectName: string; project: string;
  instruction: string; status: string; createdAt: number; startedAt?: number; finishedAt?: number;
  summary?: string; result?: string; report?: string;
}
export interface TeamSummaryMessage { role: string; kind?: string; delegationId?: string; at: number }
export type TeamWait = 'director' | 'agent' | 'none' | 'failed';
export interface TeamSummaryRow<T extends TeamSummaryDelegation = TeamSummaryDelegation> { delegation: T; at: number; wait: TeamWait; summary: string; taskName: string }

/** Aceita somente linhas de prosa; descarta blocos de código, comandos e caminhos. */
export function shortTeamText(raw: string | undefined, limit = 120): string {
  if (!raw) return '';
  const lines = raw.replace(/```[\s\S]*?```/g, '').split(/\r?\n/);
  for (const line of lines) {
    const text = line.trim().replace(/^#{1,6}\s*|^[-*•]\s+|^\*\*Resumo\*\*\s*:?\s*|^Resumo\s*:\s*/gi, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1').trim();
    if (text.length < 8 || /[`{}<>]|[A-Za-z]:[\\/]|\b(?:powershell|pwsh|npm|npx|git|curl|cmd\.exe|node|python|shell|returncode)\b|https?:\/\/|\b(?:const|import|export|function)\s|[=;]\s*\S/i.test(text)
      || /^(?:\$|PS\s|(?:Get|Set|Start|Stop|Invoke|Remove|Copy|Move|New)-[A-Za-z]+\b|[|#]|\+\d+\s+(?:commands|edits|thoughts))/i.test(text)) continue;
    const sentence = text.match(/^.*?[.!?](?:\s|$)/)?.[0]?.trim() ?? text;
    return sentence.length > limit ? sentence.slice(0, limit - 1).trimEnd() + '…' : sentence;
  }
  return '';
}

export function directorTeamRows<T extends TeamSummaryDelegation>(delegations: T[], messages: TeamSummaryMessage[]): TeamSummaryRow<T>[] {
  const rows = new Map<string, TeamSummaryRow<T>>();
  for (const d of delegations) {
    const linked = messages.filter(m => m.delegationId === d.id && Number.isFinite(m.at));
    const lastAgent = Math.max(0, ...linked.filter(m => m.role === 'agent').map(m => m.at));
    const lastDirector = Math.max(0, ...linked.filter(m => m.role === 'director').map(m => m.at));
    const wait: TeamWait = d.status === 'sent' || d.status === 'working' ? 'agent'
      : d.status === 'proposed' || d.status === 'queued' ? 'director'
      : d.status === 'failed' || d.status === 'cancelled' ? 'failed'
      : d.status === 'done' && ((!d.report && !lastDirector) || (lastDirector > 0 && lastAgent > lastDirector)) ? 'director' : 'none';
    const at = Math.max(d.createdAt || 0, d.startedAt || 0, d.finishedAt || 0, lastAgent, lastDirector);
    const taskName = shortTeamText(d.instruction, 72) || shortTeamText(d.projectName || d.project, 72) || d.targetName;
    const row = { delegation: d, at, wait, summary: shortTeamText(d.summary) || shortTeamText(d.result), taskName };
    const key = d.targetKey || d.id;
    const previous = rows.get(key);
    if (!previous || row.at >= previous.at) rows.set(key, row);
  }
  const priority = (w: TeamWait) => w === 'agent' || w === 'director' ? 0 : 1;
  return [...rows.values()].sort((a, b) => priority(a.wait) - priority(b.wait) || b.at - a.at || a.delegation.targetName.localeCompare(b.delegation.targetName));
}
