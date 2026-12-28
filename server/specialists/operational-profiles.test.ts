import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { portalSpecialistProfileSuggestions, specialistProfileTemplates } from '../../shared/specialist-profile-templates';
import { DirectorStore } from '../directors/store';
import { MeetingService } from '../meetings/service';
import { MeetingStore } from '../meetings/store';
import { tempDir } from '../test/fixtures';
import { SpecialistService, type SpecialistRuntime } from './service';
import { SpecialistError, SpecialistStore } from './store';

const PROJECT_ID = 'prj_00000000-0000-4000-8000-0000000000b1';
const LOCATION_ID = 'loc_00000000-0000-4000-8000-0000000000b2';
const NOTE_PATH = 'C:\\Projetos\\portal_gestor';

function suggestionDrafts() {
  const tmp = tempDir('fx-specialists-operational-');
  const store = new SpecialistStore(join(tmp.dir, 'specialists.json'));
  const suggestions = portalSpecialistProfileSuggestions({
    projectId: PROJECT_ID, locationId: LOCATION_ID, computerId: 'local', projectPath: NOTE_PATH,
  });
  const drafts = suggestions.map((suggestion) => ({
    name: suggestion.name,
    role: suggestion.role,
    description: suggestion.description,
    enabled: suggestion.enabled,
    allowedPcs: suggestion.allowedPcs,
    allowedProjects: suggestion.allowedProjects,
    engine: suggestion.engine,
    // Revisão é escolha manual: o operador escolhe um modelo gratuito confirmado antes de salvar.
    ...(suggestion.manualModelSelection
      ? { providerID: 'opencode', modelID: 'deepseek-v4.1-flash-free' }
      : { ...(suggestion.providerID ? { providerID: suggestion.providerID } : {}), modelID: suggestion.modelID ?? '' }),
    mode: suggestion.mode,
    costPolicy: suggestion.costPolicy,
    maxRounds: suggestion.maxRounds,
    maxParallel: suggestion.maxParallel,
    timeoutMs: suggestion.timeoutMs,
    ephemeral: suggestion.ephemeral,
  }));
  return { tmp, dir: tmp.dir, store, suggestions, drafts };
}

