interface BindingTask {
  id: string; title?: string; project?: string; engine?: string; model?: string; provider?: string;
}

/** Só permite recuperar uma referência quando a identidade e configuração coincidem integralmente. */
export function recoverDirectorBinding(tasks: readonly BindingTask[], director: {
  name: string; directory: string; engine: string; modelID: string; providerID?: string;
}): string | undefined {
  const path = (s = '') => s.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  const matches = tasks.filter(t => t.title?.trim().toLowerCase() === `diretor ${director.name}`.toLowerCase()
    && path(t.project) === path(director.directory) && t.engine === director.engine && t.model === director.modelID
    && (director.engine !== 'opencode' || t.provider === director.providerID)
    && (director.engine !== 'claude' || !t.provider || t.provider === 'claude'));
  return matches.length === 1 ? matches[0].id : undefined;
}
