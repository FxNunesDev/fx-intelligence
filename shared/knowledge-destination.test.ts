import { describe, expect, it } from 'vitest';
import { knowledgeModelDestination } from './knowledge';

describe('destino do modelo para o conhecimento Obsidian', () => {
  it('Codex e Claude usam o próprio motor quando o provedor não vem preenchido', () => {
    expect(knowledgeModelDestination('codex', undefined, 'gpt-6-sol')).toBe('codex:codex:gpt-6-sol');
    expect(knowledgeModelDestination('claude', undefined, 'sonnet')).toBe('claude:claude:sonnet');
    expect(knowledgeModelDestination('Claude', 'Claude', 'Opus')).toBe('claude:claude:opus');
  });
  it('OpenCode exige provedor e modelo; vazio bloqueia', () => {
    expect(knowledgeModelDestination('opencode', 'deepseek', 'deepseek-flash')).toBe('opencode:deepseek:deepseek-flash');
    expect(knowledgeModelDestination('opencode', undefined, 'deepseek-flash')).toBe('');
    expect(knowledgeModelDestination('claude', undefined, '')).toBe('');
  });
});
