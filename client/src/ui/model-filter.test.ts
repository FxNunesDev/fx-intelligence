import { describe, expect, it } from 'vitest';
import { filterModels, findModelOption, groupModelsByPrice, isModelAvailable, modelDisplayLabel, modelPriceText, priceStateOf, prioritizeModels, providerFilterOptions } from './model-filter';

const models = [
  { id: 'deepseek-v4.1-flash-free', providerID: 'opencode', name: 'DeepSeek Free', free: true, cost: { input: 0, output: 0 }, price: 'free' as const },
  { id: 'z-ai/glm-5.3:free', providerID: 'openrouter', name: 'GLM 5.3', free: true, cost: { input: 0, output: 0 }, price: 'free' as const },
  { id: 'deepseek-flash', providerID: 'deepseek', name: 'DeepSeek Pago', free: false, cost: { input: 0.15, output: 0.6 }, price: 'paid' as const },
  { id: 'sem-preco', providerID: 'opencode', name: 'Sem preço', free: false, price: 'unknown' as const },
];

describe('apresentação do catálogo de modelos', () => {
  it('mostra preço desconhecido como desconhecido (nunca grátis nem pago)', () => {
    expect(priceStateOf(models[3])).toBe('unknown');
    expect(modelPriceText(models[3])).toBe('preço desconhecido');
    expect(modelDisplayLabel(models[3])).toBe('Sem preço · opencode · preço desconhecido');
    expect(modelPriceText(models[0])).toBe('grátis');
    expect(modelPriceText(models[2])).toBe('US$ 0.15 / 0.6');
  });

  it('trata custo parcial como preço desconhecido', () => {
    expect(priceStateOf({ id: 'parcial', providerID: 'opencode', cost: { input: 0 } })).toBe('unknown');
    expect(priceStateOf({ id: 'sem-info', providerID: 'opencode' })).toBe('unknown');
  });

  it('agrupa em gratuitos, pagos e desconhecidos sem misturar', () => {
    const groups = groupModelsByPrice(models);
    expect(groups.free.map((item) => item.id)).toEqual(['deepseek-v4.1-flash-free', 'z-ai/glm-5.3:free']);
    expect(groups.paid.map((item) => item.id)).toEqual(['deepseek-flash']);
    expect(groups.unknown.map((item) => item.id)).toEqual(['sem-preco']);
  });

  it('filtra por provedor e lista opções com todos os provedores primeiro', () => {
    expect(providerFilterOptions(models).map((item) => item.id)).toEqual(['', 'opencode', 'deepseek', 'openrouter']);
    expect(filterModels(models, 'openrouter').map((item) => item.id)).toEqual(['z-ai/glm-5.3:free']);
    expect(filterModels(models, '')).toHaveLength(4);
  });

  it('detecta quando o modelo selecionado saiu do catálogo', () => {
    expect(isModelAvailable(models, 'deepseek-flash', 'deepseek')).toBe(true);
    expect(isModelAvailable(models, 'deepseek-flash', 'opencode')).toBe(false);
    expect(isModelAvailable(models, 'modelo-removido', 'opencode')).toBe(false);
    expect(isModelAvailable(models, undefined)).toBe(false);
  });

  it('não substitui o provedor solicitado por outro com o mesmo ID', () => {
    const sameId = [models[0], { ...models[0], providerID: 'openrouter' }];
    expect(findModelOption(sameId, models[0].id, 'openrouter')?.providerID).toBe('openrouter');
    expect(findModelOption(sameId, models[0].id, 'google')).toBeUndefined();
  });

  it('prioriza opções gratuitas sem acrescentar recomendações ao nome', () => {
    const label = modelDisplayLabel(models[0]);
    expect(label).toBe('DeepSeek Free · opencode · grátis');
    const muse = { ...models[0], id: 'muse-ember-1.1-free', name: 'Muse' };
    expect(prioritizeModels([models[1], models[0], muse]).map(m => m.id)).toEqual([muse.id, models[0].id, models[1].id]);
    expect(modelDisplayLabel({ ...models[0], price: 'paid', free: false, cost: { input: 0.1, output: 0.2 } })).not.toContain('piloto');
    expect(modelDisplayLabel({ ...models[0], price: 'unknown', free: false })).not.toContain('piloto');
    expect(modelDisplayLabel(models[3])).toBe('Sem preço · opencode · preço desconhecido');
  });
});
