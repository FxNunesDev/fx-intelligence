import { tr } from '../../../shared/i18n';
import { modelPriceState } from '../../../shared/model-normalize';
import { ConversationSpendAuthorizations, type SpendModel } from '../../../shared/model-spend-authorization';
import { h } from './dom';

export interface FreeModelRestore { id: string; providerID: string }

/** Guarda somente a identidade do modelo gratuito para restaurar antes do próximo envio. */
export class FreeModelRestorations {
  private readonly pending = new Map<string, FreeModelRestore>();
  remember(scope: string, model: FreeModelRestore): void {
    const value = { id: model.id, providerID: model.providerID };
    this.pending.set(scope, value);
    try { sessionStorage.setItem(`fx:restore-free:${scope}`, JSON.stringify(value)); } catch { /* memória */ }
  }
  get(scope: string): FreeModelRestore | undefined {
    const memory = this.pending.get(scope);
    if (memory) return memory;
    try {
      const value = JSON.parse(sessionStorage.getItem(`fx:restore-free:${scope}`) ?? 'null') as Partial<FreeModelRestore> | null;
      return value && typeof value.id === 'string' && typeof value.providerID === 'string' ? { id: value.id, providerID: value.providerID } : undefined;
    } catch { return undefined; }
  }
  clear(scope: string): void {
    this.pending.delete(scope);
    try { sessionStorage.removeItem(`fx:restore-free:${scope}`); } catch { /* memória */ }
  }
}

/** A autorização vale para uma tentativa nesta conversa e desaparece ao recarregar. */
export function spendAuthorizationControl(
  scope: string, grants: ConversationSpendAuthorizations, load: () => Promise<SpendModel[]>,
  announce: (message: string) => void,
): HTMLElement {
  const details = h('details', { class: 'ui-hub__actions' }) as HTMLDetailsElement;
  const select = h('select', { class: 'ui-hub__model', attrs: { 'aria-label': tr('Modelo pago de contingência') } }) as HTMLSelectElement;
  const dollars = h('input', { class: 'ui-hub__model', type: 'number', attrs: { min: '0.000001', step: 'any', placeholder: 'US$' } }) as HTMLInputElement;
  const tokens = h('input', { class: 'ui-hub__model', type: 'number', attrs: { min: '1', step: '1', placeholder: 'Tokens' } }) as HTMLInputElement;
  const status = h('small');
  const authorize = h('button', { class: 'ui-hub__rename', type: 'button', text: tr('Autorizar uma tentativa paga') }) as HTMLButtonElement;
  const revoke = h('button', { class: 'ui-hub__rename', type: 'button', text: tr('Revogar autorização') }) as HTMLButtonElement;
  const summary = h('summary', { text: tr('Contingência paga') });
  let models: SpendModel[] = [];
  let loaded = false;
  let loading = false;
  const update = (): void => {
    revoke.hidden = !grants.has(scope);
    status.textContent = grants.has(scope) ? tr('Uma tentativa paga autorizada nesta conversa.') : '';
  };
  details.append(summary, h('div', { class: 'ui-hub__actions-list' },
    h('small', { text: tr('Valores estimados. O provedor pode ultrapassar a estimativa; a autorização vale para uma tentativa.') }),
    select, h('label', {}, tr('Orçamento estimado (US$)'), dollars),
    h('label', {}, tr('Tokens estimados máximos'), tokens), authorize, revoke, status));
  details.addEventListener('toggle', () => {
    if (!details.open || loaded || loading) return;
    loading = true;
    select.replaceChildren(new Option(tr('Carregando modelos…'), ''));
    void load().then((catalog) => {
      models = catalog.filter((model) => model.providerID !== 'codex' && modelPriceState(model) === 'paid'
        && typeof model.cost?.input === 'number' && typeof model.cost?.output === 'number');
      select.replaceChildren(new Option(tr('Escolha um modelo.'), ''));
      for (const [index, model] of models.entries()) {
        select.add(new Option(`${model.providerID}/${model.id} · US$ ${model.cost?.input} / ${model.cost?.output} / 1M`, String(index)));
      }
      loaded = true;
    }).catch(() => { select.replaceChildren(new Option(tr('Catálogo indisponível'), '')); })
      .finally(() => { loading = false; });
  });
  authorize.addEventListener('click', () => {
    const model = select.value === '' ? undefined : models[Number(select.value)];
    if (!model || !grants.authorize(scope, model, {
      providerID: model.providerID, modelID: model.id,
      maxEstimatedUSD: Number(dollars.value), estimatedTokens: Number(tokens.value),
    })) {
      announce(tr('Escolha um modelo pago com preço conhecido e informe limites estimados compatíveis.'));
      return;
    }
    update();
    announce(tr('Uma tentativa paga autorizada nesta conversa.'));
  });
  revoke.addEventListener('click', () => { grants.revoke(scope); update(); });
  update();
  return details;
}
