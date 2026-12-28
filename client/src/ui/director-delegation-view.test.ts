import { describe, expect, it } from 'vitest';
import {
  DELEGATION_FAILURE_FILTERS, delegationFailureDetail, delegationFailureKind,
  delegationFailureLabel, delegationMatchesFilter, delegationViewStatus,
} from './director-delegation-view';

describe('visibilidade de delegações', () => {
  it('separa estados observados sem alterar a fila', () => {
    for (const [status, expected] of [
      ['proposed', 'pending'], ['dispatching', 'active'], ['sent', 'active'], ['working', 'active'],
      ['done', 'returned'], ['failed', 'blocked'], ['cancelled', 'cancelled'],
    ]) expect(delegationViewStatus({ status, auto: false })).toBe(expected);
  });
  it('mostra erro de envio como bloqueio', () => {
    expect(delegationViewStatus({ status: 'proposed', auto: true, error: 'falha' })).toBe('blocked');
  });
  it('FASE 2: blocked continua, mas a causa e o rótulo ficam distintos', () => {
    const blocked = { status: 'failed', auto: true, error: 'Sem permissão de escrita na pasta do projeto (ACL/acesso negado).', failureKind: 'permission' };
    expect(delegationViewStatus(blocked)).toBe('blocked');
    expect(delegationFailureKind(blocked)).toBe('permission');
    expect(delegationFailureLabel('permission')).not.toBe(delegationFailureLabel('path'));
    expect(delegationFailureDetail(blocked)).toContain(delegationFailureLabel('permission'));
    expect(delegationFailureDetail({ status: 'done', auto: true })).toBeUndefined();
  });
  it('FASE 2: infere a causa de registros antigos sem failureKind', () => {
    expect(delegationFailureKind({ error: 'A pasta do projeto não existe ou não está acessível.' })).toBe('path');
    expect(delegationFailureKind({ error: 'A unidade R: não existe ou não está acessível neste computador.' })).toBe('path');
    expect(delegationFailureKind({ error: 'A raiz da unidade não é uma pasta de projeto; escolha a pasta do projeto.' })).toBe('path');
    expect(delegationFailureKind({ error: 'Tempo esgotado aguardando o Worker.' })).toBe('timeout');
    expect(delegationFailureKind({ error: 'Falha no Codex: sandbox negou a execução.' })).toBe('executor');
    expect(delegationFailureKind({ error: 'O agente respondeu sem confirmar o resultado.' })).toBe('validation');
    expect(delegationFailureKind({ error: 'Falha ao enviar ao agente.' })).toBe('transport');
    expect(delegationFailureKind({ error: 'Falha de conexão com o Worker.' })).toBe('transport');
    expect(delegationFailureKind({ error: 'Governança exige plano aprovado antes de executar.' })).toBe('project-rule');
  });
  it('não confunde FX_STATUS=ERRO do agente com falha de transporte por citar "sem conexão"', () => {
    const error = 'O agente respondeu FX_STATUS=ERRO: Resumo: Levantamento parcial concluído. As portas CDP 9222 e 9223 estão sem conexão no SRV, impedindo a consulta atual.';
    expect(delegationFailureKind({ error })).toBe('executor');
    expect(delegationFailureLabel(delegationFailureKind({ error }))).toBe('falha do executor');
    expect(delegationFailureKind({ error, failureKind: 'transport' })).toBe('transport');
  });
  it('FASE 2: filtra por causa mantendo o filtro blocked', () => {
    const pathFailure = { status: 'failed', auto: true, error: 'pasta do projeto não existe', failureKind: 'path' };
    const permissionFailure = { status: 'failed', auto: true, error: 'acesso negado', failureKind: 'permission' };
    expect(delegationMatchesFilter(pathFailure, 'blocked')).toBe(true);
    expect(delegationMatchesFilter(pathFailure, 'blocked:path')).toBe(true);
    expect(delegationMatchesFilter(permissionFailure, 'blocked:path')).toBe(false);
    expect(delegationMatchesFilter(permissionFailure, 'all')).toBe(true);
    expect(delegationMatchesFilter({ status: 'done', auto: true }, 'blocked:path')).toBe(false);
    expect(DELEGATION_FAILURE_FILTERS).toContain('blocked:path');
  });
});