describe('perfis operacionais de Especialistas', () => {
  it('aceita os modelos sugeridos para Portal/NOTEBOOK, nascem desabilitados e gratuitos, e preservam revisão manual', () => {
    const { store, suggestions, drafts } = suggestionDrafts();
    expect(suggestions.map((item) => [item.templateKey, item.modelID, item.manualModelSelection])).toEqual([
      ['programacao', 'muse-ember-1.1-free', false],
      ['investigacao', 'deepseek-v4.1-flash-free', false],
      ['revisao', null, true],
    ]);
    const created = drafts.map((draft) => store.createProfile(draft));
    expect(created).toHaveLength(3);
    for (const profile of created) {
      expect(profile).toMatchObject({ enabled: false, costPolicy: 'free-only', allowedPcs: ['local'], allowedProjects: [NOTE_PATH] });
      expect(profile.engine).toBe('opencode');
    }
    expect(created.map((profile) => [profile.role, profile.providerID, profile.modelID])).toEqual([
      ['implementacao', 'opencode', 'muse-ember-1.1-free'],
      ['investigacao', 'opencode', 'deepseek-v4.1-flash-free'],
      ['revisao', 'opencode', 'deepseek-v4.1-flash-free'],
    ]);
    expect(store.listProfiles().map((profile) => profile.enabled)).toEqual([false, false, false]);
  });

  it('permite editar, habilitar, desabilitar e rejeitar habilitação sem projeto/computador ou modelo', () => {
    const { store, drafts, dir } = suggestionDrafts();
    const profile = store.createProfile(drafts[1]);
    expect(() => store.updateProfile(profile.id, { enabled: true, allowedPcs: [], allowedProjects: [] }))
      .toThrowError(/precisa de PCs e projetos autorizados/);
    expect(() => store.updateProfile(profile.id, { name: 'Sem modelo', modelID: '' }))
      .toThrowError(/Informe o modelo/);
    const enabled = store.updateProfile(profile.id, { enabled: true }, { actor: 'Operador Teste' });
    expect(enabled.enabled).toBe(true);
    // Alteração sensível de escopo em perfil habilitado exige confirmação explícita.
    const sensitiveError = (() => {
      try {
        store.updateProfile(profile.id, { allowedProjects: [NOTE_PATH, 'C:\\Outro'] });
        return undefined;
      } catch (error) {
        return error as SpecialistError;
      }
    })();
    expect(sensitiveError).toBeInstanceOf(SpecialistError);
    expect(sensitiveError).toMatchObject({ status: 409, details: { requiresConfirmation: true } });
    expect((sensitiveError?.details as { changes?: Array<{ field: string }> }).changes?.some((change) => change.field === 'allowedProjects')).toBe(true);
    expect(store.getProfile(profile.id)?.allowedProjects).toEqual([NOTE_PATH]);
    const edited = store.updateProfile(profile.id, {
      name: 'Investigadora Portal', role: 'investigacao', mode: 'build',
      allowedPcs: ['local'], allowedProjects: [NOTE_PATH, 'C:\\Outro'],
      maxRounds: 2, maxParallel: 3, timeoutMs: 60_000, maxTokensIn: 10_000, maxTokensOut: 2_000, ephemeral: false,
    }, { confirmSensitive: true, actor: 'Operador Teste' });
    expect(edited).toMatchObject({
      name: 'Investigadora Portal', enabled: true, mode: 'plan', allowedPcs: ['local'],
      allowedProjects: [NOTE_PATH, 'C:\\Outro'], maxRounds: 2, maxParallel: 3, timeoutMs: 60_000,
      maxTokensIn: 10_000, maxTokensOut: 2_000, ephemeral: false,
    });
    const audit = store.listProfileAudit(profile.id);
    expect(audit.some((entry) => entry.action === 'enable' && entry.actor === 'Operador Teste')).toBe(true);
    expect(audit.some((entry) => entry.action === 'update' && entry.confirmedSensitive === true && entry.actor === 'Operador Teste'
      && entry.changes.some((change) => change.field === 'allowedProjects'))).toBe(true);
    const disabled = store.updateProfile(profile.id, { enabled: false }, { actor: 'Operador Teste' });
    expect(disabled.enabled).toBe(false);
    const reloaded = new SpecialistStore(join(dir, 'specialists.json'));
    expect(reloaded.getProfile(profile.id)).toMatchObject({ enabled: false, maxParallel: 3, timeoutMs: 60_000 });
    expect(reloaded.listProfileAudit(profile.id)).toEqual(store.listProfileAudit(profile.id));
  });

  it('mantém gratuitos por padrão, codex-plan para Codex e exige aprovação explícita para perfil pago', async () => {
    const { store, drafts, tmp } = suggestionDrafts();
    const defaultProfile = store.createProfile({ ...drafts[0], enabled: true });
    expect(defaultProfile.costPolicy).toBe('free-only');
    const codex = store.createProfile({
      name: 'Revisor Codex', role: 'revisao', enabled: true, allowedPcs: ['local'], allowedProjects: [NOTE_PATH],
      engine: 'codex', modelID: 'gpt-test',
    });
    expect(codex.costPolicy).toBe('codex-plan');
    const paid = store.createProfile({
      name: 'Programador Pago', role: 'implementacao', enabled: true, allowedPcs: ['local'], allowedProjects: ['C:\\Projetos\\A'],
      engine: 'opencode', modelID: 'paid-model', providerID: 'deepseek', costPolicy: 'paid-approval',
    });
    const calls: string[] = [];
    const runtime: SpecialistRuntime = {
      async execute(input) {
        calls.push(input.invocation.id);
        return { answer: 'FX_STATUS=OK\nResumo: ok\nEntregas/arquivos: nenhum\nEvidências: mock\nRiscos e pendências: nenhum\nPróximo passo: nenhum', targetKind: 'local-opencode', targetKey: 'local-opencode:s', sessionId: 's' };
      },
    };
    const directors = new DirectorStore(join(tmp.dir, 'directors.json'));
    directors.create({
      pc: 'local', pcName: 'NOTEBOOK', name: 'ATLAS', engine: 'codex', modelID: 'gpt-test', effort: 'medium', mode: 'plan',
      directory: 'C:\\Projetos\\A', ref: { kind: 'local-codex', threadId: 'thread-d', directory: 'C:\\Projetos\\A' },
    });
    const service = new SpecialistService({
      enabled: true, store, directors, catalog: {
        async models() { return [
          { id: 'paid-model', providerID: 'deepseek', cost: { input: 0.5, output: 1 }, free: false, price: 'paid' },
          { id: 'unknown-model', providerID: 'opencode', price: 'unknown' },
        ]; },
      }, runtime, now: () => 1_000_000,
    });
    await expect(service.invoke({
      directorId: 'local', profileId: paid.id, project: 'C:\\Projetos\\A', pc: 'local', objective: 'sem aprovação', mode: 'build',
    })).rejects.toBeInstanceOf(SpecialistError);
    expect(calls).toHaveLength(0);
    const invoked = await service.invoke({
      directorId: 'local', profileId: paid.id, project: 'C:\\Projetos\\A', pc: 'local', objective: 'com aprovação', mode: 'build',
      paidApproved: true, approvedBy: 'ceo',
    });
    await service.waitFor(invoked.id);
    expect(invoked).toMatchObject({ costKind: 'paid', paidApproved: true, approvedBy: 'ceo' });
    expect(calls).toHaveLength(1);
  });

  it('exibe na SL REUNIÃO somente perfis habilitados com seus campos operacionais, sem executar runtime', async () => {
    const tmp = tempDir('fx-specialists-meeting-');
    const store = new SpecialistStore(join(tmp.dir, 'specialists.json'));
    const { drafts } = suggestionDrafts();
    const enabled = store.createProfile({ ...drafts[0], enabled: true });
    const disabled = store.createProfile({ ...drafts[1], enabled: false });
    let runtimeCalls = 0;
    const service = new MeetingService({
      enabled: true,
      store: new MeetingStore(join(tmp.dir, 'meetings.json')),
      specialists: { listProfiles: () => store.listProfiles() },
      workers: { list: () => [] },
      catalog: { async models() { return []; } },
      runtime: { async execute() { runtimeCalls += 1; throw new Error('não deveria executar'); } },
      now: () => 2_000_000,
    });
    const options = await service.getOptions();
    expect(options.specialists.map((item) => item.name)).toContain(enabled.name);
    expect(options.specialists.map((item) => item.name)).not.toContain(disabled.name);
    const item = options.specialists.find((entry) => entry.refId === enabled.id)!;
    expect(item).toMatchObject({
      kind: 'specialist', engine: 'opencode', modelID: 'muse-ember-1.1-free', providerID: 'opencode',
      costPolicy: 'free-only', roleHint: 'implementacao', allowedPcs: ['local'], allowedProjects: [NOTE_PATH],
    });
    expect(runtimeCalls).toBe(0);
  });

  const file = join(process.cwd(), 'docs', 'pilotos', 'FX-ESPECIALISTAS-03-SUGESTOES-PERFIS.json');
  it.skipIf(!existsSync(file))('mantém o artefato de sugestões Portal/NOTEBOOK coerente com os modelos e não publica perfis', () => {
    const artifact = JSON.parse(readFileSync(file, 'utf8')) as {
      status: string; project: { projectId: string; locationId: string; computerId: string; path: string };
      suggestions: Array<{ templateKey: string; role: string; providerID: string | null; modelID: string | null; enabled: boolean; costPolicy: string; manualModelSelection: boolean }>;
    };
    expect(artifact.status).toBe('sugestoes_nao_publicadas');
    expect(artifact.project).toMatchObject({ projectId: PROJECT_ID, locationId: LOCATION_ID, computerId: 'local', path: NOTE_PATH });
    expect(artifact.suggestions).toEqual(portalSpecialistProfileSuggestions({
      projectId: PROJECT_ID, locationId: LOCATION_ID, computerId: 'local', projectPath: NOTE_PATH,
    }));
    expect(artifact.suggestions.every((item) => item.enabled === false && item.costPolicy === 'free-only')).toBe(true);
    expect(specialistProfileTemplates()).toHaveLength(3);
  });
});
