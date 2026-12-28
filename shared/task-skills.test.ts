import { describe, expect, it } from 'vitest';
import { SPECIALIST_ROLES, type SpecialistRole } from './specialists';
import { TASK_SKILLS, taskSkillForRole } from './task-skills';

describe('habilidades internas por papel', () => {
  it('seleciona uma habilidade curta e distinta para cada papel explícito', () => {
    expect(Object.keys(TASK_SKILLS)).toEqual([...SPECIALIST_ROLES]);
    const prompts = SPECIALIST_ROLES.map(taskSkillForRole);
    expect(new Set(prompts).size).toBe(SPECIALIST_ROLES.length);
    for (const role of SPECIALIST_ROLES) {
      const prompt = taskSkillForRole(role);
      expect(prompt).toContain(`[HABILIDADE INTERNA: ${role}]`);
      expect(prompt.length).toBeLessThan(500);
    }
  });

  it('não interpreta papéis desconhecidos ou propriedades herdadas', () => {
    expect(taskSkillForRole('desconhecido' as SpecialistRole)).toBe('');
    expect(taskSkillForRole('constructor' as SpecialistRole)).toBe('');
  });

  it('preserva os limites de leitura e de escopo por papel', () => {
    expect(taskSkillForRole('investigacao')).toContain('somente leitura');
    expect(taskSkillForRole('revisao')).toContain('somente leitura');
    expect(taskSkillForRole('implementacao')).toContain('escopo autorizado');
  });
});
