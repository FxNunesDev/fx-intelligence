import { describe, expect, it } from 'vitest';
import { conversationVisible, normalizeConversationSearch } from './conversation-list-filter';

describe('lista de conversas', () => {
  it('busca nomes com ou sem acento', () => {
    expect(normalizeConversationSearch(' Lívia ')).toBe(normalizeConversationSearch('LIVIA'));
  });
  it('separa as quatro visões', () => {
    const flags = { main: false, delegated: true, verify: false, selected: false };
    expect(conversationVisible('main', flags)).toBe(false);
    expect(conversationVisible('history', flags)).toBe(true);
    expect(conversationVisible('delegations', flags)).toBe(true);
    expect(conversationVisible('verify', flags)).toBe(false);
    expect(conversationVisible('verify', { ...flags, verify: true })).toBe(true);
  });
});
