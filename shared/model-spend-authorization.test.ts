import { describe, expect, it } from 'vitest';
import { ConversationSpendAuthorizations } from './model-spend-authorization';

const paid = { id: 'flash', providerID: 'deepseek', free: false, cost: { input: 0.15, output: 0.6 } };
const consent = { modelID: 'flash', providerID: 'deepseek', maxEstimatedUSD: 0.01, estimatedTokens: 10_000 };
const failure = { status: 429, fingerprint: 'turn-1' };

describe('autorização pontual de contingência paga', () => {
  it('vincula a conversa e consome uma única vez antes do envio', () => {
    const grants = new ConversationSpendAuthorizations();
    expect(grants.authorize('a', paid, consent)).toBe(true);
    expect(grants.claim('b', [paid], failure, 'auto')).toBeUndefined();
    expect(grants.claim('a', [paid], failure, 'auto')).toBe(paid);
    expect(grants.claim('a', [paid], failure, 'auto')).toBeUndefined();
  });
  it('bloqueia só grátis, erro ambíguo e preço alterado', () => {
    const grants = new ConversationSpendAuthorizations();
    grants.authorize('a', paid, consent);
    expect(grants.claim('a', [paid], failure, 'free')).toBeUndefined();
    expect(grants.claim('a', [paid], { status: 503, fingerprint: 'x' }, 'auto')).toBeUndefined();
    expect(grants.claim('a', [paid], { fingerprint: '429 em texto' }, 'auto')).toBeUndefined();
    expect(grants.claim('a', [{ ...paid, cost: { input: 1, output: 2 } }], failure, 'auto')).toBeUndefined();
    grants.revoke('a');
    expect(grants.has('a')).toBe(false);
  });
  it('exige modelo e provedor explícitos, preço conhecido e orçamento estimado compatível', () => {
    const grants = new ConversationSpendAuthorizations();
    expect(grants.authorize('a', paid, { ...consent, providerID: 'outro' })).toBe(false);
    expect(grants.authorize('a', { ...paid, cost: { input: 0.15 } }, consent)).toBe(false);
    expect(grants.authorize('a', { ...paid, providerID: 'codex' }, { ...consent, providerID: 'codex' })).toBe(false);
    expect(grants.authorize('a', paid, { ...consent, maxEstimatedUSD: 0.000001 })).toBe(false);
    expect(grants.authorize('a', paid, { ...consent, estimatedTokens: NaN })).toBe(false);
  });
});
