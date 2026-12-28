import { describe, expect, it } from 'vitest';
import { plainPreviewText } from './plain-preview';

describe('plainPreviewText', () => {
  it('remove negrito, código e cercas mantendo o conteúdo', () => {
    expect(plainPreviewText('**Criado:** `C:\\FX-Share\\_e2e_fx_a.txt`\n- **Conteúdo lido e confirmado:** verificação ção, ê, ã')).toBe(
      'Criado: C:\\FX-Share\\_e2e_fx_a.txt Conteúdo lido e confirmado: verificação ção, ê, ã',
    );
  });

  it('remove headings e links mantendo o texto', () => {
    expect(plainPreviewText('## Resumo\nVeja [o relatório](https://x.test)')).toBe('Resumo Veja o relatório');
  });

  it('não corrompe underscores de caminhos e identificadores', () => {
    expect(plainPreviewText('Arquivo `_e2e_fx_b7c4e2a1` em C:\\FX-Share\\_tmp')).toBe('Arquivo _e2e_fx_b7c4e2a1 em C:\\FX-Share\\_tmp');
  });
});
