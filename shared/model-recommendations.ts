// Recomendações provisórias derivadas do piloto real gratuito.
// É apenas orientação de interface: o servidor continua validando preço zero, disponibilidade e política de custo
// no executor antes de qualquer uso. O usuário pode escolher qualquer outro modelo permitido; nunca há troca
// automática para pago.
import { tr } from './i18n';

export type PilotModelFunction = 'programacao' | 'investigacao' | 'revisao';

export interface PilotModelRef {
  providerID: string;
  modelID: string;
  label: string;
}

export interface PilotFunctionRecommendation {
  function: PilotModelFunction;
  preference?: PilotModelRef;
  alternative?: PilotModelRef;
  /** Revisão ainda não tem vencedor comprovado no piloto: escolha manual. */
  manual: boolean;
  note: string;
}

export const PILOT_MODEL_RECOMMENDATIONS: Readonly<Record<PilotModelFunction, PilotFunctionRecommendation>> = {
  programacao: {
    function: 'programacao',
    preference: { providerID: 'opencode', modelID: 'muse-ember-1.1-free', label: 'Muse Ember 1.1 Free' },
    alternative: { providerID: 'opencode', modelID: 'deepseek-v4.1-flash-free', label: 'DeepSeek V4.1 Flash Free' },
    manual: false,
    note: 'Piloto real pequeno: Muse foi mais rápido e usou menos tokens; DeepSeek também passou 3/3 testes.',
  },
  investigacao: {
    function: 'investigacao',
    preference: { providerID: 'opencode', modelID: 'deepseek-v4.1-flash-free', label: 'DeepSeek V4.1 Flash Free' },
    alternative: { providerID: 'openrouter', modelID: 'z-ai/glm-5.3:free', label: 'GLM 5.3 Free (OpenRouter)' },
    manual: false,
    note: 'Piloto real pequeno: DeepSeek entregou a causa raiz; GLM 5.3 Free é alternativa quando a cota gratuita do OpenRouter estiver disponível.',
  },
  revisao: {
    function: 'revisao',
    manual: true,
    note: 'Sem vencedor comprovado no piloto real pequeno: seleção manual.',
  },
};

export function pilotRecommendationNotice(): string {
  return tr('Recomendações provisórias do piloto real (amostra pequena): Programação — Muse Ember 1.1 Free (preferência) / DeepSeek V4.1 Flash Free (alternativa); Investigação — DeepSeek V4.1 Flash Free (preferência) / GLM 5.3 Free quando disponível (alternativa); Revisão — seleção manual, sem vencedor comprovado. O preço zero é validado no executor antes de usar; outro modelo gratuito pode ser escolhido.');
}

export function pilotFunctionLabel(fn: PilotModelFunction): string {
  const label = fn === 'programacao' ? tr('Programação') : fn === 'investigacao' ? tr('investigação') : tr('revisão');
  return label.charAt(0).toLocaleUpperCase() + label.slice(1);
}

export function pilotRecommendationFor(fn: PilotModelFunction): PilotFunctionRecommendation {
  return PILOT_MODEL_RECOMMENDATIONS[fn];
}

export function pilotFunctionForSpecialistRole(role: string | undefined): PilotModelFunction | undefined {
  if (role === 'investigacao') return 'investigacao';
  if (role === 'implementacao') return 'programacao';
  if (role === 'revisao') return 'revisao';
  return undefined;
}

export function modelPilotRecommendations(model: { providerID?: string; id?: string; modelID?: string }): Array<{ function: PilotModelFunction; kind: 'preference' | 'alternative' }> {
  const providerID = (model.providerID ?? '').trim().toLowerCase();
  const modelID = (model.modelID ?? model.id ?? '').trim().toLowerCase();
  if (!providerID || !modelID) return [];
  const out: Array<{ function: PilotModelFunction; kind: 'preference' | 'alternative' }> = [];
  for (const rec of Object.values(PILOT_MODEL_RECOMMENDATIONS)) {
    if (rec.preference && rec.preference.providerID.toLowerCase() === providerID && rec.preference.modelID.toLowerCase() === modelID) {
      out.push({ function: rec.function, kind: 'preference' });
    }
    if (rec.alternative && rec.alternative.providerID.toLowerCase() === providerID && rec.alternative.modelID.toLowerCase() === modelID) {
      out.push({ function: rec.function, kind: 'alternative' });
    }
  }
  return out;
}

/** Texto curto para anexar ao seletor de modelo; vazio quando o modelo não tem recomendação. */
export function modelPilotRecommendationText(model: { providerID?: string; id?: string; modelID?: string }): string {
  return modelPilotRecommendations(model).map((badge) => {
    const kind = badge.kind === 'preference' ? tr('preferência do piloto') : tr('alternativa do piloto');
    return `${pilotFunctionLabel(badge.function)}: ${kind}`;
  }).join(' · ');
}

/** Justificativa resumida da recomendação de uma função (resultados reais da Modelos 04). */
export function pilotRecommendationReason(fn: PilotModelFunction): string {
  if (fn === 'programacao') return tr('Piloto real pequeno: Muse foi mais rápido e usou menos tokens; DeepSeek também passou 3/3 testes.');
  if (fn === 'investigacao') return tr('Piloto real pequeno: DeepSeek entregou a causa raiz; GLM 5.3 Free é alternativa quando a cota gratuita do OpenRouter estiver disponível.');
  return tr('Sem vencedor comprovado no piloto real pequeno: seleção manual.');
}

/** Justificativa resumida para o modelo selecionado; vazio quando não há recomendação. */
export function modelPilotRecommendationReasonText(model: { providerID?: string; id?: string; modelID?: string }): string {
  return modelPilotRecommendations(model)
    .map((badge) => `${pilotFunctionLabel(badge.function)}: ${pilotRecommendationReason(badge.function)}`)
    .filter(Boolean)
    .join(' · ');
}
