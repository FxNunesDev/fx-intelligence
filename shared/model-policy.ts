// Política de modelos do painel (compartilhada entre servidor e cliente).
// Regras:
// - pagos: somente o provedor `deepseek` (o que o usuário paga hoje pela chave DeepSeek);
// - gratuitos: todos os elegíveis dos provedores permitidos, ordenados por valor (sem teto fixo);
//   qualquer DeepSeek gratuito é obrigatório;
// - preço desconhecido é preservado como desconhecido e bloqueado, nunca classificado como grátis ou pago;
// - nunca exibir roteadores (openrouter/auto, /free, /fusion, /pareto-code), legados ou modelos sem ferramentas.
import { modelFreeState } from './model-normalize';

export interface PolicyModelCost {
  input?: number;
  output?: number;
  cache?: unknown;
}

export interface PolicyModelCapabilities {
  tools?: boolean;
  reasoning?: boolean;
  input?: unknown;
  output?: unknown;
}

export interface OpenCodePolicyModel {
  id: string;
  providerID: string;
  name?: string;
  family?: string;
  free?: boolean;
  cost?: PolicyModelCost | PolicyModelCost[];
  variants?: unknown;
  limit?: { context?: number; output?: number };
  capabilities?: PolicyModelCapabilities;
  time?: { released?: number };
  status?: string;
  enabled?: boolean;
  type?: string;
}

const ALLOWED_FREE_PROVIDERS = new Set(['opencode', 'openrouter', 'google', 'deepseek']);
const EXCLUDED_MODEL_PATTERNS: RegExp[] = [
  /^openrouter\//i,       // roteadores: auto, free, fusion, pareto-code
  /toolcall/i,            // ScaleDown Toolcall (rota especializada)
  /(^|\/)lfm-/i,          // modelos minúsculos 1.7B
  /decider|decision/i,    // modelos de decisão, não de conversa/agente
  /lyria|whisper|(^|\/)tts|embed/i,
];

const FAMILY_TIERS: Array<{ pattern: RegExp; base: number }> = [
  { pattern: /deepseek/i, base: 96 },
  { pattern: /qwen[\s.-]*4[\s.-]*max/i, base: 95 },
  { pattern: /glm[\s.-]*5\.3/i, base: 94 },
  { pattern: /minimax[\s.-]*m3\.1/i, base: 94 },
  { pattern: /subq/i, base: 92 },
  { pattern: /muse-ember/i, base: 91 },
  { pattern: /flint/i, base: 90 },
  { pattern: /tidepool/i, base: 88 },
  { pattern: /iceman/i, base: 86 },
  { pattern: /hy4/i, base: 85 },
  { pattern: /nemotron.*super/i, base: 84 },
  { pattern: /nemotron.*ultra/i, base: 83 },
  { pattern: /nemotron.*lightning/i, base: 82 },
  { pattern: /mimo/i, base: 81 },
  { pattern: /gemma.*31b/i, base: 80 },
  { pattern: /nemotron.*nano/i, base: 78 },
  { pattern: /gemma.*26b/i, base: 76 },
  { pattern: /big-pickle/i, base: 68 },
  { pattern: /tinsel|seaglass|crouton|space-bunny|x-preview|ll-alpha|pulse-alpha|beam|step-5/i, base: 70 },
];

/** `true` custo zero confirmado; `false` custo positivo; `undefined` sem informação de custo. */
function freeState(model: OpenCodePolicyModel): boolean | undefined {
  return modelFreeState({ cost: model.cost, ...(typeof model.free === 'boolean' ? { free: model.free } : {}) });
}

function toolsAllowed(model: OpenCodePolicyModel): boolean {
  return model.capabilities?.tools !== false;
}

function activeAllowed(model: OpenCodePolicyModel): boolean {
  if (model.enabled === false) return false;
  if (model.type && model.type !== 'chat') return false;
  if (model.status && /^(deprecated|disabled|retired|removed)$/i.test(model.status)) return false;
  return true;
}

function excluded(model: OpenCodePolicyModel): boolean {
  const id = model.id.trim();
  return EXCLUDED_MODEL_PATTERNS.some((pattern) => pattern.test(id));
}

/** Chave para deduplicar o mesmo modelo vindo de provedores diferentes (ex.: opencode e openrouter). */
function dedupeKey(model: OpenCodePolicyModel): string {
  const base = (model.id.toLowerCase().split('/').pop() ?? model.id.toLowerCase());
  return base.replace(/:free$/i, '').replace(/-free$/i, '');
}

export function isDeepSeekFree(model: OpenCodePolicyModel): boolean {
  if (freeState(model) !== true) return false;
  return model.providerID === 'deepseek' || /deepseek/i.test(`${model.id} ${model.name ?? ''} ${model.family ?? ''}`);
}

