import { describe, expect, it } from 'vitest';
import type { TerminalEntry } from '../../../shared/types';
import { conversationTurns } from './conversation-transcript';

describe('histórico de conversa', () => {
  it('preserva respostas e separa atividades por turno', () => {
    const entries: TerminalEntry[] = [
      { kind: 'user', id: 'u1', at: 1, text: 'Pedido' },
      { kind: 'tool', id: 't1', at: 2, tool: 'Bash', title: 'Teste' },
      { kind: 'assistant', id: 'a1', at: 3, text: 'Entrega completa\ncom detalhes' },
      { kind: 'user', id: 'u2', at: 4, text: 'Outro pedido' },
      { kind: 'assistant', id: 'a2', at: 5, text: 'Resposta' },
    ];
    const turns = conversationTurns(entries);
    expect(turns).toHaveLength(2);
    expect(turns[0].messages).toEqual([entries[0], entries[2]]);
    expect(turns[0].activity).toEqual([entries[1]]);
    expect(turns[1].messages).toEqual(entries.slice(3));
  });
});
