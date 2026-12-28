import { describe, expect, it } from 'vitest';
import type { AutomationCriterion, AutomationEvidenceStat } from './business-evidence';
import { businessHistoryKind, evaluateBusinessEvidence } from './business-evidence';

const now = 1_800_000_000_000;
const criterion = (over: Partial<AutomationCriterion> = {}): AutomationCriterion => ({
  id: 'c1', taskId: 't1', computerId: 'local', path: 'C:\\Projetos\\App\\saida.csv', enabled: true, createdAt: 1, updatedAt: 1, ...over,
});
const stat = (over: Partial<AutomationEvidenceStat> = {}): AutomationEvidenceStat => ({
  criterionId: 'c1', path: 'C:\\Projetos\\App\\saida.csv', state: 'ok', exists: true, sizeBytes: 2_000, modifiedAt: now - 60_000, ...over,
});

describe('evidências de resultado de negócio', () => {
  it('BIS-01: arquivo existente, atualizado e com tamanho mínimo comprova o resultado', () => {
    const result = evaluateBusinessEvidence([criterion({ minSizeBytes: 1_000, maxAgeMinutes: 30 })], [stat()], now, 'local', 't1');
    expect(result.businessStatus).toBe('verified-ok');
    expect(result.reason).toBe('ok');
    expect(result.checks[0]).toMatchObject({ state: 'ok', reason: 'ok', sizeBytes: 2_000 });
    expect(businessHistoryKind(result.businessStatus)).toBe('business-verified');
  });

  it('BIS-02: arquivo ausente, que não é arquivo ou menor que o mínimo gera falha comprovada', () => {
    expect(evaluateBusinessEvidence([criterion()], [stat({ state: 'missing', exists: false })], now, 'local', 't1')).toMatchObject({
      businessStatus: 'verified-failed', reason: 'missing', checks: [{ state: 'failed', reason: 'missing' }],
    });
    expect(evaluateBusinessEvidence([criterion()], [stat({ state: 'not-file', exists: true })], now, 'local', 't1')).toMatchObject({
      businessStatus: 'verified-failed', reason: 'not-file',
    });
    expect(evaluateBusinessEvidence([criterion({ minSizeBytes: 5_000 })], [stat({ sizeBytes: 100 })], now, 'local', 't1')).toMatchObject({
      businessStatus: 'verified-failed', reason: 'too-small', checks: [{ state: 'failed', reason: 'too-small' }],
    });
    expect(businessHistoryKind('verified-failed')).toBe('business-failed');
  });

  it('BIS-03: arquivo sem atualização dentro da validade gera evidência vencida', () => {
    const result = evaluateBusinessEvidence([criterion({ maxAgeMinutes: 30 })], [stat({ modifiedAt: now - 31 * 60_000 })], now, 'local', 't1');
    expect(result.businessStatus).toBe('evidence-expired');
    expect(result.reason).toBe('too-old');
    expect(result.checks[0]).toMatchObject({ state: 'expired', reason: 'too-old' });
    expect(businessHistoryKind(result.businessStatus)).toBe('business-expired');
  });

  it('BIS-04: acesso negado ou caminho não autorizado nunca vira sucesso', () => {
    const denied = evaluateBusinessEvidence([criterion()], [stat({ state: 'denied', error: 'EACCES' })], now, 'local', 't1');
    expect(denied.businessStatus).toBe('unknown');
    expect(denied.reason).toBe('access-denied');
    expect(denied.checks[0]).toMatchObject({ state: 'denied', reason: 'access-denied' });

    const unauthorized = evaluateBusinessEvidence([criterion()], [stat({ state: 'denied', reason: 'path-not-authorized', error: 'fora' })], now, 'local', 't1');
    expect(unauthorized.businessStatus).toBe('unknown');
    expect(unauthorized.reason).toBe('path-not-authorized');
  });

  it('BIS-05: sem critério ou sem resultado de verificação permanece não verificado', () => {
    expect(evaluateBusinessEvidence([], [], now, 'local', 't1')).toMatchObject({ businessStatus: 'unknown', reason: 'no-criteria', checks: [] });
    expect(evaluateBusinessEvidence([criterion({ enabled: false })], [], now, 'local', 't1')).toMatchObject({ businessStatus: 'unknown', reason: 'no-criteria' });
    expect(evaluateBusinessEvidence([criterion()], [], now, 'local', 't1')).toMatchObject({ businessStatus: 'unknown', reason: 'error' });
  });

  it('BIS-06: falha tem prioridade sobre vencida e múltiplos critérios exigem todos verificados', () => {
    const second = criterion({ id: 'c2', path: 'C:\\Projetos\\App\\outro.csv', maxAgeMinutes: 10 });
    const stats = [
      stat({ criterionId: 'c1', modifiedAt: now - 3_600_000 }),
      stat({ criterionId: 'c2', state: 'missing', exists: false }),
    ];
    expect(evaluateBusinessEvidence([criterion(), second], stats, now, 'local', 't1')).toMatchObject({ businessStatus: 'verified-failed', reason: 'missing' });
    const okStats = [stat({ criterionId: 'c1' }), stat({ criterionId: 'c2', path: second.path })];
    expect(evaluateBusinessEvidence([criterion(), second], okStats, now, 'local', 't1').businessStatus).toBe('verified-ok');
  });
});