function scoreFree(model: OpenCodePolicyModel, now: number): number {
  const text = `${model.id} ${model.name ?? ''}`;
  const tier = FAMILY_TIERS.find((rule) => rule.pattern.test(text));
  let score = tier?.base ?? 60;
  const released = model.time?.released ?? 0;
  if (released > 0) {
    const ageDays = Math.max(0, (now - released) / 86_400_000);
    if (ageDays <= 30) score += 12;
    else if (ageDays <= 90) score += 6;
    else if (ageDays <= 180) score += 2;
  }
  const context = model.limit?.context ?? 0;
  if (context >= 1_000_000) score += 8;
  else if (context >= 256_000) score += 5;
  else if (context >= 128_000) score += 2;
  const output = model.limit?.output ?? 0;
  if (output >= 131_072) score += 5;
  else if (output >= 32_000) score += 2;
  const reasoning = model.capabilities?.reasoning === true || (Array.isArray(model.variants) && model.variants.length > 0);
  if (reasoning) score += 3;
  const inputs = Array.isArray(model.capabilities?.input) ? model.capabilities.input : [];
  if (inputs.some((value) => typeof value === 'string' && /image|vision|pdf/i.test(value))) score += 3;
  if (model.providerID === 'opencode' || model.providerID === 'google') score += 2;
  if (model.status === 'beta') score -= 1;
  return score;
}

/**
 * Aplica a política ao catálogo recebido do OpenCode (local ou Worker):
 * devolve todos os gratuitos elegíveis (com DeepSeek gratuito garantido), os pagos do provedor
 * DeepSeek e os modelos de preço desconhecido (bloqueados na interface, nunca tratados como grátis).
 */
export function curateOpenCodeModels<T extends OpenCodePolicyModel>(list: T[], now = Date.now()): T[] {
  const paidDeepSeek: T[] = [];
  const freeCandidates: Array<{ model: T; score: number; pinned: boolean }> = [];
  const unknownCandidates: Array<{ model: T; score: number }> = [];
  const paidSeen = new Set<string>();

  for (const model of list) {
    if (!model.id || !model.providerID) continue;
    if (!activeAllowed(model) || !toolsAllowed(model) || excluded(model)) continue;
    const state = freeState(model);
    const provider = model.providerID;
    if (state === true && ALLOWED_FREE_PROVIDERS.has(provider)) {
      const pinned = isDeepSeekFree(model);
      freeCandidates.push({ model, score: scoreFree(model, now) + (pinned ? 1000 : 0), pinned });
      continue;
    }
    if (state === undefined && ALLOWED_FREE_PROVIDERS.has(provider)) {
      unknownCandidates.push({ model, score: scoreFree(model, now) });
      continue;
    }
    if (state === false && provider === 'deepseek') {
      const key = `${provider}/${dedupeKey(model)}`;
      if (paidSeen.has(key)) continue;
      paidSeen.add(key);
      paidDeepSeek.push(model);
    }
  }

  // O mesmo modelo pode estar disponível em provedores diferentes. Preserve cada
  // rota para que o usuário possa escolhê-la e aplicar a política de custo correta.
  const uniqueFree = new Map<string, { model: T; score: number; pinned: boolean }>();
  for (const candidate of freeCandidates) {
    const key = `${candidate.model.providerID}/${dedupeKey(candidate.model)}`;
    const current = uniqueFree.get(key);
    if (!current) { uniqueFree.set(key, candidate); continue; }
    if (candidate.score > current.score) uniqueFree.set(key, candidate);
  }

  // Sem teto fixo: todos os gratuitos elegíveis ficam disponíveis, com DeepSeek gratuito (pinned) primeiro.
  const ranked = [...uniqueFree.values()].sort((a, b) => Number(b.pinned) - Number(a.pinned)
    || b.score - a.score
    || (b.model.time?.released ?? 0) - (a.model.time?.released ?? 0)
    || a.model.id.localeCompare(b.model.id));

  // Preço desconhecido: também deduplicado e ordenado por valor, mas separado dos gratuitos/pagos.
  const uniqueUnknown = new Map<string, { model: T; score: number }>();
  for (const candidate of unknownCandidates) {
    const key = `${candidate.model.providerID}/${dedupeKey(candidate.model)}`;
    const current = uniqueUnknown.get(key);
    if (!current) { uniqueUnknown.set(key, candidate); continue; }
    if (candidate.score > current.score) uniqueUnknown.set(key, candidate);
  }
  const unknown = [...uniqueUnknown.values()].sort((a, b) => b.score - a.score
    || (b.model.time?.released ?? 0) - (a.model.time?.released ?? 0)
    || a.model.id.localeCompare(b.model.id));

  return [...ranked.map((entry) => entry.model), ...paidDeepSeek, ...unknown.map((entry) => entry.model)];
}
