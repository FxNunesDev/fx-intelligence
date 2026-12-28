// Formulário puro de perfis operacionais de Especialistas.
// Monta/valida o payload aceito por POST/PATCH /api/specialists/profiles; o servidor continua sendo a fonte de verdade.
import type { SpecialistProfile } from '../../../shared/specialists';
import { tr } from '../../../shared/i18n';
import {
  specialistProfileTemplate,
  type SpecialistProfileTemplate,
  type SpecialistProfileTemplateKey,
} from '../../../shared/specialist-profile-templates';

export interface SpecialistProfileFormState {
  id?: string;
  name: string;
  role: SpecialistProfile['role'];
  description: string;
  charter: string;
  enabled: boolean;
  allowedPcs: string[];
  allowedProjectsText: string;
  engine: SpecialistProfile['engine'];
  providerID: string;
  modelID: string;
  effort: string;
  mode: 'plan' | 'build';
  costPolicy: SpecialistProfile['costPolicy'];
  maxRounds: number;
  maxParallel: number;
  timeoutSec: number;
  maxCostUsd: string;
  maxTokensIn: string;
  maxTokensOut: string;
  ephemeral: boolean;
  reuseWindowSec: string;
}

/** Modelos OpenCode sugeridos respeitam a política selecionada no formulário. */
export function specialistCatalogModelAllowed(price: 'free' | 'paid' | 'unknown', policy: SpecialistProfile['costPolicy']): boolean {
  return price === 'free' || (price === 'paid' && policy === 'paid-approval');
}

export interface SpecialistTemplateApplyOptions {
  projectPath?: string;
  pc?: string;
}

export interface SpecialistProfilePayload {
  name: string;
  role: SpecialistProfile['role'];
  description: string;
  charter: string;
  enabled: boolean;
  allowedPcs: string[];
  allowedProjects: string[];
  engine: SpecialistProfile['engine'];
  modelID: string;
  providerID?: string;
  effort: string;
  mode: 'plan' | 'build';
  costPolicy: SpecialistProfile['costPolicy'];
  maxRounds: number;
  maxParallel: number;
  timeoutMs: number;
  maxCostUsd?: number;
  maxTokensIn?: number;
  maxTokensOut?: number;
  ephemeral: boolean;
  reuseWindowMs?: number;
}

export function emptySpecialistProfileForm(): SpecialistProfileFormState {
  return {
    name: '', role: 'investigacao', description: '', charter: '', enabled: false,
    allowedPcs: [], allowedProjectsText: '', engine: 'codex',
    providerID: '', modelID: '', effort: 'default', mode: 'plan', costPolicy: 'codex-plan',
    maxRounds: 1, maxParallel: 1, timeoutSec: 180, maxCostUsd: '', maxTokensIn: '', maxTokensOut: '',
    ephemeral: true, reuseWindowSec: '',
  };
}

