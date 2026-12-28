import { describe, expect, it, vi } from 'vitest';
import type { AuditEvent, AuditKind } from './journal';
import type { DirectorStore } from '../directors/store';
import { operationalAlerts, recoverDirectorDeliveries, recoverRecordedResults } from './control';

function event(kind: AuditKind, reference: string, at: number, target?: string): AuditEvent {
  return { id: `${kind}-${reference}-${at}`, area: 'director', kind, reference, trace: 't', at, target };
}

describe('controle operacional', () => {
  it('ignora animações e aberturas sem tarefa', () => {
    const observed = { ...event('observed', 'a', 1), trace: 'office:a:1' };
    expect(operationalAlerts([observed, event('opened', 't', 1)], { now: 1_000, stallMs: 10 })).toEqual([]);
  });
  it('aguarda o prazo e identifica encaminhamento sem aceitação', () => {
    const rows = [event('requested', 't', 1), event('forwarded', 'd', 2)];
    expect(operationalAlerts(rows, { now: 5, stallMs: 10 })).toEqual([]);
    expect(operationalAlerts(rows, { now: 20, stallMs: 10 })[0]).toMatchObject({
      trace: 't', state: 'stalled', missing: expect.arrayContaining(['accepted', 'delivered']),
    });
  });
  it('não confunde retorno intermediário com entrega ao CEO', () => {
    const rows = [event('requested', 't', 1), event('delivered', 'd', 2, 'Diretor')];
    expect(operationalAlerts(rows, { now: 20, stallMs: 10 })[0].missing).toContain('delivered');
    rows.push(event('delivered', 'd', 3, 'CEO'));
    expect(operationalAlerts(rows, { now: 20, stallMs: 10 })).toEqual([]);
  });
  it('sinaliza falha atual e supera falha anterior à entrega final', () => {
    const rows = [event('requested', 't', 1), event('failed', 'd', 2)];
    expect(operationalAlerts(rows, { now: 3 })[0].state).toBe('failed');
    rows.push(event('delivered', 't', 4, 'CEO'));
    expect(operationalAlerts(rows, { now: 5, stallMs: 10 })).toEqual([]);
  });
  it('restaura somente retorno local concluído e não duplica após nova passagem', () => {
    const threads: Record<string, Array<{ delegationId: string; kind: string }>> = { a: [], b: [] };
    const records = [{ id: 'a', name: 'A', delegations: [{ id: 'd', trace: 't', status: 'done', result: 'Resultado',
      finishedAt: 100, targetName: 'Agente', handoffAncestors: ['b'] }] }, { id: 'b', name: 'B', delegations: [] }];
    const get = (id: string) => { const row = records.find(r => r.id === id); return row && { ...row, thread: threads[id] }; };
    const append = vi.fn((id: string, msg: { delegationId: string; kind: string }) => {
      threads[id].push({ delegationId: msg.delegationId, kind: msg.kind }); return get(id);
    });
    const directors = { list: () => records, get, append } as unknown as DirectorStore;
    const audit = vi.fn();
    expect(recoverRecordedResults({ directors, audit, now: () => 200 })).toBe(2);
    expect(recoverRecordedResults({ directors, audit, now: () => 200 })).toBe(0);
    expect(append).toHaveBeenCalledTimes(2);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ kind: 'delivered', target: 'CEO' }));
  });
  it('não restaura tarefas incertas ou antigas', () => {
    const directors = { list: () => [{ id: 'a', delegations: [
      { id: 'd', trace: 't', status: 'working', result: 'Parcial', finishedAt: 100 },
      { id: 'e', trace: 't', status: 'done', result: 'Antigo', finishedAt: 100 },
    ] }] } as unknown as DirectorStore;
    expect(recoverRecordedResults({ directors, now: () => 2 * 86_400_000 })).toBe(0);
  });
  it('recupera o retorno integral em vez do resumo curto', () => {
    const threads: Record<string, Array<{ delegationId: string; kind: string; text?: string }>> = { a: [] };
    const records = [{ id: 'a', name: 'A', delegations: [{ id: 'd', trace: 't', status: 'done',
      result: 'Resultado integral com todos os detalhes', summary: 'Resumo curto', finishedAt: 100 }] }];
    const directors = {
      list: () => records,
      get: () => ({ ...records[0], thread: threads.a }),
      append: vi.fn((_id: string, msg: { delegationId: string; kind: string; text?: string }) => {
        threads.a.push(msg); return { ...records[0], thread: threads.a };
      }),
    } as unknown as DirectorStore;
    expect(recoverRecordedResults({ directors, now: () => 200 })).toBe(1);
    expect(threads.a[0]?.text).toContain('Resultado integral');
  });
  it('regulariza documentação e relato determinístico de delegação concluída sem aba aberta', () => {
    const director = { id: 'a', name: 'A', delegations: [{ id: 'd', trace: 't', status: 'done',
      result: 'FX_STATUS=OK\nResumo: tudo certo', summary: 'Resumo: curto', targetName: 'Agente',
      project: 'C:\\P', projectName: 'Projeto', createdAt: 100, finishedAt: 100 }] };
    const store = {
      list: () => [director],
      updateDelegation: vi.fn((_id: string, _did: string, patch: Record<string, unknown>) => {
        Object.assign(director.delegations[0], patch);
        return { ...director };
      }),
      append: vi.fn(() => ({ ...director })),
    } as unknown as DirectorStore;
    const document = vi.fn(() => true);
    expect(recoverDirectorDeliveries({ directors: store, document, now: () => 105 })).toEqual({ documented: 0, reported: 0 });
    expect(recoverDirectorDeliveries({ directors: store, document, now: () => 100 + 60_000 })).toEqual({ documented: 1, reported: 1 });
    expect(document).toHaveBeenCalledTimes(1);
    expect(director.delegations[0]).toMatchObject({ docRecorded: true, report: expect.stringContaining('Agente concluiu Projeto') });
    expect(store.append).toHaveBeenCalledWith('a', expect.objectContaining({ role: 'director', kind: 'report', delegationId: 'd' }));
    expect(recoverDirectorDeliveries({ directors: store, document, now: () => 100 + 61_000 })).toEqual({ documented: 0, reported: 0 });
  });
});
