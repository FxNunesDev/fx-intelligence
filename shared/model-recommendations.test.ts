import { describe, expect, it } from 'vitest';
import {
  modelPilotRecommendationReasonText,
  modelPilotRecommendationText,
  modelPilotRecommendations,
  pilotFunctionForSpecialistRole,
  pilotRecommendationFor,
  pilotRecommendationNotice,
  pilotRecommendationReason,
} from './model-recommendations';

describe('recomendações do piloto real de modelos', () => {
  it('segue a tabela medida do piloto (programação, investigação e revisão manual)', () => {
    expect(pilotRecommendationFor('programacao')).toMatchObject({
      preference: { providerID: 'opencode', modelID: 'muse-ember-1.1-free' },
      alternative: { providerID: 'opencode', modelID: 'deepseek-v4.1-flash-free' },
      manual: false,
    });
    expect(pilotRecommendationFor('investigacao')).toMatchObject({
      preference: { providerID: 'opencode', modelID: 'deepseek-v4.1-flash-free' },
      alternative: { providerID: 'openrouter', modelID: 'z-ai/glm-5.3:free' },
      manual: false,
    });
    expect(pilotRecommendationFor('revisao')).toMatchObject({ manual: true });
    expect(pilotRecommendationFor('revisao').preference).toBeUndefined();
    expect(pilotRecommendationFor('revisao').alternative).toBeUndefined();
  });

  it('identifica recomendações por provedor/modelo sem recomendar pago ou preço desconhecido', () => {
    expect(modelPilotRecommendations({ providerID: 'opencode', id: 'muse-ember-1.1-free' })).toEqual([{ function: 'programacao', kind: 'preference' }]);
    expect(modelPilotRecommendations({ providerID: 'opencode', id: 'deepseek-v4.1-flash-free' })).toEqual([
      { function: 'programacao', kind: 'alternative' },
      { function: 'investigacao', kind: 'preference' },
    ]);
    expect(modelPilotRecommendations({ providerID: 'openrouter', id: 'z-ai/glm-5.3:free' })).toEqual([{ function: 'investigacao', kind: 'alternative' }]);
    expect(modelPilotRecommendations({ providerID: 'google', id: 'gemma-4-31b-it' })).toEqual([]);
    expect(modelPilotRecommendations({ providerID: 'openrouter', id: 'nvidia/nemotron-3-ultra-550b-a55b:free' })).toEqual([]);
    expect(modelPilotRecommendations({ providerID: 'deepseek', id: 'deepseek-flash' })).toEqual([]);
    expect(modelPilotRecommendations({ providerID: 'opencode', id: 'sem-preco' })).toEqual([]);
  });

  it('mapeia o papel do especialista e informa que as recomendações vêm de piloto pequeno', () => {
    expect(pilotFunctionForSpecialistRole('investigacao')).toBe('investigacao');
    expect(pilotFunctionForSpecialistRole('implementacao')).toBe('programacao');
    expect(pilotFunctionForSpecialistRole('revisao')).toBe('revisao');
    expect(pilotFunctionForSpecialistRole('outro')).toBeUndefined();
    expect(pilotRecommendationNotice()).toMatch(/piloto real.*amostra pequena/i);
    expect(pilotRecommendationNotice()).toMatch(/seleção manual/i);
    expect(modelPilotRecommendationText({ providerID: 'opencode', id: 'deepseek-v4.1-flash-free' })).toContain('preferência do piloto');
    expect(modelPilotRecommendationText({ providerID: 'google', id: 'gemma-4-31b-it' })).toBe('');
  });

  it('mostra a justificativa resumida da recomendação e mantém revisão manual sem vencedor', () => {
    expect(pilotRecommendationReason('programacao')).toMatch(/Muse.*mais r.*pido.*menos tokens/i);
    expect(pilotRecommendationReason('investigacao')).toMatch(/DeepSeek.*causa raiz/i);
    expect(pilotRecommendationReason('revisao')).toMatch(/sele.*manual/i);
    expect(modelPilotRecommendationReasonText({ providerID: 'opencode', id: 'muse-ember-1.1-free' })).toMatch(/Programa.*Muse/);
    expect(modelPilotRecommendationReasonText({ providerID: 'opencode', id: 'deepseek-v4.1-flash-free' })).toMatch(/Investiga.*DeepSeek/);
    expect(modelPilotRecommendationReasonText({ providerID: 'google', id: 'gemma-4-31b-it' })).toBe('');
    expect(modelPilotRecommendationReasonText({ providerID: 'sem', id: 'preco' })).toBe('');
  });
});
