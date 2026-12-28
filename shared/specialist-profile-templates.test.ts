import { describe, expect, it } from 'vitest';
import {
  portalSpecialistProfileSuggestions,
  buildSpecialistProfileSuggestion,
  specialistProfileTemplate,
  specialistProfileTemplateForRole,
  specialistProfileTemplates,
} from './specialist-profile-templates';

const PROJECT_ID = 'prj_00000000-0000-4000-8000-0000000000b1';
const LOCATION_ID = 'loc_00000000-0000-4000-8000-0000000000b2';
const NOTE_PATH = 'C:\\Projetos\\portal_gestor';

describe('modelos e sugestões de perfis operacionais', () => {
  it('prepara Programação com Muse, Investigação com DeepSeek e Revisão manual, todos gratuitos por padrão', () => {
    const templates = specialistProfileTemplates();
    expect(templates.map((item) => [item.key, item.role, item.modelID])).toEqual([
      ['programacao', 'implementacao', 'muse-ember-1.1-free'],
      ['investigacao', 'investigacao', 'deepseek-v4.1-flash-free'],
      ['revisao', 'revisao', ''],
    ]);
    for (const tpl of templates) {
      expect(tpl.engine).toBe('opencode');
      expect(tpl.costPolicy).toBe('free-only');
      expect(tpl.providerID).not.toBe('deepseek');
      expect(tpl.maxRounds).toBeGreaterThanOrEqual(1);
      expect(tpl.maxParallel).toBeGreaterThanOrEqual(1);
      expect(tpl.timeoutMs).toBeGreaterThan(0);
    }
    expect(templates[0]).toMatchObject({ providerID: 'opencode', costPolicy: 'free-only', mode: 'build', manualModelSelection: false });
    expect(templates[1]).toMatchObject({ providerID: 'opencode', costPolicy: 'free-only', mode: 'plan', manualModelSelection: false });
    expect(templates[2]).toMatchObject({ costPolicy: 'free-only', mode: 'plan', manualModelSelection: true });
    expect(templates[2].modelID).toBe('');
    expect(specialistProfileTemplateForRole('implementacao')?.key).toBe('programacao');
    expect(specialistProfileTemplateForRole('investigacao')?.key).toBe('investigacao');
    expect(specialistProfileTemplateForRole('revisao')?.key).toBe('revisao');
    expect(specialistProfileTemplateForRole('desconhecido')).toBeUndefined();
  });

  it('gera sugestões Portal/NOTEBOOK desabilitadas, restritas ao local autorizado e sem modelo pago', () => {
    const suggestions = portalSpecialistProfileSuggestions({
      projectId: PROJECT_ID, locationId: LOCATION_ID, computerId: 'local', projectPath: NOTE_PATH,
    });
    expect(suggestions).toHaveLength(3);
    for (const suggestion of suggestions) {
      expect(suggestion.enabled).toBe(false);
      expect(suggestion.costPolicy).toBe('free-only');
      expect(suggestion.allowedPcs).toEqual(['local']);
      expect(suggestion.allowedProjects).toEqual([NOTE_PATH]);
      expect(suggestion.rationale.length).toBeGreaterThan(10);
    }
    expect(suggestions[0]).toMatchObject({ templateKey: 'programacao', role: 'implementacao', providerID: 'opencode', modelID: 'muse-ember-1.1-free', manualModelSelection: false });
    expect(suggestions[1]).toMatchObject({ templateKey: 'investigacao', role: 'investigacao', providerID: 'opencode', modelID: 'deepseek-v4.1-flash-free', manualModelSelection: false });
    expect(suggestions[2]).toMatchObject({ templateKey: 'revisao', role: 'revisao', providerID: null, modelID: null, manualModelSelection: true });
    expect(suggestions[2].rationale).toMatch(/escolha manual.*modelo gratuito confirmado/i);
  });

  it('não recomenda modelo pago ou de preço desconhecido para perfis operacionais', () => {
    for (const tpl of specialistProfileTemplates()) {
      const suggestion = buildSpecialistProfileSuggestion(tpl, {
        projectId: PROJECT_ID, locationId: LOCATION_ID, computerId: 'local', projectPath: NOTE_PATH,
      });
      expect(['opencode', null]).toContain(suggestion.providerID);
      expect(suggestion.modelID === null || ['muse-ember-1.1-free', 'deepseek-v4.1-flash-free'].includes(suggestion.modelID)).toBe(true);
      expect(suggestion.rationale.toLowerCase()).not.toContain('deepseek-flash');
    }
    expect(specialistProfileTemplate('programacao').costPolicy).toBe('free-only');
    expect(specialistProfileTemplate('investigacao').costPolicy).toBe('free-only');
    expect(specialistProfileTemplate('revisao').costPolicy).toBe('free-only');
  });
});
