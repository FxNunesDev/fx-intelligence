import { priceStateOf } from './model-filter';

type DirectorModel = { id: string; providerID?: string; free?: boolean; price?: 'free' | 'paid' | 'unknown'; cost?: { input?: number; output?: number } };

/** Codex/Claude usam o primeiro modelo do catálogo; um novo diretor OpenCode só recebe modelo gratuito confirmado. */
export function preferredDirectorModel<T extends DirectorModel>(engine: 'claude' | 'codex' | 'opencode', models: readonly T[]): T | undefined {
  return engine === 'opencode' ? models.find((model) => priceStateOf(model) === 'free') : models[0];
}
