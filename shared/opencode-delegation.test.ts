import { describe, expect, it } from 'vitest';
import { selectOpenCodeDelegationModel } from './opencode-delegation';

const models = [
  { id: 'free-openrouter', providerID: 'openrouter', cost: { input: 0, output: 0 } },
  { id: 'free-opencode', providerID: 'opencode', cost: { input: 0, output: 0 } },
  { id: 'deepseek-flash', providerID: 'deepseek', cost: { input: 0.15, output: 0.6 } },
  { id: 'sem-preco', providerID: 'opencode' },
];

describe('selectOpenCodeDelegationModel', () => {
  it('herda o modelo pago já usado pelo agente quando autorizado pela sessão de origem', () => {
    expect(selectOpenCodeDelegationModel(models, {
      id: 'deepseek-flash', providerID: 'deepseek', inheritPaid: true,
    })).toMatchObject({ id: 'deepseek-flash', providerID: 'deepseek' });
  });

  it('não troca para pago sem herança explícita; usa gratuito confirmado', () => {
    expect(selectOpenCodeDelegationModel(models, {
      id: 'deepseek-flash', providerID: 'deepseek',
    })).toMatchObject({ id: 'free-opencode', providerID: 'opencode' });
  });

  it('prefere modelo gratuito do provedor opencode e ignora preço desconhecido', () => {
    expect(selectOpenCodeDelegationModel(models)).toMatchObject({ id: 'free-opencode' });
    expect(selectOpenCodeDelegationModel(models, { id: 'sem-preco', providerID: 'opencode', inheritPaid: true }))
      .toMatchObject({ id: 'free-opencode' });
  });

  it('retorna undefined quando não há modelo elegível', () => {
    expect(selectOpenCodeDelegationModel([
      { id: 'deepseek-flash', providerID: 'deepseek', cost: { input: 0.15, output: 0.6 } },
      { id: 'sem-preco', providerID: 'opencode' },
    ], { id: 'deepseek-flash', providerID: 'deepseek' })).toBeUndefined();
  });
});
