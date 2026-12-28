import { describe, expect, it, vi } from 'vitest';
import { ModelCatalogCache } from './catalog-cache';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

describe('cache do catálogo de modelos', () => {
  it('usa o cache curto dentro do TTL e não repete a consulta lenta', async () => {
    let now = 1_000;
    const cache = new ModelCatalogCache<string[]>({ ttlMs: 60_000, staleMs: 600_000, now: () => now });
    const load = vi.fn(async () => ['modelo']);
    expect(await cache.get('dir', load)).toMatchObject({ value: ['modelo'], source: 'live', elapsedMs: 0 });
    now += 5_000;
    expect(await cache.get('dir', load)).toMatchObject({ value: ['modelo'], source: 'cache', ageMs: 5_000 });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('agrupa chamadas simultâneas em uma única consulta (single-flight)', async () => {
    let now = 1_000;
    const gate = deferred<string[]>();
    const cache = new ModelCatalogCache<string[]>({ ttlMs: 60_000, now: () => now });
    const load = vi.fn(() => gate.promise);
    const first = cache.get('dir', load);
    const second = cache.get('dir', load);
    gate.resolve(['a', 'b']);
    const [a, b] = await Promise.all([first, second]);
    expect(a.value).toEqual(['a', 'b']);
    expect(b.value).toEqual(['a', 'b']);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('responde com catálogo vencido na hora e revalida em segundo plano', async () => {
    let now = 1_000;
    const next = deferred<string[]>();
    const cache = new ModelCatalogCache<string[]>({ ttlMs: 60_000, staleMs: 600_000, now: () => now });
    const load = vi.fn()
      .mockResolvedValueOnce(['antigo'])
      .mockImplementationOnce(() => next.promise);
    expect((await cache.get('dir', load)).value).toEqual(['antigo']);
    now += 61_000;
    const stale = await cache.get('dir', load);
    expect(stale).toMatchObject({ value: ['antigo'], source: 'stale', elapsedMs: 0, ageMs: 61_000 });
    expect(load).toHaveBeenCalledTimes(2);
    next.resolve(['novo']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    now += 1_000;
    const fresh = await cache.get('dir', load);
    expect(fresh).toMatchObject({ value: ['novo'], source: 'cache' });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('mantém o último catálogo válido quando a revalidação falha, registrando o erro sem credenciais', async () => {
    let now = 1_000;
    const fallbacks: Array<{ ageMs: number; error: unknown }> = [];
    const cache = new ModelCatalogCache<string[]>({
      ttlMs: 60_000,
      staleMs: 600_000,
      now: () => now,
      onFallback: (info) => fallbacks.push({ ageMs: info.ageMs, error: info.error }),
    });
    const load = vi.fn()
      .mockResolvedValueOnce(['antigo'])
      .mockRejectedValue(new Error('HTTP 503'));
    expect((await cache.get('dir', load)).value).toEqual(['antigo']);
    now += 61_000;
    // Chamada vencida devolve o cache na hora e revalida em segundo plano; a falha mantém o catálogo antigo.
    expect(await cache.get('dir', load)).toMatchObject({ value: ['antigo'], source: 'stale' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fallbacks).toHaveLength(1);
    expect(fallbacks[0]?.error).toBeInstanceOf(Error);
    expect(fallbacks[0]?.ageMs).toBe(61_000);
    expect(await cache.get('dir', load)).toMatchObject({ value: ['antigo'], source: 'stale' });
  });

  it('não guarda catálogo vazio e registra lentidão acima do limite', async () => {
    let now = 1_000;
    const slow = vi.fn();
    const cache = new ModelCatalogCache<string[]>({
      ttlMs: 60_000,
      slowMs: 2_000,
      accept: (value) => value.length > 0,
      now: () => now,
      onSlow: slow,
    });
    const load = vi.fn(async () => { now += 2_500; return ['ok']; });
    const first = await cache.get('dir', load);
    expect(first).toMatchObject({ value: ['ok'], source: 'live', elapsedMs: 2_500 });
    expect(slow).toHaveBeenCalledWith(expect.objectContaining({ key: 'dir', elapsedMs: 2_500 }));
    const empty = vi.fn(async () => [] as string[]);
    expect((await cache.get('empty', empty)).value).toEqual([]);
    expect((await cache.get('empty', empty)).value).toEqual([]);
    expect(empty).toHaveBeenCalledTimes(2);
  });
});
