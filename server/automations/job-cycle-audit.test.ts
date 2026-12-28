import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AutomationEvidenceStat } from '../../shared/business-evidence';
import { parseJobCycleMarkerText, parseJobIsoTimestamp } from '../../shared/job-cycle-marker';
import { auditLocalJobCycle, evaluateJobCycleAudit } from './job-cycle-audit';

const timestamp = '2026-12-21T07:31:00-03:00';
const now = Date.parse('2026-12-21T08:00:00-03:00');
const since = Date.parse('2026-12-21T07:30:00-03:00');
function evidence(overrides: Record<string, unknown> = {}): AutomationEvidenceStat {
  const parsed = parseJobCycleMarkerText(JSON.stringify({
    schema: 1, timestamp, execucao: 'test-01', status: 'SUCESSO', sucesso: true, codigo: 0, dry_run: false, ...overrides,
  }));
  if (!parsed.ok) throw new Error(parsed.reason);
  return { criterionId: 'test', path: 'ULTIMO_CICLO.json', state: 'ok', jobCycle: { outcome: parsed.outcome, marker: parsed.marker } };
}
describe('auditoria ROTINA', () => {
  it('exige horário ISO com fuso e calendário válido para a janela', () => {
    expect(parseJobIsoTimestamp('2026-12-21T07:30:00-03:00')).toBe(since);
    for (const value of ['2026-02-30T07:30:00-03:00', '2026-12-21T07:30:00', '2026-12-21', 'inválido']) {
      expect(parseJobIsoTimestamp(value)).toBeUndefined();
    }
  });
  it('aceita o limite inicial inclusivo e recusa janelas inválidas', () => {
    const item = evidence({ timestamp: '2026-12-21T07:30:00-03:00' });
    expect(evaluateJobCycleAudit(item, since, now).verdict).toBe('success');
    expect(evaluateJobCycleAudit(item, since + 1, now).verdict).toBe('stale');
    expect(evaluateJobCycleAudit(item, NaN, now).verdict).toBe('invalid');
    expect(evaluateJobCycleAudit(item, since, Infinity).verdict).toBe('invalid');
  });
  it('lê somente o marcador fixo no diretório autorizado', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fx-job-audit-'));
    try {
      const dir = join(root, 'rotina', 'controle', 'operacao_real');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'ULTIMO_CICLO.json'), JSON.stringify({
        schema: 1, timestamp, execucao: 'test-01', status: 'SUCESSO', sucesso: true, codigo: 0, dry_run: false,
      }));
      expect(await auditLocalJobCycle(root, since, now)).toMatchObject({ verdict: 'success', execution: 'test-01' });
      expect(await auditLocalJobCycle(root, since + 120_000, now)).toMatchObject({ verdict: 'stale' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it('confirma somente sucesso dentro da janela', () => {
    expect(evaluateJobCycleAudit(evidence(), since, now).verdict).toBe('success');
    expect(evaluateJobCycleAudit(evidence(), since + 120_000, now).verdict).toBe('stale');
    expect(evaluateJobCycleAudit(evidence(), since, since).verdict).toBe('invalid');
  });
  it('recusa erro, adiamento e simulação', () => {
    for (const item of [
      evidence({ status: 'ERRO', sucesso: false, codigo: 20 }),
      evidence({ status: 'ADIADO', sucesso: false, codigo: 1 }),
      evidence({ dry_run: true }),
    ]) expect(evaluateJobCycleAudit(item, since, now).verdict).toBe('failed');
  });
  it('distingue marcador ausente e inválido', () => {
    const base = { criterionId: 'test', path: 'marker' };
    expect(evaluateJobCycleAudit({ ...base, state: 'missing' }, since, now).verdict).toBe('pending');
    expect(evaluateJobCycleAudit({ ...base, state: 'denied', reason: 'access-denied' }, since, now).verdict).toBe('invalid');
    expect(evaluateJobCycleAudit(evidence(), now, since).verdict).toBe('pending');
  });
});
