import { describe, expect, it } from 'vitest';
import { delegationMode, delegationModeForRequest, explicitlyNamedTarget, requestsDelegation, requestsLiveConsultation } from './director-delegation-intent';

describe('encaminhamento explícito', () => {
  it('distingue consulta solicitada de planejamento', () => {
    expect(requestsLiveConsultation('Leia o e-mail e verifique as aprovações')).toBe(true);
    expect(requestsLiveConsultation('Planeje como verificar as aprovações')).toBe(false);
    expect(requestsLiveConsultation('Não execute, apenas planeje como ler')).toBe(false);
  });
  it('agente chamado inicia sempre Executar; só modo explícito ou fallback do alvo vira Planejar', () => {
    expect(delegationModeForRequest('Leia o e-mail e verifique as aprovações', 'build', 'build')).toBe('build');
    expect(delegationModeForRequest('Implemente a correção', 'build', 'plan')).toBe('build');
    expect(delegationModeForRequest('Implemente a correção', undefined, 'plan')).toBe('plan');
    expect(delegationModeForRequest('Verifique os logs')).toBe('build');
  });
  it('respeita escolha explícita e usa Executar (build) como padrão', () => {
    expect(delegationMode('plan', 'build')).toBe('plan');
    expect(delegationMode('build', 'plan')).toBe('build');
    expect(delegationMode(undefined, 'build')).toBe('build');
    expect(delegationMode(undefined, 'plan')).toBe('plan');
    expect(delegationMode()).toBe('build');
    expect(delegationMode('invalido', undefined)).toBe('build');
  });
  const agents = [{ name: 'Rafa', key: '1' }, { name: 'Vitória', key: '2' }];
  it('resolve apenas o agente nomeado em pedido de execução', () => {
    expect(explicitlyNamedTarget('Encaminhe para Vitória corrigir o problema', agents)).toBe(agents[1]);
    expect(explicitlyNamedTarget('Resolva o problema', agents)).toBeUndefined();
    expect(explicitlyNamedTarget('Não execute com Rafa', agents)).toBeUndefined();
    expect(requestsDelegation('Qual é o status?')).toBe(false);
  });
  it('não escolhe entre nomes ambíguos', () => {
    expect(explicitlyNamedTarget('Delegue para Rafa', [...agents, { name: 'Rafa', key: '3' }])).toBeUndefined();
  });
});
