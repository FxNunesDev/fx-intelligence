// Normalização única dos catálogos de modelos (OpenCode e Codex).
// O catálogo cru do OpenCode/Worker muda de formato entre versões (cost objeto ou array,
// variants como string ou objeto, free ausente). Servidor e cliente passam por aqui para
// que todas as telas mostrem os mesmos nomes, o mesmo grátis/pago e os mesmos níveis.

export interface NormalizedModelCost {
  input?: number;
  output?: number;
  cache?: { read?: number; write?: number };
}

export interface ModelLike {
  id: string;
  providerID: string;
  name?: string;
  free?: boolean;
  cost?: unknown;
  variants?: unknown;
}

export type ModelPriceState = 'free' | 'paid' | 'unknown';

export interface NormalizedOpenCodeModel {
  id: string;
  providerID: string;
  name: string;
  cost?: NormalizedModelCost;
  free: boolean;
  /** Preço explícito: gratuito confirmado, pago confirmado ou desconhecido (nunca vira grátis). */
  price: ModelPriceState;
  variants?: string[];
}

export interface NormalizedCodexModel {
  id: string;
  name: string;
  defaultEffort?: string;
  efforts: string[];
}

function costRows(cost: unknown): Array<Record<string, unknown>> {
  if (!cost) return [];
  if (Array.isArray(cost)) return cost.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object');
  return typeof cost === 'object' ? [cost as Record<string, unknown>] : [];
}

/** Custo normalizado (objeto ou lista), preservando zero. */
export function normalizeModelCost(cost: unknown): NormalizedModelCost | undefined {
  const rows = costRows(cost);
  if (!rows.length) return undefined;
  const inputs = rows.map((row) => row.input);
  const outputs = rows.map((row) => row.output);
  const allInputs = inputs.every((value) => typeof value === 'number');
  const allOutputs = outputs.every((value) => typeof value === 'number');
  // Preserva uma tarifa positiva mesmo quando outra linha tem dados incompletos.
  const positive = (values: unknown[]) => values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0);
  const positiveInputs = positive(inputs);
  const positiveOutputs = positive(outputs);
  const allReads = rows.every((row) => {
    const cache = row.cache;
    return !!cache && typeof cache === 'object' && typeof (cache as Record<string, unknown>).read === 'number';
  });
  const allWrites = rows.every((row) => !!row.cache && typeof row.cache === 'object'
    && typeof (row.cache as Record<string, unknown>).write === 'number');
  const cacheValues = (key: 'read' | 'write') => rows.map((row) => row.cache && typeof row.cache === 'object' ? (row.cache as Record<string, unknown>)[key] : undefined);
  const positiveReads = positive(cacheValues('read'));
  const positiveWrites = positive(cacheValues('write'));
  const cache = allReads || allWrites || positiveReads.length || positiveWrites.length ? {
    ...(allReads || positiveReads.length ? { read: Math.max(...(allReads ? cacheValues('read') as number[] : positiveReads)) } : {}),
    ...(allWrites || positiveWrites.length ? { write: Math.max(...(allWrites ? cacheValues('write') as number[] : positiveWrites)) } : {}),
  } : undefined;
  const out: NormalizedModelCost = {};
  if (allInputs || positiveInputs.length) out.input = Math.max(...(allInputs ? inputs as number[] : positiveInputs));
  if (allOutputs || positiveOutputs.length) out.output = Math.max(...(allOutputs ? outputs as number[] : positiveOutputs));
  if (cache) out.cache = cache;
  return Object.keys(out).length ? out : undefined;
}

/** `true` custo zero confirmado; `false` custo positivo; `undefined` sem informação completa de preço. */
export function modelFreeState(model: Pick<ModelLike, 'cost' | 'free'>): boolean | undefined {
  // Uma tarifa de cache positiva também representa custo, mesmo com entrada/saída zero.
  if (costRows(model.cost).some((row) => {
    const cache = row.cache;
    return !!cache && typeof cache === 'object'
      && ['read', 'write'].some((key) => typeof (cache as Record<string, unknown>)[key] === 'number'
        && ((cache as Record<string, number>)[key] ?? 0) > 0);
  })) return false;
  const cost = normalizeModelCost(model.cost);
  if (cost) {
    const hasInput = typeof cost.input === 'number';
    const hasOutput = typeof cost.output === 'number';
    if ((hasInput && cost.input! > 0) || (hasOutput && cost.output! > 0)) return false;
    // Só confirma custo zero quando entrada e saída foram informadas como zero; custo parcial é desconhecido.
    if (hasInput && hasOutput && cost.input === 0 && cost.output === 0) return true;
  }
  if (typeof model.free === 'boolean') return model.free;
  return undefined;
}

