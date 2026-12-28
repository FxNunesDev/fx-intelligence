/** Reconhece pedidos explícitos de execução sem inferir um agente pelo assunto. */
export function requestsDelegation(text: string): boolean {
  if (/\b(?:não|nao|sem)\s+(?:delegar|delegue|encaminhar|encaminhe|executar|execute|resolver|resolva|corrigir|corrija|implementar|implemente)\b/i.test(text)) return false;
  return /\b(?:delegue|delegar|encaminhe|encaminhar|implemente|implementar|execute|executar|corrija|corrigir|resolva|resolver|conserte|consertar)\b/i.test(text);
}

/** Consultas solicitadas precisam executar a leitura, inclusive quando o acesso renova a sessão. */
export function requestsLiveConsultation(text: string): boolean {
  if (/\b(?:planeje|planejar|proponha|propor|somente planejamento|apenas planejamento|não execute|nao execute)\b/i.test(text)) return false;
  return /\b(?:consulte|consultar|verifique|verificar|confira|conferir|leia|ler)\b/i.test(text);
}

/** Modo efetivo: modo explícito vence; depois o modo atual do alvo; sem informação, Executar ('build') por padrão. */
export function delegationMode(requested?: string, fallback?: string): 'plan' | 'build' {
  if (requested === 'plan' || requested === 'build') return requested;
  if (fallback === 'plan' || fallback === 'build') return fallback;
  return 'build';
}

/** Agente chamado inicia sempre Executar; só uma escolha explícita (ou modo atual do alvo) muda para Planejar. */
export function delegationModeForRequest(_text: string, requested?: string, fallback?: string): 'plan' | 'build' {
  return delegationMode(requested, fallback);
}

/** Só aceita um nome citado explicitamente e sem ambiguidade. */
export function explicitlyNamedTarget<T extends { name: string }>(text: string, targets: readonly T[]): T | undefined {
  if (!requestsDelegation(text)) return undefined;
  const normalize = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const input = normalize(text);
  const matches = targets.filter(t => {
    const name = normalize(t.name).trim();
    if (name.length < 3 || name.includes('novo agente')) return false;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:agente|para|com)\\s+${escaped}(?:$|[\\s,.!?:;])`, 'i').test(input);
  });
  return matches.length === 1 ? matches[0] : undefined;
}
