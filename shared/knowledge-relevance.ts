// Seleção local de referências complementares. Não chama modelos.
const ignored = new Set(('a ao aos as o os de do da dos das em no na nos nas um uma e ou que para por com sem sobre como qual quais meu minha seu sua ' +
  'foi ser tem esta este essa esse projeto tarefa verificar verifique preciso quero favor fazer feito resultado informar informe').split(' '));

function words(text: string): Set<string> {
  return new Set((text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[a-z0-9]+/g) ?? [])
    .filter(word => word.length >= 3 && !ignored.has(word)));
}

/** Evita consultar o cofre quando a pergunta não traz termos úteis ou já está coberta pelas referências principais. */
export function needsSupplementalKnowledge(query: string, primary: string): boolean {
  if (/\bobsidian\b/i.test(query)) return true;
  const terms = words(query);
  if (!terms.size) return false;
  const covered = words(primary);
  return [...terms].some(term => !covered.has(term));
}

export function selectSupplementalKnowledge<T>(
  query: string, primary: string, items: readonly T[], textOf: (item: T) => string, limit = 3,
): T[] {
  if (!needsSupplementalKnowledge(query, primary)) return [];
  const terms = words(query);
  const existing = words(primary);
  const missing = [...terms].filter(term => !existing.has(term));
  const seen = new Set<string>();
  return items.map((item, index) => {
    const text = textOf(item);
    const tokens = words(text);
    const score = missing.filter(term => tokens.has(term)).length;
    return { item, index, score, key: text.trim().toLowerCase() };
  }).filter(row => row.score > 0 && row.key)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .filter(row => { if (seen.has(row.key)) return false; seen.add(row.key); return true; })
    .slice(0, Math.max(0, limit)).map(row => row.item);
}