/** Classifica o preço em gratuito confirmado, pago confirmado ou desconhecido (nunca inventa gratuidade). */
export function modelPriceState(model: Pick<ModelLike, 'cost' | 'free'>): ModelPriceState {
  const state = modelFreeState(model);
  return state === true ? 'free' : state === false ? 'paid' : 'unknown';
}

const PROVIDER_ORDER = ['opencode', 'google', 'deepseek', 'openrouter'];

/** Provedores presentes no catálogo, com os diretos primeiro e os demais em ordem alfabética. */
export function modelProviders(models: ReadonlyArray<{ providerID: string }>): string[] {
  const present = [...new Set(models.map((model) => model.providerID).filter(Boolean))];
  return present.sort((a, b) => {
    const ai = PROVIDER_ORDER.indexOf(a);
    const bi = PROVIDER_ORDER.indexOf(b);
    if (ai !== -1 || bi !== -1) return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
    return a.localeCompare(b);
  });
}

/** Filtra por provedor; vazio/ausente mantém o catálogo inteiro na ordem recebida. */
export function filterModelsByProvider<T extends { providerID: string }>(models: readonly T[], provider?: string): T[] {
  const wanted = (provider ?? '').trim();
  return wanted ? models.filter((model) => model.providerID === wanted) : [...models];
}

/** Variantes de raciocínio como lista de ids (aceita string ou `{ id }`, ignora `none`). */
export function normalizeModelVariants(variants: unknown): string[] {
  if (!Array.isArray(variants)) return [];
  return [...new Set(variants.flatMap((variant) => {
    const value = typeof variant === 'string'
      ? variant
      : variant && typeof variant === 'object' ? (variant as { id?: unknown }).id : undefined;
    return typeof value === 'string' && value && value !== 'none' ? [value] : [];
  }))];
}

/** Modelo OpenCode no formato público único usado por todas as telas. */
export function normalizeOpenCodeModel(model: ModelLike): NormalizedOpenCodeModel {
  const cost = normalizeModelCost(model.cost);
  const variants = normalizeModelVariants(model.variants);
  const price = modelPriceState(model);
  return {
    id: model.id,
    providerID: model.providerID,
    name: typeof model.name === 'string' && model.name ? model.name : model.id,
    ...(cost ? { cost } : {}),
    free: price === 'free',
    price,
    ...(variants.length ? { variants } : {}),
  };
}

export function normalizeOpenCodeModels(models: unknown[]): NormalizedOpenCodeModel[] {
  return models.flatMap((value) => {
    if (!value || typeof value !== 'object') return [];
    const model = value as Partial<ModelLike>;
    if (typeof model.id !== 'string' || !model.id || typeof model.providerID !== 'string' || !model.providerID) return [];
    return [normalizeOpenCodeModel({ ...model, id: model.id, providerID: model.providerID })];
  });
}

/** Modelo Codex no formato público único (id, nome, nível padrão e níveis suportados). */
export function normalizeCodexModels(models: unknown[]): NormalizedCodexModel[] {
  return models.flatMap((value) => {
    if (!value || typeof value !== 'object') return [];
    const item = value as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id : '';
    if (!id) return [];
    const efforts = Array.isArray(item.efforts)
      ? [...new Set(item.efforts.filter((entry): entry is string => typeof entry === 'string' && !!entry))]
      : [];
    const defaultEffort = typeof item.defaultEffort === 'string' && item.defaultEffort ? item.defaultEffort : undefined;
    return [{
      id,
      name: typeof item.name === 'string' && item.name ? item.name : id,
      ...(defaultEffort ? { defaultEffort } : {}),
      efforts,
    }];
  });
}

