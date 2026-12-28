import { describe, expect, it } from 'vitest';
import {
  curateOpenCodeModels,
  filterModelsByProvider,
  modelPriceState,
  modelProviders,
  type OpenCodePolicyModel,
} from './model-curation';

const NOW = Date.UTC(2026, 11, 14);
const recent = NOW - 5 * 86_400_000;

function free(providerID: string, id: string, name = id, extra: Partial<OpenCodePolicyModel> = {}): OpenCodePolicyModel {
  return {
    providerID, id, name, cost: { input: 0, output: 0 }, status: 'active', type: 'chat',
    capabilities: { tools: true, input: ['text'] },
    ...extra,
  };
}

function paid(providerID: string, id: string, name = id, extra: Partial<OpenCodePolicyModel> = {}): OpenCodePolicyModel {
  return {
    providerID, id, name, cost: { input: 0.15, output: 0.6 }, status: 'active', type: 'chat',
    capabilities: { tools: true, input: ['text'] },
    ...extra,
  };
}

function strongFree(index: number): OpenCodePolicyModel {
  return free('opencode', `glm-5.3-${index}`, `GLM 5.3 ${index}`, {
    limit: { context: 1_048_576, output: 131_072 }, variants: ['high'], time: { released: recent },
    capabilities: { tools: true, reasoning: true, input: ['text', 'image'] },
  });
}

