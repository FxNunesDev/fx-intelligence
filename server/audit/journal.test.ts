import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AuditJournal, inspectTrace } from './journal';
import { DirectorStore } from '../directors/store';

const dirs: string[] = [];
function journal() {
  const dir = mkdtempSync(join(tmpdir(), 'fx-audit-test-')); dirs.push(dir);
  return { dir, log: new AuditJournal(dir, () => new Date(2026, 11, 21, 12).getTime()) };
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('auditoria local', () => {
  it('sinaliza lacunas sem confundir relato com resultado verificado', () => {
    const events = (...kinds: Parameters<typeof inspectTrace>[0][number]['kind'][]) => kinds.map(kind => ({ kind }));
    expect(inspectTrace(events('requested', 'forwarded', 'reported')))
      .toEqual({ state: 'incomplete', missing: ['accepted', 'delivered'] });
    expect(inspectTrace(events('requested', 'forwarded', 'accepted', 'started', 'reported')))
      .toEqual({ state: 'incomplete', missing: ['delivered'] });
    expect(inspectTrace(events('requested', 'forwarded', 'accepted', 'started', 'reported', 'delivered')).state).toBe('delivered');
    expect(inspectTrace(events('requested', 'forwarded', 'refused')).state).toBe('failed');
    expect(inspectTrace(events('requested', 'forwarded')).state).toBe('pending');
    const { dir, log } = journal();
    log.record({ area: 'director', kind: 'requested', reference: 'a', trace: 'turn' });
    log.record({ area: 'director', kind: 'reported', reference: 'b', trace: 'turn' });
    expect(new AuditJournal(dir).trace('turn').inspection.state).toBe('reported');
    expect(inspectTrace(events('opened', 'closed')).state).toBe('closed');
    expect(inspectTrace(events('observed')).state).toBe('observed');
    expect(inspectTrace([
      { kind: 'requested', reference: 'root' }, { kind: 'forwarded', reference: 'a' },
      { kind: 'accepted', reference: 'a' }, { kind: 'started', reference: 'a' }, { kind: 'forwarded', reference: 'b' },
      { kind: 'reported', reference: 'a' },
    ])).toMatchObject({ state: 'incomplete', missing: ['delivered', 'accepted'] });
  });
  it('preserva abertura, aceite e recusa com identificador de sequência', () => {
    const { dir, log } = journal();
    for (const kind of ['opened', 'accepted', 'refused'] as const) log.record({ area: 'worker', kind, reference: 'task', trace: 'turn' });
    const reloaded = new AuditJournal(dir);
    expect(reloaded.query().filter(e => e.trace === 'turn').map(e => e.kind)).toEqual(['refused', 'accepted', 'opened']);
  });
  it('não confunde proposta com encaminhamento ou execução', () => {
    const { log } = journal();
    const store = new DirectorStore(undefined, log.record);
    const created = store.create({ pc: 'local', pcName: 'NOTEBOOK', name: 'Diretor', engine: 'codex',
      modelID: 'gpt-6.2-sol', effort: 'medium', mode: 'plan', directory: 'C:\\P',
      ref: { kind: 'local-codex', threadId: 't', directory: 'C:\\P' } });
    if (!created.ok) throw new Error('diretor');
    const added = store.addDelegation(created.director.id, { targetKey: 'a', targetKind: 'local-codex', targetName: 'Ana',
      project: 'P', projectName: 'P', instruction: 'Verificar', complexity: 'low', status: 'proposed', auto: true });
    if (!added.ok) throw new Error('delegação');
    expect(log.query('P').map(e => e.kind)).toEqual(['requested']);
    store.updateDelegation(created.director.id, added.delegation.id, { status: 'sent' });
    expect(log.query('P').map(e => e.kind)).toEqual(['forwarded', 'requested']);
  });

  it('registra a resposta de falha e sua entrega ao diretor', () => {
    const { log } = journal();
    const store = new DirectorStore(undefined, log.record);
    const created = store.create({ pc: 'local', pcName: 'NOTEBOOK', name: 'Diretor', engine: 'codex',
      modelID: 'gpt-6.2-sol', effort: 'medium', mode: 'plan', directory: 'C:\\P',
      ref: { kind: 'local-codex', threadId: 't', directory: 'C:\\P' } });
    if (!created.ok) throw new Error('diretor');
    const id = created.director.id;
    const added = store.addDelegation(id, { id: 'd', targetKey: 'a', targetKind: 'fx', targetName: 'Ana',
      project: 'P', projectName: 'P', instruction: 'Conferir', complexity: 'low', status: 'proposed', auto: true, trace: 'turn' });
    if (!added.ok) throw new Error('delegação');
    store.updateDelegation(id, 'd', { status: 'failed', error: 'Arquivo ausente', result: 'Não foi possível ler o arquivo.' });
    store.append(id, { role: 'agent', kind: 'return', author: 'Ana', delegationId: 'd', trace: 'turn', text: 'Não foi possível ler o arquivo.' });
    const events = log.trace('turn').items;
    expect(events).toContainEqual(expect.objectContaining({ kind: 'failed', reason: 'Arquivo ausente', summary: 'Não foi possível ler o arquivo.' }));
    expect(events).toContainEqual(expect.objectContaining({ kind: 'delivered', target: 'Diretor', summary: 'Não foi possível ler o arquivo.' }));
  });

  it('inclui o resultado entregue no rastro de uma delegação concluída', () => {
    const { log } = journal();
    const store = new DirectorStore(undefined, log.record);
    const created = store.create({ pc: 'local', pcName: 'NOTEBOOK', name: 'Diretor', engine: 'codex',
      modelID: 'gpt-6.2-sol', effort: 'medium', mode: 'plan', directory: 'C:\\P',
      ref: { kind: 'local-codex', threadId: 't', directory: 'C:\\P' } });
    if (!created.ok) throw new Error('diretor');
    const id = created.director.id;
    const added = store.addDelegation(id, { id: 'd', targetKey: 'a', targetKind: 'fx', targetName: 'Ana',
      project: 'P', projectName: 'P', instruction: 'Conferir', complexity: 'low', status: 'proposed', auto: true, trace: 'turn' });
    if (!added.ok) throw new Error('delegação');
    store.updateDelegation(id, 'd', { status: 'sent' });
    store.updateDelegation(id, 'd', { status: 'working' });
    store.updateDelegation(id, 'd', { status: 'done', result: 'Conferência concluída.' });
    expect(log.trace('turn').items).toContainEqual(expect.objectContaining({ kind: 'delivered', target: 'CEO', summary: 'Conferência concluída.' }));
    expect(store.get(id)?.thread.at(-1)?.text).toBe('Conferência concluída.');
  });
  it('separa solicitação, relato e revisão e persiste sem credenciais', () => {
    const { dir, log } = journal();
    log.record({ area: 'director', kind: 'requested', reference: 'a', project: 'P', summary: 'senha=segredo123' });
    log.record({ area: 'specialist', kind: 'reported', reference: 'a', project: 'P', summary: 'Teste passou' });
    expect(log.knowledge('P')).toEqual([]);
    const report = log.query('P')[0];
    expect(log.review(report.id, true, 'Fábio', '')).toBe(false);
    expect(log.review(report.id, true, 'Fábio', 'Teste local 3/3')).toBe(true);
    expect(log.knowledge('p')).toHaveLength(1);
    expect(readFileSync(join(dir, '2026-12-21.jsonl'), 'utf8')).not.toContain('segredo123');
    const reloaded = new AuditJournal(dir);
    expect(reloaded.knowledge('P')[0].evidence).toBe('Teste local 3/3');
    expect(log.review(report.id, false, 'Fábio', 'Evidência insuficiente')).toBe(true);
    expect(log.knowledge('P')).toEqual([]);
  });
  it('agrupa falhas e escreve relatório sem promover falhas a soluções', () => {
    const { dir, log } = journal();
    for (const reference of ['a', 'b']) log.record({ area: 'worker', kind: 'failed', reference, project: 'P', reason: '429' });
    expect(log.daily().recurring[0]).toMatchObject({ count: 2, reason: 'worker: 429' });
    expect(log.writeDailyReport()).toBe(true);
    expect(readFileSync(join(dir, 'reports', '2026-12-21.md'), 'utf8')).toContain('429');
    expect(log.knowledge('P')).toEqual([]);
  });

  it('separa revisões distintas de observações de automação sem evidência', () => {
    const { log } = journal();
    const report = { area: 'worker', kind: 'reported', reference: 'task', project: 'P', summary: 'Teste concluído' } as const;
    log.record(report);
    log.record(report);
    log.record({ area: 'automation', kind: 'reported', reference: 'run', project: 'P', summary: 'Execução observada' });
    expect(log.daily()).toMatchObject({ pendingReviewCount: 1 });
    const observed = log.query('P')[0];
    expect(log.review(observed.id, true, 'Fábio', 'Código de saída 0')).toBe(false);
    expect(log.review(log.daily().pendingReviews[0].id, true, 'Fábio', 'Teste 3/3')).toBe(true);
    expect(log.daily()).toMatchObject({ pendingReviewCount: 0 });
  });
});