/** Nível efetivo: pedido quando suportado; senão o padrão do modelo; senão o primeiro nível. */
export function resolveModelEffort(model: Pick<NormalizedCodexModel, 'efforts' | 'defaultEffort'> | undefined, preferred?: string): string {
  const levels = model?.efforts ?? [];
  if (!levels.length) return '';
  if (preferred && levels.includes(preferred)) return preferred;
  if (model?.defaultEffort && levels.includes(model.defaultEffort)) return model.defaultEffort;
  return levels[0] ?? '';
}

/** IDs como 'codex' / 'auto' / vazio significam "padrão do CLI", nunca um modelo literal. */
export function realCodexModelId(value: string | undefined): string {
  const id = (value ?? '').trim();
  if (!id || /^(codex|auto|padr[aã]o)$/i.test(id)) return '';
  return id;
}

/**
 * Resolve uma escolha de Codex para modelo + nível concretos usando o catálogo real.
 * "Padrão do Codex" vira o primeiro modelo do catálogo e o defaultEffort dele.
 */
export function resolveCodexSelection(
  models: ReadonlyArray<Pick<NormalizedCodexModel, 'id' | 'defaultEffort' | 'efforts'>>,
  modelId?: string,
  preferredEffort?: string,
): { modelID: string; effort: string } | undefined {
  const wanted = realCodexModelId(modelId);
  const chosen = (wanted ? models.find((item) => item.id === wanted) : undefined) ?? models[0];
  if (!chosen) return undefined;
  return { modelID: chosen.id, effort: resolveModelEffort(chosen, preferredEffort) };
}

/** Rótulo amigável para IDs de modelo; usa o nome do catálogo quando conhecido. */
export function friendlyModelLabel(id: string | undefined, name?: string): string {
  const raw = (id ?? '').trim();
  if (!raw || /^(codex|auto)$/i.test(raw)) return 'Padrão do Codex';
  if (name && name.trim()) return name.trim();
  const known: Record<string, string> = {
    sonnet: 'Sonnet',
    opus: 'Opus',
    fable: 'Fable',
    'deepseek-v4.1-flash-free': 'DeepSeek V4.1 Flash Free',
    'deepseek-flash': 'DeepSeek V4.1 Flash 1214',
    'deepseek-v4-pro': 'DeepSeek V4 Pro',
    'muse-ember-1.1-free': 'Muse Ember 1.1 Free',
    'subq-savant-1.4-free': 'SubQ Savant 1.4 Free',
    'flint-v1.1-free': 'Flint 1.1 Free',
    'tidepool-alpha-free': 'Tidepool Alpha Free',
    'hy4-flash-free': 'Hy4 flash Free',
    'iceman-free': 'Iceman Free',
    'nemotron-3.5-super-vl-free': 'Nemotron 3.5 Super VL Free',
    'nemotron-3.5-lightning-free': 'Nemotron 3.5 Lightning Free',
    'mimo-v2.6-flash-free': 'MiMo-V2.6-Flash Free',
    'big-pickle': 'Big Pickle',
    'z-ai/glm-5.3:free': 'GLM 5.3 (free)',
    'nvidia/nemotron-3-ultra-550b-a55b:free': 'Nemotron 3 Ultra (free)',
    'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free': 'Nemotron 3 Nano Omni (free)',
    'gemma-4-31b-it': 'Gemma 4 31B IT',
    'gemma-4-26b-a4b-it': 'Gemma 4 26B A4B IT',
    'gpt-6.3-astra': 'GPT-6.3-Astra',
    'gpt-6.2-sol': 'GPT-6.2-Sol',
    'gpt-6.2-astra': 'GPT-6.2-Astra',
    'gpt-6.1-terra': 'GPT-6.1 Terra',
    'gpt-6.1-sol': 'GPT-6.1-Sol',
    'gpt-6-astra': 'GPT-6-Astra',
    'gpt-6-sol': 'GPT-6-Sol',
    'gpt-6-luna': 'GPT-6-Luna',
    'gpt-5.6-luna': 'GPT-5.6-Luna',
  };
  if (known[raw]) return known[raw];
  if (/[A-Z]/.test(raw) || /\s/.test(raw)) return raw;
  return raw;
}
