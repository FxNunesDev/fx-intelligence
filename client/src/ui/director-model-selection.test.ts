import { describe, expect, it } from 'vitest';
import { preferredDirectorModel } from './director-model-selection';

describe('modelo padrão da Diretoria', () => {
  const paid = { id: 'paid', price: 'paid' as const };
  const unknown = { id: 'unknown', price: 'unknown' as const };
  const free = { id: 'free', price: 'free' as const };

  it('mantém Codex como padrão do catálogo Codex', () => {
    expect(preferredDirectorModel('codex', [paid, free])).toBe(paid);
    expect(preferredDirectorModel('codex', [])).toBeUndefined();
  });

  it('só seleciona automaticamente OpenCode gratuito confirmado', () => {
    expect(preferredDirectorModel('opencode', [paid, unknown, free])).toBe(free);
    expect(preferredDirectorModel('opencode', [paid, unknown])).toBeUndefined();
  });
});
