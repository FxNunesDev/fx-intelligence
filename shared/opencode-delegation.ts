import { modelPriceState, type ModelLike, type ModelPriceState } from './model-normalize';

export interface DelegationModelPreference {
  id?: string;
  providerID?: string;
  /**
   * Permite herdar um modelo pago já em uso pela sessão de origem do agente.
   * A delegação é uma continuação do mesmo agente/projeto; não deve trocar sozinha
   * para um modelo gratuito nem falhar só porque o catálogo não tem gratuito.
   */
  inheritPaid?: boolean;
}

type DelegationModel = Pick<ModelLike, 'id' | 'providerID' | 'cost' | 'free'> & { price?: ModelPriceState };

function priceOf(model: DelegationModel): ModelPriceState {
  return model.price === 'free' || model.price === 'paid' || model.price === 'unknown'
    ? model.price
    : modelPriceState(model);
}

/** Escolhe o modelo de uma sessão isolada da Diretoria (OpenCode local). */
export function selectOpenCodeDelegationModel<T extends DelegationModel>(
  models: readonly T[],
  preferred?: DelegationModelPreference,
): T | undefined {
  const preferredModel = preferred?.id
    ? models.find((model) => model.id === preferred.id && (!preferred.providerID || model.providerID === preferred.providerID))
    : undefined;
  const preferredPrice = preferredModel ? priceOf(preferredModel) : undefined;
  const canInherit = preferredPrice === 'free' || (preferred?.inheritPaid === true && preferredPrice === 'paid');
  return (canInherit ? preferredModel : undefined)
    ?? models.find((model) => priceOf(model) === 'free' && model.providerID === 'opencode')
    ?? models.find((model) => priceOf(model) === 'free');
}
