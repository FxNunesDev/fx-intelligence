// Preferências do Claude Code local (modelo, nível e modo) por sessão; ficam no navegador
// (localStorage) e valem no próximo `claude -p --resume <sessionId>`.

export interface ClaudePrefs {
  model?: string;
  effort?: string;
  mode?: 'plan' | 'build';
}

const KEY = 'fx.claude.prefs';
/** Último modelo/nível escolhido no Claude; reutilizado ao trocar uma conversa para Claude. */
const LAST_KEY = '__last__';
let cache: Map<string, ClaudePrefs> | null = null;

function load(): Map<string, ClaudePrefs> {
  if (cache) return cache;
  cache = new Map();
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return cache;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const [id, value] of Object.entries(parsed)) {
      if (!value || typeof value !== 'object') continue;
      const item = value as Record<string, unknown>;
      cache.set(id, {
        ...(typeof item.model === 'string' && item.model ? { model: item.model } : {}),
        ...(typeof item.effort === 'string' && item.effort ? { effort: item.effort } : {}),
        ...(item.mode === 'plan' || item.mode === 'build' ? { mode: item.mode } : {}),
      });
    }
  } catch {
    // preferência opcional: sem localStorage, segue no padrão do Claude
  }
  return cache;
}

function persist(): void {
  if (!cache) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(cache)));
  } catch {
    // idem
  }
}

export function getClaudePrefs(sessionId: string | undefined): ClaudePrefs | undefined {
  if (!sessionId) return undefined;
  return load().get(sessionId);
}

export function getLastClaudePrefs(): ClaudePrefs | undefined {
  return load().get(LAST_KEY);
}

export function setClaudePrefs(sessionId: string | undefined, prefs: ClaudePrefs): void {
  if (!sessionId) return;
  const map = load();
  const mode = prefs.mode ?? map.get(sessionId)?.mode;
  if (!prefs.model && !prefs.effort && !mode) map.delete(sessionId);
  else map.set(sessionId, {
    ...(prefs.model ? { model: prefs.model } : {}),
    ...(prefs.effort ? { effort: prefs.effort } : {}),
    ...(mode ? { mode } : {}),
  });
  if (prefs.model || prefs.effort) {
    map.set(LAST_KEY, {
      ...(prefs.model ? { model: prefs.model } : {}),
      ...(prefs.effort ? { effort: prefs.effort } : {}),
    });
  }
  persist();
}
