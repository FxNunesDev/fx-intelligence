// Escolha de modelo de contingência sem surpresa de custo.
// Fallback automático só pode escolher modelo gratuito confirmado; modelo pago exige autorização explícita.
import { modelPriceState } from './model-normalize';

export interface FallbackModel {
  id: string;
  providerID: string;
  name?: string;
  free?: boolean;
  cost?: unknown;
}

function sameModel(model: FallbackModel, current: FallbackModel | undefined): boolean {
  return !!current && model.id === current.id && model.providerID === current.providerID;
}

/** Outra opção gratuita confirmada (nunca paga e nunca preço desconhecido). */
export function pickFreeFallback<T extends FallbackModel>(models: readonly T[], current?: FallbackModel): T | undefined {
  return models.find((model) => !sameModel(model, current) && modelPriceState(model as { cost?: unknown; free?: boolean }) === 'free');
}

export function fallbackModelKey(model: Pick<FallbackModel, 'id' | 'providerID'>): string {
  return `${model.providerID}/${model.id}`;
}

/** Prefere uma rota de outro provedor, preservando a ordem do catálogo em cada grupo. */
export function pickDiverseFreeFallback<T extends FallbackModel>(models: readonly T[], current: FallbackModel | undefined, excluded: ReadonlySet<string> = new Set()): T | undefined {
  const eligible = models.filter((model) => !sameModel(model, current)
    && !excluded.has(fallbackModelKey(model)) && modelPriceState(model) === 'free');
  return eligible.find((model) => current && model.providerID !== current.providerID) ?? eligible[0];
}

/**
 * Próximo passo da contingência automática por limite (429): registra a tentativa para o modelo atual e
 * escolhe uma gratuita confirmada de outro provedor quando possível. Nunca devolve paga ou preço desconhecido.
 */
export function claimFreeFallback<T extends FallbackModel>(
  models: readonly T[],
  current: FallbackModel | undefined,
  attempts: FreeFallbackAttempts,
  scope: string,
  fingerprint: string,
  now = Date.now(),
): T | undefined {
  if (!current || modelPriceState(current) !== 'free') return undefined;
  if (!attempts.claim(scope, fingerprint, current, now)) return undefined;
  return pickDiverseFreeFallback(models, current, attempts.excluded(scope));
}

/** Limita a recuperação automática por sessão. O estado é transitório e não autoriza gastos. */
export class FreeFallbackAttempts {
  private readonly scopes = new Map<string, { since: number; fingerprints: Set<string>; failed: Set<string>; providers: Set<string>; count: number }>();
  constructor(private readonly maxAttempts = 3, private readonly windowMs = 300_000) {}

  claim(scope: string, fingerprint: string, current: FallbackModel, now = Date.now()): boolean {
    for (const [key, value] of this.scopes) {
      if (now < value.since || now - value.since >= this.windowMs) this.scopes.delete(key);
    }
    let entry = this.scopes.get(scope);
    if (!entry || now < entry.since || now - entry.since >= this.windowMs) {
      if (this.scopes.size >= 512) return false;
      entry = { since: now, fingerprints: new Set(), failed: new Set(), providers: new Set(), count: 0 };
      this.scopes.set(scope, entry);
    }
    if (entry.count >= this.maxAttempts || entry.fingerprints.has(fingerprint)) return false;
    entry.fingerprints.add(fingerprint);
    entry.failed.add(fallbackModelKey(current));
    entry.providers.add(current.providerID);
    entry.count++;
    return true;
  }

  excluded(scope: string): ReadonlySet<string> {
    return this.scopes.get(scope)?.failed ?? new Set();
  }

  /** Estado local observado, sem estimar cotas externas. */
  status(scope: string, now = Date.now()): { attempts: number; remaining: number; providers: string[] } {
    const entry = this.scopes.get(scope);
    if (!entry || now < entry.since || now - entry.since >= this.windowMs) {
      return { attempts: 0, remaining: this.maxAttempts, providers: [] };
    }
    return { attempts: entry.count, remaining: Math.max(0, this.maxAttempts - entry.count), providers: [...entry.providers] };
  }
}

/** DeepSeek pago confirmado; usado apenas após autorização explícita do usuário. */
export function pickPaidDeepSeek<T extends FallbackModel>(models: readonly T[], current?: FallbackModel): T | undefined {
  return models.find((model) => model.providerID === 'deepseek'
    && !sameModel(model, current)
    && modelPriceState(model as { cost?: unknown; free?: boolean }) === 'paid');
}

/**
 * Fallback de falha: sem autorização, devolve apenas gratuita alternativa; com autorização,
 * prefere a DeepSeek paga e deixa a gratuita como segunda opção.
 */
export function pickFallbackModel<T extends FallbackModel>(models: readonly T[], current: FallbackModel | undefined, options: { allowPaid?: boolean } = {}): T | undefined {
  if (options.allowPaid) {
    const paid = pickPaidDeepSeek(models, current);
    if (paid) return paid;
  }
  return pickFreeFallback(models, current);
}
