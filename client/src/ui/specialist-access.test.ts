import { describe, expect, it } from 'vitest';
import { specialistObjectiveWarning, specialistRoleScopeText } from './specialists';

describe('escopo visível dos especialistas', () => {
  it('deixa claro que Investigação/Revisão são somente leitura e Programação pode alterar arquivos', () => {
    expect(specialistRoleScopeText('investigacao')).toContain('somente leitura');
    expect(specialistRoleScopeText('revisao')).toContain('somente leitura');
    expect(specialistRoleScopeText('implementacao')).toContain('alterar arquivos');
  });

  it('avisa quando perfil de leitura recebe objetivo de correção', () => {
    expect(specialistObjectiveWarning('investigacao', 'Corrija o cálculo do fechamento')).toContain('somente leitura');
    expect(specialistObjectiveWarning('revisao', 'Implemente a alteração solicitada')).toContain('somente leitura');
    expect(specialistObjectiveWarning('revisao', 'Revise o relatório e aponte riscos')).toBe('');
    expect(specialistObjectiveWarning('implementacao', 'Corrija o cálculo do fechamento')).toBe('');
  });
});
