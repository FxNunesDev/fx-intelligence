import { describe, expect, it } from 'vitest';
import { expandDatedEvidencePath } from './date-evidence';
import { evaluateBusinessEvidence, type AutomationCriterion } from './business-evidence';

const now = new Date(2026, 11, 20, 12, 30).getTime();
const path = 'C:\\Projeto\\saida\\relatorio_{DD-MM-YYYY}_cards.pdf';
const actual = 'C:\\Projeto\\saida\\relatorio_20-12-2026_cards.pdf';
const criterion: AutomationCriterion = { id: 'c', taskId: 't', computerId: 'local', path, maxAgeMinutes: 60, enabled: true, createdAt: 1, updatedAt: 1 };

describe('evidência local com data no nome', () => {
  it('expande somente uma data no nome do arquivo', () => {
    expect(expandDatedEvidencePath(path, now)).toEqual({ kind: 'dated', path: actual });
    expect(expandDatedEvidencePath('saida/{YYYY-MM-DD}.log', now)).toEqual({ kind: 'dated', path: 'saida/2026-12-20.log' });
    expect(expandDatedEvidencePath('saida/fixo.log', now).kind).toBe('fixed');
    for (const invalid of ['{YYYY-MM-DD}/saida.log', 'saida/{date}.log', 'saida/{YYYY-MM-DD}_{DD-MM-YYYY}.log']) {
      expect(expandDatedEvidencePath(invalid, now).kind).toBe('invalid');
    }
    expect(expandDatedEvidencePath(path, Number.NaN).kind).toBe('invalid');
  });

  it('exige caminho expandido, validade e data de modificação válida', () => {
    const stat = { criterionId: 'c', path: actual, state: 'ok' as const, modifiedAt: now - 1_000, sizeBytes: 100 };
    expect(evaluateBusinessEvidence([criterion], [stat], now, 'local', 't').businessStatus).toBe('verified-ok');
    expect(evaluateBusinessEvidence([criterion], [{ ...stat, path }], now, 'local', 't').businessStatus).toBe('unknown');
    expect(evaluateBusinessEvidence([{ ...criterion, maxAgeMinutes: undefined }], [stat], now, 'local', 't').businessStatus).toBe('unknown');
    expect(evaluateBusinessEvidence([criterion], [{ ...stat, modifiedAt: now + 1 }], now, 'local', 't').businessStatus).toBe('unknown');
    expect(evaluateBusinessEvidence([criterion], [{ ...stat, modifiedAt: now - 61 * 60_000 }], now, 'local', 't').businessStatus).toBe('evidence-expired');
  });
});
