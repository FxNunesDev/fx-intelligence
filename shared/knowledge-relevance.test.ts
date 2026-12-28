import { describe, expect, it } from 'vitest';
import { needsSupplementalKnowledge, selectSupplementalKnowledge } from './knowledge-relevance';

describe('conhecimento complementar', () => {
  it('prioriza a documentação e só procura termos ausentes', () => {
    expect(needsSupplementalKnowledge('política de alertas', 'Política de alertas do projeto')).toBe(false);
    expect(needsSupplementalKnowledge('política de alertas', 'Arquitetura do projeto')).toBe(true);
    expect(needsSupplementalKnowledge('por favor', '')).toBe(false);
  });
  it('seleciona referências relevantes sem repetir e respeita o limite', () => {
    expect(selectSupplementalKnowledge('alertas e rollback', 'arquitetura',
      ['alertas', 'alertas', 'rollback', 'cadastro'], x => x, 2)).toEqual(['alertas', 'rollback']);
    expect(selectSupplementalKnowledge('alertas', 'alertas', ['alertas'], x => x)).toEqual([]);
  });
});