describe('curateOpenCodeModels', () => {
  it('mantém pagos somente do provedor deepseek e gratuitos dos provedores permitidos', () => {
    const models = [
      free('opencode', 'muse-ember-1.1-free', 'Muse Ember 1.1 Free', { limit: { context: 1_048_576, output: 270_000 }, time: { released: recent } }),
      free('opencode', 'deepseek-v4.1-flash-free', 'DeepSeek V4.1 Flash Free', { limit: { context: 200_000, output: 32_000 }, variants: ['low', 'high'] }),
      paid('opencode', 'deepseek-v4.1-flash', 'DeepSeek V4.1 Flash 1214'),
      paid('deepseek', 'deepseek-flash', 'DeepSeek V4.1 Flash 1214'),
      paid('deepseek', 'deepseek-v4-pro', 'DeepSeek V4 Pro'),
      paid('openrouter', 'deepseek/deepseek-v4.1-flash', 'DeepSeek V4.1 Flash'),
      free('openrouter', 'z-ai/glm-5.3:free', 'GLM 5.3 (free)', { limit: { context: 1_048_576, output: 131_072 }, variants: ['high'], time: { released: NOW - 120 * 86_400_000 } }),
      free('google', 'gemma-4-31b-it', 'Gemma 4 31B IT', { limit: { context: 262_144, output: 32_768 } }),
    ];
    const out = curateOpenCodeModels(models, NOW);
    const ids = out.map((item) => `${item.providerID}/${item.id}`);
    expect(ids).toContain('deepseek/deepseek-flash');
    expect(ids).toContain('deepseek/deepseek-v4-pro');
    expect(ids).not.toContain('opencode/deepseek-v4.1-flash');
    expect(ids).not.toContain('openrouter/deepseek/deepseek-v4.1-flash');
    expect(ids).toContain('opencode/deepseek-v4.1-flash-free');
    expect(ids).toContain('openrouter/z-ai/glm-5.3:free');
    expect(ids).toContain('google/gemma-4-31b-it');
  });

  it('exclui roteadores, modelos minúsculos e especializados', () => {
    const models = [
      free('opencode', 'muse-ember-1.1-free', 'Muse Ember 1.1 Free'),
      free('openrouter', 'openrouter/auto', 'Auto Router'),
      free('openrouter', 'openrouter/free', 'Free Models Router'),
      free('openrouter', 'openrouter/fusion', 'Fusion'),
      free('openrouter', 'openrouter/pareto-code', 'Pareto Code Router'),
      free('openrouter', 'scaledown/toolcall:free', 'Toolcall (free)'),
      free('openrouter', 'liquid/lfm-3-1.7b:free', 'LFM3-1.7B (free)'),
    ];
    expect(curateOpenCodeModels(models, NOW).map((item) => item.id)).toEqual(['muse-ember-1.1-free']);
  });

  it('exclui modelos sem ferramentas (capabilities.tools=false)', () => {
    const models = [
      free('opencode', 'muse-ember-1.1-free', 'Muse Ember 1.1 Free'),
      free('openrouter', 'openrouter/sem-ferramenta:free', 'Sem ferramenta', { capabilities: { tools: false, input: ['text'] } }),
    ];
    expect(curateOpenCodeModels(models, NOW).map((item) => item.id)).toEqual(['muse-ember-1.1-free']);
  });

  it('preserva o mesmo modelo em provedores diferentes para seleção explícita', () => {
    const models = [
      free('opencode', 'muse-ember-1.1-free', 'Muse Ember 1.1 Free'),
      free('openrouter', 'meta/muse-ember-1.1:free', 'Muse Ember 1.1 (free)'),
      free('google', 'gemma-4-31b-it', 'Gemma 4 31B IT'),
      free('openrouter', 'google/gemma-4-31b-it:free', 'Gemma 4 31B (free)'),
    ];
    const out = curateOpenCodeModels(models, NOW);
    expect(out.map((item) => `${item.providerID}/${item.id}`).sort()).toEqual([
      'google/gemma-4-31b-it', 'opencode/muse-ember-1.1-free',
      'openrouter/google/gemma-4-31b-it:free', 'openrouter/meta/muse-ember-1.1:free',
    ].sort());
    expect(filterModelsByProvider(out, 'openrouter')).toHaveLength(2);
  });

  it('não tem teto fixo: todos os gratuitos elegíveis aparecem, com DeepSeek fixado primeiro', () => {
    const high = Array.from({ length: 30 }, (_, index) => strongFree(index));
    const ds = free('opencode', 'deepseek-v4.1-flash-free', 'DeepSeek V4.1 Flash Free');
    const out = curateOpenCodeModels([...high, ds], NOW);
    const freeOut = out.filter((item) => modelPriceState(item) === 'free');
    expect(freeOut).toHaveLength(31);
    expect(freeOut[0].id).toBe('deepseek-v4.1-flash-free');
  });

  it('mantém a ordenação por qualidade e não remove gratuitas fracas quando não há teto', () => {
    const base = Array.from({ length: 14 }, (_, index) => strongFree(index));
    const weakest = free('opencode', 'big-pickle', 'Big Pickle', { time: { released: Date.UTC(2025, 9, 17) } });
    const newcomer = free('opencode', 'tinsel-alpha-free', 'Tinsel Alpha Free', {
      limit: { context: 1_048_576, output: 131_072 }, variants: ['high'], time: { released: recent },
      capabilities: { tools: true, reasoning: true, input: ['text', 'image'] },
    });
    const out = curateOpenCodeModels([...base, weakest, newcomer], NOW);
    expect(out).toHaveLength(16);
    expect(out.map((item) => item.id)).toContain('big-pickle');
    expect(out.map((item) => item.id)).toContain('tinsel-alpha-free');
    expect(out.findIndex((item) => item.id === 'tinsel-alpha-free')).toBeLessThan(out.findIndex((item) => item.id === 'big-pickle'));
  });

  it('preserva preço desconhecido separado dos gratuitos e nunca o classifica como grátis', () => {
    const unknown: OpenCodePolicyModel = {
      providerID: 'openrouter', id: 'sem-preco:free', name: 'Sem preço', status: 'active', type: 'chat',
      capabilities: { tools: true, input: ['text'] },
    };
    const partial: OpenCodePolicyModel = {
      providerID: 'opencode', id: 'custo-parcial', name: 'Custo parcial', cost: { input: 0 }, status: 'active', type: 'chat',
      capabilities: { tools: true, input: ['text'] },
    };
    const out = curateOpenCodeModels([free('opencode', 'muse-ember-1.1-free', 'Muse Ember'), unknown, partial], NOW);
    expect(out.map((item) => item.id)).toContain('sem-preco:free');
    expect(out.map((item) => item.id)).toContain('custo-parcial');
    expect(out.filter((item) => modelPriceState(item) === 'free').map((item) => item.id)).toEqual(['muse-ember-1.1-free']);
    expect(out.filter((item) => modelPriceState(item) === 'unknown').map((item) => item.id).sort()).toEqual(['custo-parcial', 'sem-preco:free']);
  });

  it('permite filtro por provedor mantendo a ordem do catálogo', () => {
    const models = [
      free('opencode', 'deepseek-v4.1-flash-free', 'DeepSeek'),
      free('google', 'gemma-4-31b-it', 'Gemma 31B'),
      free('openrouter', 'z-ai/glm-5.3:free', 'GLM 5.3'),
    ];
    expect(modelProviders(models)).toEqual(['opencode', 'google', 'openrouter']);
    expect(filterModelsByProvider(models, '')).toHaveLength(3);
    expect(filterModelsByProvider(models, 'openrouter').map((item) => item.id)).toEqual(['z-ai/glm-5.3:free']);
    expect(filterModelsByProvider(models, 'google').map((item) => item.id)).toEqual(['gemma-4-31b-it']);
  });
});
