import { describe, expect, it } from 'vitest';
import { currentDelegationFailure, currentDirectorFailure, currentDirectorProposal, directorDelegationSummary } from './director-display-state';

describe('estado da diretoria', () => {
  it('mostra falha da delegação atual sem carregar falhas de pedidos anteriores', () => {
    const failed = { id: 'd1', status: 'failed', createdAt: 100, finishedAt: 130 };
    const request = { role: 'ceo', text: 'Investigue', at: 90 };
    expect(currentDelegationFailure([failed], [request])).toBe(true);
    expect(currentDelegationFailure([failed], [request, { role: 'ceo', text: 'Novo pedido', at: 150 }])).toBe(false);
    expect(currentDelegationFailure([failed, { id: 'd2', status: 'done', createdAt: 140, finishedAt: 160 }], [request])).toBe(false);
  });
  it('mostra a falha do pedido atual e ignora falhas antigas após uma resposta', () => {
    const queue = [{ id: 'q1', status: 'failed', createdAt: 100, recordedAt: 110 }];
    const request = { role: 'ceo', text: 'Investigue', at: 110, delegationId: 'inbox:q1' };
    expect(currentDirectorFailure(queue, [request])).toBe(true);
    expect(currentDirectorFailure(queue, [request, { role: 'director', text: 'Encaminhei', at: 120 }])).toBe(false);
    expect(currentDirectorFailure(queue, [request, { role: 'ceo', text: 'Novo pedido', at: 130 }])).toBe(false);
  });
  const proposal = { id: 'd1', status: 'proposed', createdAt: 100 };
  it('não mostra espera por proposta antiga após retorno posterior', () => {
    expect(currentDirectorProposal([proposal], [{ role: 'agent', text: 'Concluído', at: 200 }])).toBeUndefined();
  });
  it('preserva proposta nova e confirmação vinculada', () => {
    expect(currentDirectorProposal([proposal], [{ role: 'ceo', text: 'Pedido', at: 90 }])).toEqual(proposal);
    expect(currentDirectorProposal([proposal], [{ role: 'director', text: 'Confirme a delegação', at: 120, delegationId: 'd1' }])).toEqual(proposal);
  });
  it('não trata uma fila automática como pedido de confirmação', () => {
    expect(currentDirectorProposal([{ ...proposal, auto: true }], [])).toBeUndefined();
  });
  it('conta propostas separadamente das delegações em execução', () => {
    expect(directorDelegationSummary([
      { id: 'p1', status: 'proposed' },
      { id: 'p2', status: 'proposed' },
      { id: 'w1', status: 'dispatching' },
      { id: 'w2', status: 'working' },
      { id: 'd1', status: 'done' },
    ])).toEqual({ proposed: 2, running: 2 });
  });
});
