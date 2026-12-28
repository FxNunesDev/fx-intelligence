import { join, resolve } from 'node:path';
import type { AutomationEvidenceStat } from '../../shared/business-evidence';
import { statLocalEvidence } from './evidence';

export type JobAuditVerdict = 'success' | 'failed' | 'pending' | 'invalid' | 'stale';

/** Avaliação somente leitura. Um marcador antigo ou futuro nunca comprova a janela esperada. */
export function evaluateJobCycleAudit(
  evidence: AutomationEvidenceStat,
  sinceMs: number,
  nowMs: number,
): { verdict: JobAuditVerdict; reason: string; execution?: string; timestamp?: string; code?: number } {
  if (!Number.isFinite(sinceMs) || !Number.isFinite(nowMs)) {
    return { verdict: 'invalid', reason: 'invalid-time-window' };
  }
  if (sinceMs > nowMs) return { verdict: 'pending', reason: 'expected-window-not-started' };
  if (evidence.state === 'missing') return { verdict: 'pending', reason: 'marker-missing' };
  if (evidence.state !== 'ok' || !evidence.jobCycle?.marker) {
    return { verdict: 'invalid', reason: evidence.reason ?? 'marker-unavailable' };
  }
  const { marker, outcome } = evidence.jobCycle;
  const details = { execution: marker.execucao, timestamp: marker.timestamp, code: marker.codigo };
  if (marker.timestampMs > nowMs) return { verdict: 'invalid', reason: 'future-marker', ...details };
  if (marker.timestampMs < sinceMs) return { verdict: 'stale', reason: 'before-expected-window', ...details };
  if (outcome !== 'success' || !marker.sucesso || marker.codigo !== 0 || marker.dry_run) {
    return { verdict: 'failed', reason: outcome, ...details };
  }
  return { verdict: 'success', reason: 'validated-success-marker', ...details };
}

/** O único arquivo cujo conteúdo pode ser aberto é o marcador operacional fixo. */
export async function auditLocalJobCycle(root: string, sinceMs: number, nowMs = Date.now()) {
  const base = resolve(root);
  const path = join(base, 'rotina', 'controle', 'operacao_real', 'ULTIMO_CICLO.json');
  const [evidence] = await statLocalEvidence([{ criterionId: 'job-cycle-audit', path, root: base }]);
  return evaluateJobCycleAudit(evidence, sinceMs, nowMs);
}
