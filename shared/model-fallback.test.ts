import { describe, expect, it } from 'vitest';
import { claimFreeFallback, fallbackModelKey, FreeFallbackAttempts, pickDiverseFreeFallback, pickFallbackModel, pickFreeFallback, pickPaidDeepSeek } from './model-fallback';

const models = [
  { id: 'muse-ember-1.1-free', providerID: 'opencode', free: true, cost: { input: 0, output: 0 } },
  { id: 'outra-free', providerID: 'openrouter', free: true, cost: { input: 0, output: 0 } },
  { id: 'deepseek-flash', providerID: 'deepseek', free: false, cost: { input: 0.15, output: 0.6 } },
  { id: 'sem-preco', providerID: 'opencode', free: false },
];

describe('fallback de modelo', () => {
  const current = models[0];

  it('sem autorização nunca escolhe modelo pago (nem preço desconhecido)', () => {
    const choice = pickFallbackModel(models, current, { allowPaid: false });
    expect(choice?.id).toBe('outra-free');
    expect(pickFallbackModel([models[2], models[3]], current, { allowPaid: false })).toBeUndefined();
  });

  it('fallback gratuito ignora o modelo atual e prioriza apenas preço zero confirmado', () => {
    expect(pickFreeFallback(models, current)?.id).toBe('outra-free');
    expect(pickFreeFallback(models, undefined)?.id).toBe('muse-ember-1.1-free');
    expect(pickFreeFallback([models[3]], current)).toBeUndefined();
  });

  it('modelo pago só é escolhido com autorização explícita e é DeepSeek pago confirmado', () => {
    expect(pickPaidDeepSeek(models, current)?.id).toBe('deepseek-flash');
    expect(pickPaidDeepSeek([models[3]], current)).toBeUndefined();
    expect(pickFallbackModel(models, current, { allowPaid: true })?.id).toBe('deepseek-flash');
  });
});

describe('contingência por provedor', () => {
  const current = models[0];
  const sameProvider = { id: 'subq-free', providerID: 'opencode', cost: { input: 0, output: 0 } };
  it('prefere outra rota gratuita sem aceitar preço pago ou desconhecido', () => {
    expect(pickDiverseFreeFallback([current, sameProvider, models[2], models[3], models[1]], current)).toBe(models[1]);
    expect(pickDiverseFreeFallback([current, sameProvider], current)).toBe(sameProvider);
    expect(pickDiverseFreeFallback([current, models[2], models[3]], current)).toBeUndefined();
  });
  it('exclui modelos que falharam e mantém a ordem dos demais', () => {
    expect(pickDiverseFreeFallback([current, sameProvider, models[1]], current, new Set([fallbackModelKey(models[1])]))).toBe(sameProvider);
  });
  it('limita tentativas por sessão, evita repetir o mesmo erro e expira a janela', () => {
    const attempts = new FreeFallbackAttempts(2, 1000);
    expect(attempts.claim('a', 'erro1', current, 100)).toBe(true);
    expect(attempts.claim('a', 'erro1', current, 101)).toBe(false);
    expect(attempts.claim('a', 'erro2', models[1], 102)).toBe(true);
    expect(attempts.claim('a', 'erro3', sameProvider, 103)).toBe(false);
    expect(attempts.excluded('a').has(fallbackModelKey(current))).toBe(true);
    expect(attempts.claim('b', 'erro1', current, 103)).toBe(true);
    expect(attempts.claim('a', 'erro1', current, 1100)).toBe(true);
    expect(attempts.excluded('a').has(fallbackModelKey(models[1]))).toBe(false);
  });
  it('expõe apenas tentativas locais e provedores observados até expirar', () => {
    const attempts = new FreeFallbackAttempts(3, 1000);
    attempts.claim('a', 'erro1', current, 100);
    attempts.claim('a', 'erro2', models[1], 101);
    expect(attempts.status('a', 102)).toEqual({ attempts: 2, remaining: 1, providers: ['opencode', 'openrouter'] });
    expect(attempts.status('a', 1100)).toEqual({ attempts: 0, remaining: 3, providers: [] });
  });

  it('429 no OpenCode escolhe gratuita do OpenRouter; 429 no OpenRouter esgota e bloqueia; DeepSeek paga só com autorização', () => {
    const attempts = new FreeFallbackAttempts(3, 60_000);
    const catalog = [
      { id: 'deepseek-v4.1-flash-free', providerID: 'opencode', free: true, cost: { input: 0, output: 0 } },
      { id: 'z-ai/glm-5.3:free', providerID: 'openrouter', free: true, cost: { input: 0, output: 0 } },
      { id: 'deepseek-flash', providerID: 'deepseek', free: false, cost: { input: 0.15, output: 0.6 } },
      { id: 'sem-preco', providerID: 'openrouter', free: false },
    ];
    const openCodeFree = catalog[0];
    const openRouterFree = catalog[1];
    // 1) Limite no modelo gratuito do OpenCode: vai para a gratuita do OpenRouter (outro provedor).
    const first = claimFreeFallback(catalog, openCodeFree, attempts, 'sessao-1', '429:opencode:free-limit', 100);
    expect(first).toBe(openRouterFree);
    expect(attempts.excluded('sessao-1').has(fallbackModelKey(openCodeFree))).toBe(true);
    // 2) Limite também na gratuita do OpenRouter: sem outra gratuita, bloqueia (não escolhe paga/desconhecida).
    const second = claimFreeFallback(catalog, first, attempts, 'sessao-1', '429:openrouter:free-limit', 200);
    expect(second).toBeUndefined();
    expect(attempts.excluded('sessao-1').has(fallbackModelKey(openCodeFree))).toBe(true);
    expect(attempts.excluded('sessao-1').has(fallbackModelKey(openRouterFree))).toBe(true);
    expect(pickDiverseFreeFallback(catalog, first, attempts.excluded('sessao-1'))).toBeUndefined();
    expect(pickFallbackModel([catalog[2], catalog[3]], first, { allowPaid: false })).toBeUndefined();
    // 3) DeepSeek paga só é escolhida com autorização explícita.
    expect(pickFallbackModel(catalog, first, { allowPaid: true })?.id).toBe('deepseek-flash');
    expect(pickPaidDeepSeek(catalog, first)?.id).toBe('deepseek-flash');
  });
});
