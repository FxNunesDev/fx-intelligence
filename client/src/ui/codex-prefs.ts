// Preferências do Codex local (modelo e nível) por thread, compartilhadas entre a gaveta e a tela
// Conversas. Ficam no navegador (localStorage) para sobreviver ao recarregar a página; valem no
// próximo `codex exec resume`.

export interface CodexPrefs {
  model?: string;
  effort?: string;
  mode?: 'plan' | 'build';
}

const KEY = 'fx.codex.prefs';
let cache: Map<string, CodexPrefs> | null = null;

function load(): Map<string, CodexPrefs> {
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
    // preferência opcional: sem localStorage, segue no padrão do Codex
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

export function getCodexPrefs(sessionId: string | undefined): CodexPrefs | undefined {
  if (!sessionId) return undefined;
  return load().get(sessionId);
}

export function setCodexPrefs(sessionId: string | undefined, prefs: CodexPrefs): void {
  if (!sessionId) return;
  const map = load();
  const mode = prefs.mode ?? map.get(sessionId)?.mode;
  if (!prefs.model && !prefs.effort && !mode) map.delete(sessionId);
  else map.set(sessionId, { ...(prefs.model ? { model: prefs.model } : {}), ...(prefs.effort ? { effort: prefs.effort } : {}), ...(mode ? { mode } : {}) });
  persist();
}
