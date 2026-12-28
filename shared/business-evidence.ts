// Monitoramento de resultados de negócio: evidências locais verificáveis
// (existência, tamanho mínimo e data de atualização de arquivos de saída). Sem IA e sem execução de tarefas.
// Exceção específica: ULTIMO_CICLO.json tem conteúdo operacional validado por esquema estrito.
import type { JobCycleMarkerSummary } from './job-cycle-marker';
import { isJobCycleMarkerPath } from './job-cycle-marker';
import { expandDatedEvidencePath } from './date-evidence';

export type AutomationBusinessStatus = 'unknown' | 'verified-ok' | 'verified-failed' | 'evidence-expired';

export type AutomationEvidenceReason =
  | 'ok'
  | 'missing'
  | 'not-file'
  | 'too-small'
  | 'too-large'
  | 'too-old'
  | 'access-denied'
  | 'path-not-authorized'
  | 'error'
  | 'no-criteria'
  | 'not-checked'
  | 'job-invalid-json'
  | 'job-invalid-schema'
  | 'job-timestamp-invalid'
  | 'job-timestamp-future'
  | 'job-dry-run'
  | 'job-failed'
  | 'job-postponed'
  | 'job-blocked'
  | 'job-validation-unavailable';

export type AutomationEvidenceCheckState = 'ok' | 'failed' | 'expired' | 'denied' | 'error';

export interface AutomationCriterion {
  id: string;
  taskId: string;
  computerId: string;
  label?: string;
  /** Caminho absoluto normalizado e validado contra as raízes autorizadas do computador/tarefa. */
  path: string;
  minSizeBytes?: number;
  maxAgeMinutes?: number;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export type AutomationJobCycleOutcome = 'success' | 'failed' | 'postponed' | 'blocked' | 'dry-run' | 'invalid';

/** Resultado operacional validado de ULTIMO_CICLO.json (sem dados financeiros). */
export interface AutomationJobCycleEvidence {
  outcome: AutomationJobCycleOutcome;
  reason?: AutomationEvidenceReason;
  marker?: JobCycleMarkerSummary;
}

/** Metadados somente leitura obtidos de um arquivo. Para ULTIMO_CICLO.json inclui o resumo validado. */
export interface AutomationEvidenceStat {
  criterionId: string;
  path: string;
  state: 'ok' | 'missing' | 'not-file' | 'denied' | 'error';
  exists?: boolean;
  sizeBytes?: number;
  modifiedAt?: number;
  reason?: AutomationEvidenceReason;
  error?: string;
  jobCycle?: AutomationJobCycleEvidence;
}

export interface AutomationEvidenceCheck {
  criterionId: string;
  path: string;
  label?: string;
  state: AutomationEvidenceCheckState;
  reason: AutomationEvidenceReason;
  checkedAt: number;
  exists?: boolean;
  sizeBytes?: number;
  modifiedAt?: number;
  minSizeBytes?: number;
  maxAgeMinutes?: number;
  error?: string;
  jobCycle?: JobCycleMarkerSummary;
}

export interface AutomationTaskEvidence {
  taskId: string;
  computerId: string;
  businessStatus: AutomationBusinessStatus;
  reason: AutomationEvidenceReason;
  checkedAt?: number;
  checks: AutomationEvidenceCheck[];
  /** Sinalização de snapshot: dado preservado por computador offline ou evidência vencida. */
  stale?: boolean;
  offline?: boolean;
}

export interface AutomationEvidenceEvaluation {
  businessStatus: AutomationBusinessStatus;
  reason: AutomationEvidenceReason;
  checks: AutomationEvidenceCheck[];
}

function cleanError(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 240) : undefined;
}

/**
 * Avalia critérios + metadados locais. Regras:
 * - sem critério habilitado => unknown (nunca sucesso por código técnico);
 * - arquivo ausente/não-arquivo/menor que o mínimo => verified-failed;
 * - arquivo mais antigo que maxAgeMinutes => evidence-expired (se não houver falha);
 * - acesso negado/erro de leitura => unknown (não verificado), nunca sucesso;
 * - todos os critérios verificados => verified-ok.
 */
