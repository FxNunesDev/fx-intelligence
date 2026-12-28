import { describe, expect, it, vi } from 'vitest';
import { setQuiet } from '../log';
import { DeepSeekUsageService, parseDeepSeekBalance } from './deepseek';

setQuiet(true);

describe('saldo da DeepSeek API', () => {
  it('normaliza a resposta de /user/balance', () => {
    expect(
      parseDeepSeekBalance({
        is_available: true,
        balance_infos: [{ currency: 'USD', total_balance: '2.04', granted_balance: '0.00', topped_up_balance: '2.04' }],
      }),
    ).toEqual({
      available: true,
      balances: [{ currency: 'USD', total: '2.04', granted: '0.00', toppedUp: '2.04' }],
    });
    expect(parseDeepSeekBalance({ is_available: false, balance_infos: [] })).toEqual({ available: false, balances: [] });
    expect(parseDeepSeekBalance({ lixo: true })).toBeUndefined();
    expect(parseDeepSeekBalance(null)).toBeUndefined();
  });

  it('consulta com Bearer da chave, guarda o saldo e não expõe a chave no estado', async () => {
    const now = 1_800_000_000_000;
    const fetch = vi.fn(async (_url: string, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer chave-secreta');
      return new Response(
        JSON.stringify({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '2.04' }] }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    const onChange = vi.fn();
    const svc = new DeepSeekUsageService({ resolveKey: async () => 'chave-secreta', fetch: fetch as unknown as typeof globalThis.fetch, now: () => now, onChange });
    await svc.refresh();
    expect(svc.current()).toEqual({ available: true, balances: [{ currency: 'USD', total: '2.04' }], fetchedAt: now });
    expect(JSON.stringify(svc.current())).not.toContain('chave-secreta');
    expect(onChange).toHaveBeenCalledTimes(1);
    // Mesmo saldo não dispara aviso de mudança.
    await svc.refresh();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('sem chave não consulta; erro HTTP mantém o último saldo conhecido', async () => {
    const fetch = vi.fn(async () => new Response('{}', { status: 500 }));
    const noKey = new DeepSeekUsageService({ resolveKey: () => undefined, fetch: fetch as unknown as typeof globalThis.fetch });
    await noKey.refresh();
    expect(noKey.current()).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();

    let fail = false;
    const flaky = new DeepSeekUsageService({
      resolveKey: () => 'k',
      now: () => 1,
      fetch: (async () => (fail ? new Response('{}', { status: 503 }) : new Response(JSON.stringify({ is_available: true, balance_infos: [{ currency: 'USD', total_balance: '5' }] }), { status: 200 }))) as unknown as typeof globalThis.fetch,
    });
    await flaky.refresh();
    expect(flaky.current()?.balances[0]?.total).toBe('5');
    fail = true;
    await flaky.refresh();
    expect(flaky.current()?.balances[0]?.total).toBe('5');
  });
});
