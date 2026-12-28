import { describe, expect, it } from 'vitest';
import { delegationModeForRequest } from './director-delegation-intent';
import { parseAcceptanceCriteria, parseApprovalBlock } from './directors';

describe('contexto e aprovação da delegação', () => {
  it('extrai critérios de aceite explícitos', () => {
    expect(parseAcceptanceCriteria('Corrija o alerta.\nCritérios de aceite: testes verdes e sem e-mail')).toBe('testes verdes e sem e-mail');
    expect(parseAcceptanceCriteria('Critério: nenhum alerta informativo')).toBe('nenhum alerta informativo');
    expect(parseAcceptanceCriteria('Sem critério declarado')).toBeUndefined();
  });

  it('lê aprovação explícita do CEO e remove o bloco do texto', () => {
    const raw = 'Execute o plano.\n```aprovacao\n{"aprovadoPor":"CEO","plano":"Alterar apenas motor_alertas.py"}\n```';
    const parsed = parseApprovalBlock(raw);
    expect(parsed.approval).toEqual({ approvedBy: 'CEO', plan: 'Alterar apenas motor_alertas.py' });
    expect(parsed.rest).toBe('Execute o plano.');
  });

  it('ignora bloco de aprovação incompleto', () => {
    const raw = '```aprovacao\n{"aprovadoPor":"CEO"}\n```';
    expect(parseApprovalBlock(raw).approval).toBeUndefined();
  });

  it('agente chamado inicia Executar; texto de consulta não rebaixa mais o modo', () => {
    expect(delegationModeForRequest('Verifique os logs', 'build', 'build')).toBe('build');
    expect(delegationModeForRequest('Corrija o alerta', 'build', 'plan')).toBe('build');
  });
});