export function evaluateBusinessEvidence(
  criteria: readonly AutomationCriterion[],
  stats: readonly AutomationEvidenceStat[],
  now: number,
  computerId: string,
  taskId: string,
): AutomationEvidenceEvaluation {
  const enabled = criteria.filter((criterion) => criterion.enabled);
  if (!enabled.length) return { businessStatus: 'unknown', reason: 'no-criteria', checks: [] };
  const byId = new Map(stats.map((stat) => [stat.criterionId, stat]));
  const checks: AutomationEvidenceCheck[] = enabled.map((criterion) => {
    const stat = byId.get(criterion.id);
    const isJobMarker = isJobCycleMarkerPath(criterion.path);
    const dated = expandDatedEvidencePath(criterion.path, now);
    const base: AutomationEvidenceCheck = {
      criterionId: criterion.id,
      path: dated.kind === 'invalid' ? criterion.path : dated.path,
      ...(criterion.label ? { label: criterion.label } : {}),
      state: 'error',
      reason: 'error',
      checkedAt: now,
      ...(criterion.minSizeBytes !== undefined ? { minSizeBytes: criterion.minSizeBytes } : {}),
      ...(criterion.maxAgeMinutes !== undefined ? { maxAgeMinutes: criterion.maxAgeMinutes } : {}),
    };
    if (dated.kind === 'invalid' || (dated.kind === 'dated' && criterion.maxAgeMinutes === undefined)) {
      return { ...base, reason: 'path-not-authorized' };
    }
    if (!stat) return { ...base, reason: 'error', error: 'sem resultado da verificação' };
    if (dated.kind === 'dated' && stat.path !== dated.path) return { ...base, state: 'denied', reason: 'path-not-authorized' };
    if (stat.state === 'denied') {
      return {
        ...base,
        state: 'denied',
        reason: stat.reason ?? 'access-denied',
        ...(stat.path !== criterion.path ? { path: stat.path } : {}),
        ...(cleanError(stat.error) ? { error: cleanError(stat.error) } : {}),
      };
    }
    if (stat.state === 'missing') {
      return { ...base, state: 'failed', reason: 'missing', exists: false, ...(cleanError(stat.error) ? { error: cleanError(stat.error) } : {}) };
    }
    if (stat.state === 'not-file') {
      return { ...base, state: 'failed', reason: 'not-file', exists: true, ...(cleanError(stat.error) ? { error: cleanError(stat.error) } : {}) };
    }
    if (stat.state === 'error') {
      return { ...base, state: 'error', reason: stat.reason ?? 'error', ...(cleanError(stat.error) ? { error: cleanError(stat.error) } : {}) };
    }
    const sizeBytes = typeof stat.sizeBytes === 'number' && Number.isFinite(stat.sizeBytes) && stat.sizeBytes >= 0 ? Math.trunc(stat.sizeBytes) : undefined;
    const modifiedAt = typeof stat.modifiedAt === 'number' && Number.isFinite(stat.modifiedAt) ? Math.trunc(stat.modifiedAt) : undefined;
    if (dated.kind === 'dated' && (modifiedAt === undefined || modifiedAt > now)) {
      return { ...base, reason: 'error' };
    }
    const jobEvidence = stat.jobCycle;
    const marker = jobEvidence?.marker;
    const withMeta: AutomationEvidenceCheck = {
      ...base,
      state: 'ok',
      reason: 'ok',
      exists: true,
      ...(sizeBytes !== undefined ? { sizeBytes } : {}),
      ...(modifiedAt !== undefined ? { modifiedAt } : {}),
      ...(marker ? { jobCycle: marker } : {}),
    };
    if (criterion.minSizeBytes !== undefined && (sizeBytes === undefined || sizeBytes < criterion.minSizeBytes)) {
      return { ...withMeta, state: 'failed', reason: 'too-small' };
    }
    if (isJobMarker) {
      if (!jobEvidence) {
        // Workers ainda respondem apenas metadados; nunca confirmar o marcador sem validar o conteúdo.
        return { ...withMeta, state: 'error', reason: 'job-validation-unavailable' };
      }
      if (jobEvidence.outcome === 'invalid') {
        const reason = jobEvidence.reason ?? 'job-invalid-schema';
        return { ...withMeta, state: reason === 'too-large' ? 'failed' : 'error', reason };
      }
      if (!marker) return { ...withMeta, state: 'error', reason: 'job-validation-unavailable' };
      if (marker.timestampMs > now) return { ...withMeta, state: 'error', reason: 'job-timestamp-future' };
      if (jobEvidence.outcome !== 'success') {
        const reason = jobEvidence.outcome === 'dry-run'
          ? 'job-dry-run'
          : jobEvidence.outcome === 'postponed'
            ? 'job-postponed'
            : jobEvidence.outcome === 'blocked'
              ? 'job-blocked'
              : 'job-failed';
        return { ...withMeta, state: 'failed', reason };
      }
    }
    if (criterion.maxAgeMinutes !== undefined) {
      if (modifiedAt === undefined) return { ...withMeta, state: 'error', reason: 'error', error: 'data de atualização indisponível' };
      const maxAgeMs = criterion.maxAgeMinutes * 60_000;
      if (now - modifiedAt > maxAgeMs) return { ...withMeta, state: 'expired', reason: 'too-old' };
      if (marker && now - marker.timestampMs > maxAgeMs) return { ...withMeta, state: 'expired', reason: 'too-old' };
    }
    return withMeta;
  });

  const failed = checks.find((check) => check.state === 'failed');
  if (failed) return { businessStatus: 'verified-failed', reason: failed.reason, checks };
  const expired = checks.find((check) => check.state === 'expired');
  if (expired) return { businessStatus: 'evidence-expired', reason: expired.reason, checks };
  const denied = checks.find((check) => check.state === 'denied');
  if (denied) return { businessStatus: 'unknown', reason: denied.reason, checks };
  const errored = checks.find((check) => check.state === 'error');
  if (errored) return { businessStatus: 'unknown', reason: errored.reason, checks };
  if (checks.every((check) => check.state === 'ok')) return { businessStatus: 'verified-ok', reason: 'ok', checks };
  return { businessStatus: 'unknown', reason: 'not-checked', checks };
}

/** Evidência sintética de "sem critério / não verificado", usada quando o FX ainda não verificou a tarefa. */
export function unknownTaskEvidence(taskId: string, computerId: string, reason: AutomationEvidenceReason = 'no-criteria'): AutomationTaskEvidence {
  return { taskId, computerId, businessStatus: 'unknown', reason, checks: [] };
}

/** Converte uma mudança de businessStatus no tipo de evento de histórico correspondente. */
export function businessHistoryKind(status: AutomationBusinessStatus): 'business-verified' | 'business-failed' | 'business-expired' | 'business-unverified' {
  if (status === 'verified-ok') return 'business-verified';
  if (status === 'verified-failed') return 'business-failed';
  if (status === 'evidence-expired') return 'business-expired';
  return 'business-unverified';
}
