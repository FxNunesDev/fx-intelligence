import { modelPriceState } from './model-normalize';

export interface SpendModel {
  id: string;
  providerID: string;
  free?: boolean;
  price?: 'free' | 'paid' | 'unknown';
  cost?: { input?: number; output?: number };
}

export interface SpendConsent {
  providerID: string;
  modelID: string;
  maxEstimatedUSD: number;
  estimatedTokens: number;
}

/** Consentimento de uma tentativa, vinculado à conversa e ao preço escolhido. */
export class ConversationSpendAuthorizations {
  private readonly grants = new Map<string, { consent: SpendConsent; input: number; output: number }>();

  authorize(scope: string, model: SpendModel, consent: SpendConsent): boolean {
    const input = model.cost?.input;
    const output = model.cost?.output;
    if (!scope || model.providerID === 'codex' || modelPriceState(model) !== 'paid'
      || model.id !== consent.modelID || model.providerID !== consent.providerID
      || typeof input !== 'number' || typeof output !== 'number'
      || !Number.isFinite(input) || !Number.isFinite(output) || input < 0 || output < 0
      || !Number.isFinite(consent.maxEstimatedUSD) || consent.maxEstimatedUSD <= 0
      || !Number.isSafeInteger(consent.estimatedTokens) || consent.estimatedTokens <= 0
      || Math.max(input, output) * consent.estimatedTokens / 1_000_000 > consent.maxEstimatedUSD) return false;
    this.grants.set(scope, { consent: { ...consent }, input, output });
    return true;
  }

  has(scope: string): boolean { return this.grants.has(scope); }
  revoke(scope: string): void { this.grants.delete(scope); }

  /** Consome antes do envio. Uma resposta perdida nunca reutiliza a autorização. */
  claim<T extends SpendModel>(scope: string, models: readonly T[], failure: { status?: number; fingerprint: string },
    policy: 'auto' | 'paid' | 'free'): T | undefined {
    const grant = this.grants.get(scope);
    if (!grant || policy !== 'auto' || failure.status !== 429 || !failure.fingerprint) return undefined;
    const model = models.find((m) => m.id === grant.consent.modelID && m.providerID === grant.consent.providerID);
    if (!model || modelPriceState(model) !== 'paid' || model.cost?.input !== grant.input || model.cost?.output !== grant.output) return undefined;
    this.grants.delete(scope);
    return model;
  }
}
