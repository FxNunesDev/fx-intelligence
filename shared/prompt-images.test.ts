import { describe, expect, it } from 'vitest';
import { parsePromptImages } from './prompt-images';

describe('imagens de mensagem', () => {
  const image = { uri: 'data:image/png;base64,YWJj', name: 'tela.png' };
  it('aceita imagens incorporadas e preserva o nome', () => {
    expect(parsePromptImages([image])).toEqual([image]);
    expect(parsePromptImages(undefined)).toEqual([]);
  });
  it('rejeita caminhos, URLs, formatos inválidos e excesso de imagens', () => {
    for (const value of [[{ uri: 'file:///C:/a.png' }], [{ uri: 'https://example.org/a.png' }],
      [{ uri: 'data:image/svg+xml;base64,YWJj' }], [{ uri: 'data:image/png;base64,?' }],
      Array(5).fill(image), [{ uri: 'data:image/png;base64,' + 'a'.repeat(1_300_000) }], null]) {
      expect(parsePromptImages(value)).toBeUndefined();
    }
  });
  it('aceita documentos com nome e rejeita documentos sem nome ou grandes demais', () => {
    const documents = ['pdf', 'vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'csv', 'plain']
      .map((type, i) => ({ uri: `data:application/${type};base64,YWJj`, name: `arquivo-${i}` }));
    expect(parsePromptImages(documents)).toEqual(documents);
    expect(parsePromptImages([{ uri: 'data:application/pdf;base64,YWJj' }])).toBeUndefined();
    expect(parsePromptImages([{ uri: 'data:application/pdf;base64,' + 'a'.repeat(5_600_000), name: 'a.pdf' }])).toBeUndefined();
    expect(parsePromptImages([image, documents[0]])).toEqual([image, documents[0]]);
  });
});
