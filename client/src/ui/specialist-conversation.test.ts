import { describe, expect, it } from 'vitest';
import { specialistFollowUpObjective } from './specialist-conversation';

describe('continuação de conversa com especialista', () => {
  it('envia a mensagem sem contexto quando é uma conversa nova', () => {
    expect(specialistFollowUpObjective('  Investigue a falha  ')).toBe('Investigue a falha');
  });

  it('inclui o pedido e a resposta escolhidos na continuação', () => {
    const text = specialistFollowUpObjective('Qual a causa?', { requestText: 'Verifique o fluxo', objective: 'Verifique o fluxo', summary: 'Fila interrompida' });
    expect(text).toContain('Qual a causa?');
    expect(text).toContain('Verifique o fluxo');
    expect(text).toContain('Fila interrompida');
  });

  it('limita o contexto enviado', () => {
    const text = specialistFollowUpObjective('Pergunta', { requestText: 'a'.repeat(5000), objective: '', result: 'b'.repeat(30000) });
    expect(text.length).toBeLessThanOrEqual(20000);
    expect(text).not.toContain('a'.repeat(3001));
    expect(text).not.toContain('b'.repeat(9001));
  });
});
