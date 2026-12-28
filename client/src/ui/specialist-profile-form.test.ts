import { describe, expect, it } from 'vitest';
import type { SpecialistProfile } from '../../../shared/specialists';
import {
  applySpecialistTemplate,
  buildSpecialistProfilePayload,
  emptySpecialistProfileForm,
  newProfileFormFromTemplate,
  normalizeSpecialistProfileFormForRole,
  parseSpecialistProjectList,
  sensitiveProfileChanges,
  specialistCatalogModelAllowed,
  specialistProfileFormFromProfile,
  validateSpecialistProfileForm,
} from './specialist-profile-form';

const NOTE_PATH = 'C:\\Projetos\\portal_gestor';

function sampleProfile(patch: Partial<SpecialistProfile> = {}): SpecialistProfile {
  return {
    id: 'investigadora', name: 'Investigadora', role: 'investigacao', description: '', charter: '', enabled: true,
    allowedPcs: ['local'], allowedProjects: [NOTE_PATH], engine: 'opencode', modelID: 'deepseek-v4.1-flash-free',
    providerID: 'opencode', effort: 'default', mode: 'plan', costPolicy: 'free-only', maxRounds: 2, maxParallel: 2,
    timeoutMs: 120_000, ephemeral: true, createdAt: 1, updatedAt: 1, ...patch,
  };
}

