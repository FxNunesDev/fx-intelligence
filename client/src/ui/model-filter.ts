// Apresentação pura do catálogo de modelos: preço explícito (grátis/pago/desconhecido),
// filtro por provedor e verificação do modelo atualmente selecionado.
import { tr } from '../../../shared/i18n';
import { modelPilotRecommendations } from '../../../shared/model-recommendations';
import {
  filterModelsByProvider,
  modelPriceState,
  modelProviders,
  type ModelPriceState,
} from '../../../shared/model-normalize';

export interface DisplayModelCost {
  input?: number;
  output?: number;
}

export interface DisplayModel {
  id: string;
  providerID: string;
  name?: string;
  free?: boolean;
  cost?: DisplayModelCost;
  price?: ModelPriceState;
}

/** Preço do modelo: usa a classificação normalizada quando existe e deriva do custo/flag quando não. */
export function priceStateOf(model: Partial<DisplayModel>): ModelPriceState {
  if (model.price === 'free' || model.price === 'paid' || model.price === 'unknown') return model.price;
  return modelPriceState({
    ...(model.cost ? { cost: model.cost } : {}),
    ...(typeof model.free === 'boolean' ? { free: model.free } : {}),
  });
}

/** Texto curto de preço para opções e títulos; preço desconhecido aparece como desconhecido. */
export function modelPriceText(model: DisplayModel): string {
  const state = priceStateOf(model);
  if (state === 'free') return tr('grátis');
  if (state === 'unknown') return tr('preço desconhecido');
  const input = model.cost?.input;
  const output = model.cost?.output;
  if (typeof input === 'number' || typeof output === 'number') {
    return `US$ ${input ?? '-'} / ${output ?? '-'}`;
  }
  return tr('pago');
}

/** Rótulo completo de uma opção do catálogo; recomendações do piloto só aparecem em modelo gratuito confirmado. */
export function modelDisplayLabel(model: DisplayModel): string {
  const name = model.name?.trim() || model.id;
  return `${name} · ${model.providerID} · ${modelPriceText(model)}`;
}

/** Prioriza as opções gratuitas do piloto sem acrescentar avisos ao seletor. */
export function prioritizeModels<T extends DisplayModel>(models: readonly T[]): T[] {
  const rank = (model: T): number => {
    if (priceStateOf(model) !== 'free') return 99;
    const matches = modelPilotRecommendations(model);
    if (matches.some((r) => r.function === 'programacao' && r.kind === 'preference')) return 0;
    if (matches.some((r) => r.function === 'investigacao' && r.kind === 'preference')) return 1;
    return matches.length ? 2 : 3;
  };
  return [...models].sort((a, b) => rank(a) - rank(b));
}

/** Opções do filtro de provedor (vazio = todos). */
export function providerFilterOptions(models: readonly DisplayModel[]): Array<{ id: string; label: string }> {
  return [
    { id: '', label: tr('Todos os provedores') },
    ...modelProviders(models).map((id) => ({ id, label: id })),
  ];
}

export function filterModels<T extends DisplayModel>(models: readonly T[], provider?: string): T[] {
  return filterModelsByProvider(models, provider);
}

export interface PriceGroups<T extends DisplayModel> {
  free: T[];
  paid: T[];
  unknown: T[];
}

export function groupModelsByPrice<T extends DisplayModel>(models: readonly T[]): PriceGroups<T> {
  const free: T[] = [];
  const paid: T[] = [];
  const unknown: T[] = [];
  for (const model of models) {
    const state = priceStateOf(model);
    if (state === 'free') free.push(model);
    else if (state === 'paid') paid.push(model);
    else unknown.push(model);
  }
  return { free: prioritizeModels(free), paid, unknown };
}

/** Modelo selecionado ainda existe no catálogo (mesmo provedor quando informado). */
export function isModelAvailable(models: readonly DisplayModel[], id: string | undefined, providerID?: string): boolean {
  if (!id) return false;
  return models.some((model) => model.id === id && (!providerID || model.providerID === providerID));
}

export function findModelOption(models: readonly DisplayModel[], id: string | undefined, providerID?: string): DisplayModel | undefined {
  if (!id) return undefined;
  return models.find((model) => model.id === id && (!providerID || model.providerID === providerID));
}

export function unavailableModelLabel(model: string | undefined): string {
  return tr('Modelo atual indisponível no catálogo: {0}', [model || tr('não informado')]);
}
