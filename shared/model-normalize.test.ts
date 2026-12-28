import { describe, expect, it } from 'vitest';
import {
  friendlyModelLabel,
  modelFreeState,
  normalizeCodexModels,
  normalizeModelCost,
  normalizeModelVariants,
  normalizeOpenCodeModels,
  realCodexModelId,
  resolveCodexSelection,
  resolveModelEffort,
} from './model-normalize';

describe('normalização única de modelos', () => {
  it('normaliza custo em lista e objeto preservando zero', () => {
    expect(normalizeModelCost([{ input: 0, output: 0, cache: { read: 0, write: 0 } }])).toEqual({ input: 0, output: 0, cache: { read: 0, write: 0 } });
    expect(normalizeModelCost({ input: 0.15, output: 0.6 })).toEqual({ input: 0.15, output: 0.6 });
    expect(normalizeModelCost(undefined)).toBeUndefined();
  });

  it('deriva grátis/pago do catálogo cru do Worker (sem free e com variants objeto)', () => {
    const models = normalizeOpenCodeModels([
      {
        id: 'deepseek-v4.1-flash-free', providerID: 'opencode', name: 'DeepSeek V4.1 Flash Free',
        cost: [{ input: 0, output: 0 }], variants: [{ id: 'low' }, { id: 'high' }, { id: 'none' }],
      },
      {
        id: 'deepseek-flash', providerID: 'deepseek', name: 'DeepSeek V4.1 Flash 1214',
        cost: [{ input: 0.15, output: 0.6 }], variants: [{ id: 'max' }],
      },
      { id: 'sem-preco', providerID: 'opencode', name: 'Sem preço' },
    ]);
    expect(models).toEqual([
      {
        id: 'deepseek-v4.1-flash-free', providerID: 'opencode', name: 'DeepSeek V4.1 Flash Free',
        cost: { input: 0, output: 0 }, free: true, price: 'free', variants: ['low', 'high'],
      },
      {
        id: 'deepseek-flash', providerID: 'deepseek', name: 'DeepSeek V4.1 Flash 1214',
        cost: { input: 0.15, output: 0.6 }, free: false, price: 'paid', variants: ['max'],
      },
      { id: 'sem-preco', providerID: 'opencode', name: 'Sem preço', free: false, price: 'unknown' },
    ]);
    expect(modelFreeState({ cost: [{ input: 0, output: 0 }] })).toBe(true);
    expect(modelFreeState({ free: true })).toBe(true);
    expect(modelFreeState({})).toBeUndefined();
    // Custo parcial (só entrada) não confirma gratuidade.
    expect(modelFreeState({ cost: { input: 0 } })).toBeUndefined();
    expect(modelFreeState({ cost: { input: 0, output: 0.5 } })).toBe(false);
    expect(modelFreeState({ cost: { input: 0, output: 0, cache: { read: 0.1 } }, free: true })).toBe(false);
    expect(modelFreeState({ cost: [{ input: 0, output: 0, cache: { write: 0.2 } }] })).toBe(false);
    expect(modelFreeState({ cost: [{ input: 0.1 }, { output: 0 }], free: true })).toBe(false);
    expect(modelFreeState({ cost: { input: 0 }, free: false })).toBe(false);
    expect(normalizeModelVariants(['low', { id: 'high' }, { id: 'none' }])).toEqual(['low', 'high']);
  });

  it('normaliza o catálogo Codex e resolve nível padrão do modelo', () => {
    const models = normalizeCodexModels([
      { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', defaultEffort: 'low', efforts: ['low', 'medium', 'high', 'max', 'high'] },
      { id: 'gpt-6-luna', name: 'GPT-6-Luna', defaultEffort: 'medium', efforts: ['low', 'medium', 'high'] },
      { id: '' }, null, { id: 'sem-niveis', name: '' },
    ]);
    expect(models).toEqual([
      { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', defaultEffort: 'low', efforts: ['low', 'medium', 'high', 'max'] },
      { id: 'gpt-6-luna', name: 'GPT-6-Luna', defaultEffort: 'medium', efforts: ['low', 'medium', 'high'] },
      { id: 'sem-niveis', name: 'sem-niveis', efforts: [] },
    ]);
    expect(resolveModelEffort(models[0])).toBe('low');
    expect(resolveModelEffort(models[0], 'high')).toBe('high');
    expect(resolveModelEffort(models[0], 'ultra')).toBe('low');
    expect(resolveModelEffort(undefined)).toBe('');
  });

  it('trata codex/auto/vazio como padrão e nunca envia "codex" como modelo literário', () => {
    expect(realCodexModelId('codex')).toBe('');
    expect(realCodexModelId('auto')).toBe('');
    expect(realCodexModelId('padrão')).toBe('');
    expect(realCodexModelId('  ')).toBe('');
    expect(realCodexModelId('gpt-6.2-sol')).toBe('gpt-6.2-sol');
    expect(friendlyModelLabel('deepseek-v4.1-flash-free')).toBe('DeepSeek V4.1 Flash Free');
    expect(friendlyModelLabel('codex')).toBe('Padrão do Codex');
  });

  it('resolve a seleção Codex para modelo e nível concretos (nunca literal codex)', () => {
    const models = normalizeCodexModels([
      { id: 'gpt-6.3-astra', name: 'GPT-6.3-Astra', defaultEffort: 'low', efforts: ['low', 'medium', 'high', 'max', 'ultra'] },
      { id: 'gpt-6-luna', name: 'GPT-6-Luna', defaultEffort: 'medium', efforts: ['low', 'medium', 'high'] },
    ]);
    expect(resolveCodexSelection(models, '', '')).toEqual({ modelID: 'gpt-6.3-astra', effort: 'low' });
    expect(resolveCodexSelection(models, 'codex', 'high')).toEqual({ modelID: 'gpt-6.3-astra', effort: 'high' });
    expect(resolveCodexSelection(models, 'gpt-6-luna', '')).toEqual({ modelID: 'gpt-6-luna', effort: 'medium' });
    expect(resolveCodexSelection(models, 'modelo-inexistente', 'max')).toEqual({ modelID: 'gpt-6.3-astra', effort: 'max' });
    expect(resolveCodexSelection([], '', '')).toBeUndefined();
  });
});