export function parseSpecialistProjectList(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const value = raw.trim();
    if (!value) continue;
    const key = value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

export function specialistProfileFormFromProfile(profile: SpecialistProfile): SpecialistProfileFormState {
  return {
    id: profile.id,
    name: profile.name,
    role: profile.role,
    description: profile.description,
    charter: profile.charter,
    enabled: profile.enabled,
    allowedPcs: [...profile.allowedPcs],
    allowedProjectsText: profile.allowedProjects.join('\n'),
    engine: profile.engine,
    providerID: profile.providerID ?? '',
    modelID: profile.modelID,
    effort: profile.effort || 'default',
    mode: profile.mode,
    costPolicy: profile.costPolicy,
    maxRounds: profile.maxRounds,
    maxParallel: profile.maxParallel,
    timeoutSec: Math.max(1, Math.round(profile.timeoutMs / 1000)),
    maxCostUsd: typeof profile.maxCostUsd === 'number' ? String(profile.maxCostUsd) : '',
    maxTokensIn: typeof profile.maxTokensIn === 'number' ? String(profile.maxTokensIn) : '',
    maxTokensOut: typeof profile.maxTokensOut === 'number' ? String(profile.maxTokensOut) : '',
    ephemeral: profile.ephemeral,
    reuseWindowSec: typeof profile.reuseWindowMs === 'number' && profile.reuseWindowMs > 0 ? String(Math.round(profile.reuseWindowMs / 1000)) : '',
  };
}

/** Aplica um modelo/sugestão ao formulário; para Revisão o modelo fica vazio (escolha manual). */
export function applySpecialistTemplate(
  form: SpecialistProfileFormState,
  templateOrKey: SpecialistProfileTemplate | SpecialistProfileTemplateKey,
  options: SpecialistTemplateApplyOptions = {},
): SpecialistProfileFormState {
  const template = typeof templateOrKey === 'string' ? specialistProfileTemplate(templateOrKey) : templateOrKey;
  const projects = parseSpecialistProjectList(form.allowedProjectsText);
  if (options.projectPath) {
    const key = options.projectPath.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (!projects.some((item) => item.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase() === key)) projects.push(options.projectPath);
  }
  const pcs = [...form.allowedPcs];
  if (options.pc && !pcs.includes(options.pc)) pcs.push(options.pc);
  return {
    ...form,
    role: template.role,
    name: form.name.trim() ? form.name : template.name,
    description: form.description.trim() ? form.description : template.note,
    allowedPcs: pcs,
    allowedProjectsText: projects.join('\n'),
    engine: template.engine,
    providerID: template.providerID ?? '',
    modelID: template.modelID,
    mode: template.mode,
    costPolicy: template.costPolicy,
    maxRounds: template.maxRounds,
    maxParallel: template.maxParallel,
    timeoutSec: Math.round(template.timeoutMs / 1000),
    ephemeral: template.ephemeral,
  };
}

/** Sugestão sempre nasce de um formulário vazio: nunca herda PCs, projetos, orçamento ou habilitação de outro perfil. */
export function newProfileFormFromTemplate(
  templateOrKey: SpecialistProfileTemplate | SpecialistProfileTemplateKey,
  options: SpecialistTemplateApplyOptions = {},
): SpecialistProfileFormState {
  return normalizeSpecialistProfileFormForRole(applySpecialistTemplate(emptySpecialistProfileForm(), templateOrKey, options));
}

export interface SensitiveProfileChange {
  field: 'engine' | 'modelID' | 'providerID' | 'costPolicy' | 'allowedPcs' | 'allowedProjects';
  label: string;
  from: string;
  to: string;
}

function normalizedPcList(values: readonly string[]): string {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)).join(', ');
}

