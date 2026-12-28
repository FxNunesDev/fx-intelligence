/** Organiza sugestões de pastas sem acessar discos ou misturar computadores. */
export interface ConversationFolderCandidate {
  pc: string;
  path: string;
  name?: string;
}

export interface ConversationFolderInput {
  pc: string;
  pcName?: string;
  candidates: readonly ConversationFolderCandidate[];
  preferredRoots?: readonly string[];
}

export function normalizeConversationFolder(path: string): string {
  const normalized = path.trim().replace(/\\/g, '/');
  return /^[a-z]:\/+$/i.test(normalized)
    ? normalized.slice(0, 2).toLowerCase() + '/'
    : normalized.replace(/\/+$/, '').toLowerCase();
}

export function preferredConversationRoots(pcName = '', pcId = ''): string[] {
  const alias = ({
    LOCAL: 'NOTEBOOK',
    '00000000-0000-4000-8000-0000000000A2': 'PC-REMOTO',
    '00000000-0000-4000-8000-0000000000A3': 'PC ESCRITORIO',
    '00000000-0000-4000-8000-0000000000A1': 'SRV',
    'PC-ESCRITORIO': 'PC ESCRITORIO',
  } as Record<string, string>)[pcId.toUpperCase()];
  const raw = pcName.trim().toUpperCase().replace(/[\s_-]+/g, ' ');
  const name = alias ?? raw;
  if (name === 'NOTEBOOK') return ['C:/Projetos'];
  if (name === 'PC-REMOTO') return ['R:/PROJETOS-REMOTOS', 'C:/Projetos/Remotos'];
  if (name === 'PC ESCRITORIO' || name === 'PC ESC' || name === 'PC-ESCRITORIO') return ['C:/Projetos'];
  if (name === 'SRV' || name === 'SERVIDOR') return ['C:/Projetos'];
  return [];
}

export function conversationProjectFolders(input: ConversationFolderInput): ConversationFolderCandidate[] {
  const roots = (input.preferredRoots ?? preferredConversationRoots(input.pcName, input.pc)).map(normalizeConversationFolder).filter(Boolean);
  const unique = new Map<string, ConversationFolderCandidate>();
  for (const candidate of input.candidates) {
    if (candidate.pc !== input.pc) continue;
    const path = candidate.path.trim();
    const key = normalizeConversationFolder(path);
    if (!key) continue;
    const previous = unique.get(key);
    if (!previous) unique.set(key, { ...candidate, path });
    else if (!previous.name && candidate.name) previous.name = candidate.name;
  }
  const rank = (path: string): number => {
    const key = normalizeConversationFolder(path);
    const index = roots.findIndex((root) => key === root || key.startsWith(root.endsWith('/') ? root : root + '/'));
    if (index < 0) return roots.length * 2;
    return index * 2 + (key === roots[index] ? 0 : 1);
  };
  return [...unique.values()].sort((a, b) => rank(a.path) - rank(b.path));
}

/** Lista inicial curta. A busca e a opção de mostrar todas preservam os demais caminhos. */
export function isTemporaryConversationFolder(path: string): boolean {
  const key = normalizeConversationFolder(path);
  return key.split('/').some((part) => /^(?:[._-]*(?:tmp|temp|backup|bak|checkpoint)(?:[_. -]|$)|\.git$|\.venv$|node_modules$|__pycache__$)/i.test(part))
    || key.includes('/docs/pilotos/');
}

export function commonConversationFolders(
  candidates: readonly ConversationFolderCandidate[], roots: readonly string[], selected = '',
): ConversationFolderCandidate[] {
  const selectedKey = normalizeConversationFolder(selected);
  const rootKeys = new Set(roots.map(normalizeConversationFolder));
  const clean = candidates.filter(({ path }) => {
    const key = normalizeConversationFolder(path);
    if (key === selectedKey || rootKeys.has(key)) return true;
    return !isTemporaryConversationFolder(path);
  });
  const selectedItem = clean.find((item) => normalizeConversationFolder(item.path) === selectedKey);
  const first = clean.slice(0, 10);
  if (selectedItem && !first.includes(selectedItem)) first.push(selectedItem);
  return first;
}
