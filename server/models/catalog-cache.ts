// Cache curto do catálogo de modelos: evita repetir consultas lentas ao OpenCode/Worker a cada troca de modelo
// ou tentativa de contingência. Se a consulta falhar, mantém o último catálogo válido dentro da janela de
// tolerância; se o catálogo estiver vencido mas ainda aproveitável, responde na hora e revalida em segundo plano.
export interface CatalogCacheResult<T> {
  value: T;
  source: 'live' | 'cache' | 'stale';
  /** Tempo da consulta ao vivo (0 quando veio direto do cache). */
  elapsedMs: number;
  /** Idade do valor em cache (0 quando acabou de ser consultado). */
  ageMs: number;
}

export interface CatalogCacheOptions<T> {
  /** Por quanto tempo o valor é considerado fresco. */
  ttlMs?: number;
  /** Até quando um valor vencido ainda pode ser servido enquanto revalida ou se a consulta falhar. */
  staleMs?: number;
  /** Consultas ao vivo a partir deste tempo disparam o aviso de lentidão. */
  slowMs?: number;
  now?: () => number;
  /** Só guarda valores aceitos (ex.: catálogo não vazio). */
  accept?: (value: T) => boolean;
  onSlow?: (info: { key: string; elapsedMs: number; value: T }) => void;
  onFallback?: (info: { key: string; ageMs: number; error: unknown; value: T }) => void;
}

interface CatalogEntry<T> {
  value: T;
  at: number;
  refreshing?: Promise<void>;
}

export class ModelCatalogCache<T> {
  private readonly entries = new Map<string, CatalogEntry<T>>();
  private readonly inFlight = new Map<string, Promise<CatalogCacheResult<T>>>();
  private readonly ttlMs: number;
  private readonly staleMs: number;
  private readonly slowMs: number;
  private readonly now: () => number;
  private readonly accept: (value: T) => boolean;
  private readonly onSlow?: CatalogCacheOptions<T>['onSlow'];
  private readonly onFallback?: CatalogCacheOptions<T>['onFallback'];

  constructor(options: CatalogCacheOptions<T> = {}) {
    this.ttlMs = Math.max(0, options.ttlMs ?? 60_000);
    this.staleMs = Math.max(this.ttlMs, options.staleMs ?? 10 * 60_000);
    this.slowMs = Math.max(0, options.slowMs ?? 2_000);
    this.now = options.now ?? Date.now;
    this.accept = options.accept ?? (() => true);
    this.onSlow = options.onSlow;
    this.onFallback = options.onFallback;
  }

  async get(key: string, load: () => Promise<T>): Promise<CatalogCacheResult<T>> {
    const hit = this.entries.get(key);
    const now = this.now();
    if (hit && this.accept(hit.value)) {
      const ageMs = now - hit.at;
      if (ageMs < this.ttlMs) return { value: hit.value, source: 'cache', elapsedMs: 0, ageMs };
      if (ageMs <= this.staleMs) {
        if (!hit.refreshing) {
          const refreshing = this.run(key, load, hit).then(() => undefined, () => undefined).finally(() => {
            const current = this.entries.get(key);
            if (current?.refreshing === refreshing) current.refreshing = undefined;
          });
          hit.refreshing = refreshing;
          void refreshing;
        }
        return { value: hit.value, source: 'stale', elapsedMs: 0, ageMs };
      }
      this.entries.delete(key);
    }
    const pending = this.inFlight.get(key);
    if (pending) return await pending;
    const request = this.run(key, load, undefined).finally(() => this.inFlight.delete(key));
    this.inFlight.set(key, request);
    return await request;
  }

  private async run(key: string, load: () => Promise<T>, stale: CatalogEntry<T> | undefined): Promise<CatalogCacheResult<T>> {
    const started = this.now();
    try {
      const value = await load();
      const elapsedMs = Math.max(0, this.now() - started);
      if (elapsedMs >= this.slowMs) this.onSlow?.({ key, elapsedMs, value });
      if (this.accept(value)) {
        this.entries.set(key, { value, at: this.now() });
        return { value, source: 'live', elapsedMs, ageMs: 0 };
      }
      if (stale && this.accept(stale.value)) {
        return { value: stale.value, source: 'stale', elapsedMs, ageMs: Math.max(0, this.now() - stale.at) };
      }
      return { value, source: 'live', elapsedMs, ageMs: 0 };
    } catch (error) {
      const now = this.now();
      if (stale && this.accept(stale.value) && now - stale.at <= this.staleMs) {
        const ageMs = Math.max(0, now - stale.at);
        this.onFallback?.({ key, ageMs, error, value: stale.value });
        return { value: stale.value, source: 'stale', elapsedMs: Math.max(0, now - started), ageMs };
      }
      throw error;
    }
  }
}