function normalizedProjectList(values: readonly string[]): string {
  return [...new Set(values.map((value) => value.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b)).join('\n');
}

/** Diferenças sensíveis (modelo/motor/provedor, política de custo ou escopo) entre o perfil habilitado e o formulário. */
export function sensitiveProfileChanges(original: SpecialistProfile, form: SpecialistProfileFormState): SensitiveProfileChange[] {
  const payload = buildSpecialistProfilePayload(form);
  const changes: SensitiveProfileChange[] = [];
  const add = (field: SensitiveProfileChange['field'], label: string, from: string, to: string) => {
    if (from !== to) changes.push({ field, label, from, to });
  };
  add('engine', tr('Motor do perfil'), original.engine, payload.engine);
  add('modelID', tr('Modelo do perfil'), original.modelID, payload.modelID);
  add('providerID', tr('Provedor do modelo'), original.providerID ?? '', payload.providerID ?? '');
  add('costPolicy', tr('Política de custo do perfil'), original.costPolicy, payload.costPolicy);
  add('allowedPcs', tr('Computadores autorizados do perfil'), normalizedPcList(original.allowedPcs), normalizedPcList(payload.allowedPcs));
  add('allowedProjects', tr('Projetos autorizados do perfil'), normalizedProjectList(original.allowedProjects), normalizedProjectList(payload.allowedProjects));
  return changes;
}

export function normalizeSpecialistProfileFormForRole(form: SpecialistProfileFormState): SpecialistProfileFormState {
  const role = form.role;
  const engine = form.engine;
  return {
    ...form,
    mode: role === 'implementacao' ? form.mode : 'plan',
    costPolicy: engine === 'codex' ? 'codex-plan' : (form.costPolicy === 'codex-plan' ? 'free-only' : form.costPolicy),
    providerID: engine === 'codex' ? '' : form.providerID,
  };
}

function positiveNumber(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').replace(',', '.').trim());
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim());
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

export function buildSpecialistProfilePayload(form: SpecialistProfileFormState): SpecialistProfilePayload {
  const normalized = normalizeSpecialistProfileFormForRole(form);
  const engine = normalized.engine;
  const providerID = normalized.providerID.trim();
  const maxCostUsd = positiveNumber(normalized.maxCostUsd);
  const maxTokensIn = positiveNumber(normalized.maxTokensIn);
  const maxTokensOut = positiveNumber(normalized.maxTokensOut);
  const reuse = positiveNumber(normalized.reuseWindowSec);
  return {
    name: normalized.name.trim(),
    role: normalized.role,
    description: normalized.description.trim(),
    charter: normalized.charter.trim(),
    enabled: normalized.enabled === true,
    allowedPcs: [...new Set(normalized.allowedPcs.map((pc) => pc.trim()).filter(Boolean))],
    allowedProjects: parseSpecialistProjectList(normalized.allowedProjectsText),
    engine,
    modelID: normalized.modelID.trim(),
    ...(engine === 'opencode' && providerID ? { providerID } : {}),
    effort: normalized.effort.trim() || 'default',
    mode: normalized.role === 'implementacao' ? normalized.mode : 'plan',
    costPolicy: engine === 'codex' ? 'codex-plan' : (normalized.costPolicy === 'paid-approval' ? 'paid-approval' : 'free-only'),
    maxRounds: clampInt(normalized.maxRounds, 1, 1, 5),
    maxParallel: clampInt(normalized.maxParallel, 1, 1, 10),
    timeoutMs: Math.round(Math.max(1, Math.min(1800, positiveNumber(normalized.timeoutSec) ?? 180)) * 1000),
    ...(maxCostUsd !== undefined ? { maxCostUsd } : {}),
    ...(maxTokensIn !== undefined ? { maxTokensIn: Math.max(1, Math.trunc(maxTokensIn)) } : {}),
    ...(maxTokensOut !== undefined ? { maxTokensOut: Math.max(1, Math.trunc(maxTokensOut)) } : {}),
    ephemeral: normalized.ephemeral === true,
    ...(reuse !== undefined ? { reuseWindowMs: Math.round(Math.max(0, Math.min(604_800, reuse)) * 1000) } : {}),
  };
}

/** Validação local amigável; o servidor revalida e impõe as regras de custo/limites. */
export function validateSpecialistProfileForm(form: SpecialistProfileFormState): string[] {
  const errors: string[] = [];
  const normalized = normalizeSpecialistProfileFormForRole(form);
  if (!normalized.name.trim()) errors.push(tr('Informe o nome do especialista.'));
  if (!normalized.modelID.trim()) {
    errors.push(normalized.role === 'revisao'
      ? tr('Revisão exige escolha manual de um modelo gratuito confirmado.')
      : tr('Informe o modelo do especialista.'));
  }
  if (normalized.enabled) {
    if (!normalized.allowedPcs.some((pc) => pc.trim())) errors.push(tr('Selecione ao menos um computador autorizado para habilitar.'));
    if (!parseSpecialistProjectList(normalized.allowedProjectsText).length) errors.push(tr('Informe ao menos um projeto autorizado para habilitar.'));
  }
  if (!Number.isFinite(Number(normalized.maxRounds)) || Math.trunc(Number(normalized.maxRounds)) < 1 || Math.trunc(Number(normalized.maxRounds)) > 5) {
    errors.push(tr('Rodadas máximas devem estar entre 1 e 5.'));
  }
  if (!Number.isFinite(Number(normalized.maxParallel)) || Math.trunc(Number(normalized.maxParallel)) < 1 || Math.trunc(Number(normalized.maxParallel)) > 10) {
    errors.push(tr('Concorrência máxima deve estar entre 1 e 10.'));
  }
  const timeout = positiveNumber(normalized.timeoutSec);
  if (timeout === undefined || timeout < 1 || timeout > 1800) errors.push(tr('Tempo limite deve estar entre 1 e 1800 segundos.'));
  for (const [label, value] of [
    [tr('Orçamento máximo (US$)'), normalized.maxCostUsd],
    [tr('Tokens de entrada'), normalized.maxTokensIn],
    [tr('Tokens de saída'), normalized.maxTokensOut],
    [tr('Reuso (s)'), normalized.reuseWindowSec],
  ] as const) {
    if (String(value).trim() !== '' && positiveNumber(value) === undefined) errors.push(tr('{0} deve ser um número positivo ou ficar vazio.', [label]));
  }
  return errors;
}