describe('formulário de perfis operacionais de Especialistas', () => {
  it('oferece modelos do catálogo somente conforme a política de custo', () => {
    expect(specialistCatalogModelAllowed('free', 'free-only')).toBe(true);
    expect(specialistCatalogModelAllowed('paid', 'free-only')).toBe(false);
    expect(specialistCatalogModelAllowed('paid', 'paid-approval')).toBe(true);
    expect(specialistCatalogModelAllowed('unknown', 'paid-approval')).toBe(false);
    expect(specialistCatalogModelAllowed('paid', 'codex-plan')).toBe(false);
  });
  it('inicia novos perfis no Codex com política de assinatura e sem autorização', () => {
    expect(emptySpecialistProfileForm()).toMatchObject({ engine: 'codex', costPolicy: 'codex-plan', enabled: false, modelID: '', allowedPcs: [], allowedProjectsText: '' });
  });
  it('aplica os modelos sugeridos: Programação Muse, Investigação DeepSeek, Revisão manual sem modelo', () => {
    const base = { ...emptySpecialistProfileForm(), allowedPcs: ['local'], allowedProjectsText: NOTE_PATH };
    const prog = applySpecialistTemplate(base, 'programacao', { projectPath: NOTE_PATH, pc: 'local' });
    expect(prog).toMatchObject({ role: 'implementacao', engine: 'opencode', providerID: 'opencode', modelID: 'muse-ember-1.1-free', mode: 'build', costPolicy: 'free-only' });
    const inv = applySpecialistTemplate(base, 'investigacao', { projectPath: NOTE_PATH, pc: 'local' });
    expect(inv).toMatchObject({ role: 'investigacao', providerID: 'opencode', modelID: 'deepseek-v4.1-flash-free', mode: 'plan', costPolicy: 'free-only' });
    const rev = applySpecialistTemplate(base, 'revisao', { projectPath: NOTE_PATH, pc: 'local' });
    expect(rev).toMatchObject({ role: 'revisao', providerID: '', modelID: '', mode: 'plan', costPolicy: 'free-only' });
    expect(validateSpecialistProfileForm(rev)).toContain('Revisão exige escolha manual de um modelo gratuito confirmado.');
    expect(validateSpecialistProfileForm({ ...rev, modelID: 'deepseek-v4.1-flash-free' })).toEqual([]);
  });

  it('converte o formulário no payload da API, preservando projeto/PC/limites/concorrência e gratuito por padrão', () => {
    const form = {
      ...applySpecialistTemplate(emptySpecialistProfileForm(), 'programacao'),
      name: 'Programação Portal',
      allowedPcs: ['local', 'local', ''],
      allowedProjectsText: `${NOTE_PATH}\n${NOTE_PATH.replace(/\\/g, '/').toLowerCase()}  \nC:\\Outro`,
      maxRounds: 2, maxParallel: 3, timeoutSec: 90, maxTokensIn: '10000', reuseWindowSec: '60',
      enabled: true,
    };
    expect(parseSpecialistProjectList(form.allowedProjectsText)).toEqual([NOTE_PATH, 'C:\\Outro']);
    const payload = buildSpecialistProfilePayload(form);
    expect(payload).toMatchObject({
      name: 'Programação Portal', role: 'implementacao', engine: 'opencode', providerID: 'opencode',
      modelID: 'muse-ember-1.1-free', mode: 'build', costPolicy: 'free-only', enabled: true,
      allowedPcs: ['local'], allowedProjects: [NOTE_PATH, 'C:\\Outro'],
      maxRounds: 2, maxParallel: 3, timeoutMs: 90_000, maxTokensIn: 10000, reuseWindowMs: 60_000, ephemeral: true,
    });
    expect(validateSpecialistProfileForm(form)).toEqual([]);
  });

  it('valida bloqueios de habilitação, revisão manual, limites e política paga explícita', () => {
    expect(validateSpecialistProfileForm(emptySpecialistProfileForm())).toContain('Informe o nome do especialista.');
    const form = applySpecialistTemplate(emptySpecialistProfileForm(), 'investigacao');
    expect(form.name).toBe('Especialista de Investigação');
    const enabledNoTargets = { ...form, name: 'X', enabled: true };
    expect(validateSpecialistProfileForm(enabledNoTargets)).toEqual(expect.arrayContaining([
      'Selecione ao menos um computador autorizado para habilitar.',
      'Informe ao menos um projeto autorizado para habilitar.',
    ]));
    expect(validateSpecialistProfileForm({ ...form, name: 'X', allowedPcs: ['local'], allowedProjectsText: NOTE_PATH, maxRounds: 9, maxParallel: 0, timeoutSec: 0 })).toEqual(expect.arrayContaining([
      'Rodadas máximas devem estar entre 1 e 5.',
      'Concorrência máxima deve estar entre 1 e 10.',
      'Tempo limite deve estar entre 1 e 1800 segundos.',
    ]));
    const paid = normalizeSpecialistProfileFormForRole({ ...form, name: 'Pago', engine: 'opencode', costPolicy: 'paid-approval', allowedPcs: ['local'], allowedProjectsText: NOTE_PATH, modelID: 'paid-model' });
    expect(buildSpecialistProfilePayload(paid)).toMatchObject({ costPolicy: 'paid-approval' });
    const codex = normalizeSpecialistProfileFormForRole({ ...form, name: 'Codex', engine: 'codex', providerID: 'x', costPolicy: 'free-only', modelID: 'gpt-test', allowedPcs: ['local'], allowedProjectsText: NOTE_PATH, enabled: true });
    expect(buildSpecialistProfilePayload(codex)).toMatchObject({ engine: 'codex', costPolicy: 'codex-plan', name: 'Codex' });
    expect(buildSpecialistProfilePayload(codex)).not.toHaveProperty('providerID');
    const readOnly = normalizeSpecialistProfileFormForRole({ ...form, role: 'revisao', mode: 'build' });
    expect(buildSpecialistProfilePayload(readOnly).mode).toBe('plan');
  });

  it('carrega um perfil existente para edição sem perder configurações e limpa campos opcionais', () => {
    const profile = sampleProfile({ maxCostUsd: 0.5, maxTokensOut: 500, reuseWindowMs: 30_000 });
    const form = specialistProfileFormFromProfile(profile);
    expect(form).toMatchObject({
      id: 'investigadora', name: 'Investigadora', role: 'investigacao', enabled: true,
      allowedPcs: ['local'], allowedProjectsText: NOTE_PATH, providerID: 'opencode',
      modelID: 'deepseek-v4.1-flash-free', maxRounds: 2, maxParallel: 2, timeoutSec: 120,
      maxCostUsd: '0.5', maxTokensOut: '500', reuseWindowSec: '30',
    });
    const payload = buildSpecialistProfilePayload(form);
    expect(payload).toMatchObject({
      allowedPcs: ['local'], allowedProjects: [NOTE_PATH], maxRounds: 2, maxParallel: 2,
      timeoutMs: 120_000, maxCostUsd: 0.5, maxTokensOut: 500, reuseWindowMs: 30_000, costPolicy: 'free-only',
    });
  });

  it('aplica sugestões sempre em novo perfil desabilitado e nunca herda escopo/orçamento/habilitação de outro perfil', () => {
    const fresh = newProfileFormFromTemplate('programacao', { projectPath: NOTE_PATH, pc: 'local' });
    expect(fresh).toMatchObject({
      enabled: false, role: 'implementacao', modelID: 'muse-ember-1.1-free', providerID: 'opencode',
      allowedPcs: ['local'], allowedProjectsText: NOTE_PATH, maxCostUsd: '', maxTokensIn: '', maxTokensOut: '',
      reuseWindowSec: '', maxRounds: 1, maxParallel: 1, timeoutSec: 180, costPolicy: 'free-only',
    });
    // Mesmo que outro formulário tenha projeto/PC/orçamento/habilitação, a sugestão parte do zero.
    const another = {
      ...fresh, enabled: true, allowedPcs: ['local', 'w-win'], allowedProjectsText: 'C:\\Outro\\Projeto',
      maxCostUsd: '25', maxTokensIn: '999', maxTokensOut: '888', reuseWindowSec: '120', maxParallel: 5,
    };
    expect(another.enabled).toBe(true);
    const isolation = newProfileFormFromTemplate('investigacao');
    expect(isolation).toMatchObject({
      enabled: false, providerID: 'opencode', modelID: 'deepseek-v4.1-flash-free',
      allowedPcs: [], allowedProjectsText: '', maxCostUsd: '', maxTokensIn: '', maxTokensOut: '',
      reuseWindowSec: '', maxParallel: 1, maxRounds: 1, timeoutSec: 180, costPolicy: 'free-only',
    });
    const review = newProfileFormFromTemplate('revisao', { projectPath: NOTE_PATH, pc: 'local' });
    expect(review).toMatchObject({ enabled: false, role: 'revisao', modelID: '', providerID: '', mode: 'plan', costPolicy: 'free-only' });
  });

  it('detecta alterações sensíveis em perfil habilitado: modelo, política de custo e escopo', () => {
    const original = sampleProfile();
    const form = specialistProfileFormFromProfile(original);
    expect(sensitiveProfileChanges(original, form)).toEqual([]);
    expect(sensitiveProfileChanges(original, { ...form, name: 'Outro nome', maxParallel: 5, timeoutSec: 30 }).map((c) => c.field)).toEqual([]);
    expect(sensitiveProfileChanges(original, { ...form, modelID: 'muse-ember-1.1-free', providerID: 'opencode' }).map((c) => c.field)).toEqual(expect.arrayContaining(['modelID']));
    expect(sensitiveProfileChanges(original, { ...form, costPolicy: 'paid-approval' }).map((c) => c.field)).toContain('costPolicy');
    expect(sensitiveProfileChanges(original, { ...form, allowedProjectsText: `${NOTE_PATH}\nC:\\Outro` }).map((c) => c.field)).toContain('allowedProjects');
    expect(sensitiveProfileChanges(original, { ...form, allowedPcs: ['local', 'w-win'] }).map((c) => c.field)).toContain('allowedPcs');
    expect(sensitiveProfileChanges(original, { ...form, engine: 'codex', providerID: '', modelID: 'gpt-test' }).map((c) => c.field)).toEqual(expect.arrayContaining(['engine', 'providerID', 'modelID', 'costPolicy']));
  });
});
