/** O retorno mais recente de cada alvo prevalece sobre resumos antigos. */
export function latestDirectorResults<T extends {
  targetKey: string; status: string; finishedAt?: number; createdAt: number; result?: string; summary?: string;
}>(items: T[], limit = 4): T[] {
  const seen = new Set<string>();
  return [...items]
    .filter(item => item.status === 'done' && !!(item.result || item.summary))
    .sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt))
    .filter(item => {
      if (seen.has(item.targetKey)) return false;
      seen.add(item.targetKey);
      return true;
    })
    .slice(0, limit);
}
