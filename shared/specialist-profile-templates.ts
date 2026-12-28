// Modelos de perfis operacionais de Especialistas.
// Reutilizam os tipos de shared/specialists.ts e as recomendações reais do piloto gratuito (Modelos 04).
// Nenhum modelo é executado aqui: os modelos apenas preenchem perfis que o servidor valida e o usuário aprova.
import type { SpecialistCostPolicy, SpecialistEngine, SpecialistRole } from './specialists';
import { pilotFunctionForSpecialistRole, pilotRecommendationFor, pilotRecommendationReason, type PilotModelFunction } from './model-recommendations';

export type SpecialistProfileTemplateKey = 'programacao' | 'investigacao' | 'revisao';

/** Único alvo permitido para as sugestões operacionais do piloto (R: do PC-REMOTO fica fora). */
export const PORTAL_PILOT_TARGET = {
  projectId: 'prj_00000000-0000-4000-8000-0000000000b1',
  projectName: 'Portal Gestor',
  locationId: 'loc_00000000-0000-4000-8000-0000000000b2',
  computerId: 'local',
  computerLabel: 'NOTEBOOK',
  directorId: 'local',
  directorName: 'ATLAS',
  projectPath: 'C:\\Projetos\\portal_gestor',
} as const;

export interface SpecialistProfileTemplate {
  key: SpecialistProfileTemplateKey;
  role: SpecialistRole;
  function: PilotModelFunction;
  name: string;
  engine: SpecialistEngine;
  providerID?: string;
  modelID: string;
  mode: 'plan' | 'build';
  costPolicy: SpecialistCostPolicy;
  maxRounds: number;
  maxParallel: number;
  timeoutMs: number;
  ephemeral: boolean;
  /** Revisão não tem vencedor validado: modelo deve ser escolhido manualmente entre gratuitos confirmados. */
  manualModelSelection: boolean;
  note: string;
}

export interface SpecialistProfileSuggestion {
  templateKey: SpecialistProfileTemplateKey;
  name: string;
  role: SpecialistRole;
  description: string;
  enabled: false;
  allowedPcs: string[];
  allowedProjects: string[];
  engine: SpecialistEngine;
  providerID: string | null;
  modelID: string | null;
  manualModelSelection: boolean;
  mode: 'plan' | 'build';
  costPolicy: SpecialistCostPolicy;
  maxRounds: number;
  maxParallel: number;
  timeoutMs: number;
  ephemeral: boolean;
  rationale: string;
}

function template(
  key: SpecialistProfileTemplateKey,
  role: SpecialistRole,
  name: string,
  modelFn: PilotModelFunction,
  mode: 'plan' | 'build',
  note: string,
): SpecialistProfileTemplate {
  const rec = pilotRecommendationFor(modelFn);
  const preference = rec.preference;
  return {
    key,
    role,
    function: modelFn,
    name,
    engine: 'opencode',
    ...(preference ? { providerID: preference.providerID, modelID: preference.modelID } : { modelID: '' }),
    mode,
    costPolicy: 'free-only',
    maxRounds: 1,
    maxParallel: 1,
    timeoutMs: 180_000,
    ephemeral: true,
    manualModelSelection: rec.manual === true || !preference,
    note,
  };
}

/** Tabela provisória de perfis operacionais (gratuitos por padrão; revisão manual). */
export function specialistProfileTemplates(): SpecialistProfileTemplate[] {
  return [
    template(
      'programacao', 'implementacao', 'Especialista de Programação', 'programacao', 'build',
      `Modelo gratuito confirmado; ${pilotRecommendationReason('programacao')} Alternativa gratuita: DeepSeek V4.1 Flash Free.`,
    ),
    template(
      'investigacao', 'investigacao', 'Especialista de Investigação', 'investigacao', 'plan',
      `Modelo gratuito confirmado; ${pilotRecommendationReason('investigacao')} Alternativa gratuita: GLM 5.3 Free (OpenRouter), sujeita à cota gratuita.`,
    ),
    template(
      'revisao', 'revisao', 'Especialista de Revisão', 'revisao', 'plan',
      'Revisão sem vencedor validado no piloto: escolha manual de um modelo gratuito confirmado no executor. Nenhum pagamento é autorizado por padrão.',
    ),
  ];
}

export function specialistProfileTemplate(key: SpecialistProfileTemplateKey): SpecialistProfileTemplate {
  return specialistProfileTemplates().find((item) => item.key === key)!;
}

export function specialistProfileTemplateForRole(role: string | undefined): SpecialistProfileTemplate | undefined {
  const fn = pilotFunctionForSpecialistRole(role);
  if (!fn) return undefined;
  return specialistProfileTemplates().find((item) => item.function === fn);
}

/** Converte um modelo em sugestão de perfil pronta para revisão humana (nasce desabilitada). */
export function buildSpecialistProfileSuggestion(
  template: SpecialistProfileTemplate,
  input: { projectId: string; locationId: string; computerId: string; projectPath: string; name?: string },
): SpecialistProfileSuggestion {
  const rec = pilotRecommendationFor(template.function);
  const alternatives = rec.alternative ? ` Alternativa: ${rec.alternative.label} (${rec.alternative.providerID}/${rec.alternative.modelID}).` : '';
  const manual = template.manualModelSelection;
  return {
    templateKey: template.key,
    name: input.name?.trim() || `${template.name} — ${input.projectPath.split(/[\\/]/).filter(Boolean).at(-1) || 'projeto'}`,
    role: template.role,
    description: `${template.name} para o projeto autorizado. Provisionado como sugestão: revise e habilite manualmente no painel de Especialistas.`,
    enabled: false,
    allowedPcs: [input.computerId],
    allowedProjects: [input.projectPath],
    engine: template.engine,
    providerID: manual ? null : template.providerID ?? null,
    modelID: manual ? null : template.modelID || null,
    manualModelSelection: manual,
    mode: template.mode,
    costPolicy: 'free-only',
    maxRounds: template.maxRounds,
    maxParallel: template.maxParallel,
    timeoutMs: template.timeoutMs,
    ephemeral: template.ephemeral,
    rationale: `${template.note}${alternatives}`,
  };
}

/** Sugestões preparadas para o piloto Portal Gestor / NOTEBOOK (não publicadas em produção). */
export function portalSpecialistProfileSuggestions(input: {
  projectId: string;
  locationId: string;
  computerId: string;
  projectPath: string;
}): SpecialistProfileSuggestion[] {
  return specialistProfileTemplates().map((tpl) => buildSpecialistProfileSuggestion(tpl, input));
}
