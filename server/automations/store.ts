// Persistência das automações: último inventário válido, histórico observado e decisões manuais.
// O arquivo fica no diretório de dados do FX e é gravado de forma atômica.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type {
  AutomationClassification,
  AutomationComputer,
  AutomationHistoryEvent,
  AutomationRefreshStatus,
  AutomationTask,
} from '../../shared/automations';
import type {
  AutomationBusinessStatus,
  AutomationCriterion,
  AutomationEvidenceCheck,
  AutomationEvidenceReason,
  AutomationTaskEvidence,
} from '../../shared/business-evidence';
import type { JobCycleMarkerSummary } from '../../shared/job-cycle-marker';

export const AUTOMATIONS_FILE_VERSION = 2;
export const MAX_AUTOMATION_HISTORY = 1_000;
export const MAX_AUTOMATION_HISTORY_PER_TASK = 50;
export const MAX_CRITERIA_PER_TASK = 10;

interface StoredFile {
  version: number;
  updatedAt?: number;
  refresh?: AutomationRefreshStatus;
  computers?: unknown;
  tasks?: unknown;
  history?: unknown;
  overrides?: unknown;
  criteria?: unknown;
  evidence?: unknown;
}

export interface AutomationStoreOptions {
  now?: () => number;
  maxHistory?: number;
  maxPerTask?: number;
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : undefined;
}
function text(value: unknown, max: number): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
}
function validTask(raw: unknown): AutomationTask | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const v = raw as Record<string, unknown>;
  const id = text(v.id, 200);
  const computerId = text(v.computerId, 120);
  const taskName = text(v.taskName, 260);
  const taskPath = text(v.taskPath, 500);
  if (!id || !computerId || !taskName || !taskPath) return undefined;
  const technical = ['running', 'scheduled', 'disabled', 'never-run', 'error', 'ok', 'unknown'].includes(String(v.technicalStatus))
    ? (v.technicalStatus as AutomationTask['technicalStatus']) : 'unknown';
  const business = ['unknown', 'verified-ok', 'verified-failed', 'evidence-expired'].includes(String(v.businessStatus))
    ? (v.businessStatus as AutomationTask['businessStatus']) : 'unknown';
  const relevance = ['relevant', 'candidate', 'native'].includes(String(v.relevance))
    ? (v.relevance as AutomationTask['relevance']) : 'candidate';
  const classification = ['auto', 'visible', 'hidden'].includes(String(v.classification))
    ? (v.classification as AutomationClassification) : 'auto';
  const task: AutomationTask = {
    id,
    computerId,
    computerName: text(v.computerName, 160) ?? computerId,
    taskName,
    taskPath,
    enabled: v.enabled !== false,
    state: text(v.state, 40) ?? 'Unknown',
    collectedAt: finite(v.collectedAt) ?? 0,
    online: v.online !== false,
    stale: v.stale === true,
    source: 'windows-scheduler',
    technicalStatus: technical,
    businessStatus: business,
    relevance,
    classification,
  };
  const projectName = text(v.projectName, 200);
  if (projectName) task.projectName = projectName;
  const description = text(v.description, 1_000);
  if (description) task.description = description;
  for (const key of ['lastRunAt', 'nextRunAt', 'lastResultCode', 'missedRuns', 'durationMs'] as const) {
    const n = finite(v[key]);
    if (n !== undefined && n >= 0) task[key] = n;
  }
  for (const key of ['executable', 'workingDirectory', 'scriptPath', 'triggerSummary', 'scheduleType', 'frequency', 'resultCodeName'] as const) {
    const s = text(v[key], key === 'triggerSummary' ? 1_000 : 600);
    if (s) task[key] = s;
  }
  if (Array.isArray(v.triggers)) task.triggers = v.triggers.slice(0, 16).filter((t) => t && typeof t === 'object') as AutomationTask['triggers'];
  const businessReason = text(v.businessReason, 120);
  if (businessReason) task.businessReason = businessReason;
  if (v.evidence && typeof v.evidence === 'object') {
    const evidence = validTaskEvidence(v.evidence);
    if (evidence) task.evidence = evidence;
  }
  const criteriaCount = finite(v.criteriaCount);
  if (criteriaCount !== undefined && criteriaCount >= 0) task.criteriaCount = criteriaCount;
  return task;
}

const EVIDENCE_CHECK_STATES = new Set(['ok', 'failed', 'expired', 'denied', 'error']);
const EVIDENCE_REASONS = new Set([
  'ok', 'missing', 'not-file', 'too-small', 'too-large', 'too-old', 'access-denied', 'path-not-authorized',
  'error', 'no-criteria', 'not-checked',
  'job-invalid-json', 'job-invalid-schema', 'job-timestamp-invalid', 'job-timestamp-future',
  'job-dry-run', 'job-failed', 'job-postponed', 'job-blocked', 'job-validation-unavailable',
]);
const BUSINESS_STATUSES = new Set(['unknown', 'verified-ok', 'verified-failed', 'evidence-expired']);

function validJobCycleSummary(raw: unknown): JobCycleMarkerSummary | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const v = raw as Record<string, unknown>;
  if (v.schema !== 1) return undefined;
  if (typeof v.timestamp !== 'string' || !v.timestamp) return undefined;
  const timestampMs = finite(v.timestampMs);
  if (timestampMs === undefined || timestampMs <= 0) return undefined;
  if (typeof v.execucao !== 'string' || !v.execucao) return undefined;
  if (typeof v.status !== 'string' || !v.status) return undefined;
  if (typeof v.sucesso !== 'boolean' || typeof v.dry_run !== 'boolean') return undefined;
  const codigo = finite(v.codigo);
  if (codigo === undefined || codigo < 0 || codigo > 255) return undefined;
  const summary: JobCycleMarkerSummary = {
    schema: 1,
    timestamp: v.timestamp,
    timestampMs,
    execucao: v.execucao,
    status: v.status,
    sucesso: v.sucesso,
    codigo,
    dry_run: v.dry_run,
  };
  for (const key of ['etapa', 'data_inicial', 'data_final', 'checkpoint', 'mensagem'] as const) {
    const value = text(v[key], key === 'mensagem' ? 500 : 120);
    if (value) summary[key] = value;
  }
  const falhas = finite(v.falhas_consecutivas);
  if (falhas !== undefined && falhas >= 0) summary.falhas_consecutivas = falhas;
  if (v.duracao_segundos === null) summary.duracao_segundos = null;
  else if (typeof v.duracao_segundos === 'number' && Number.isFinite(v.duracao_segundos) && v.duracao_segundos >= 0) {
    summary.duracao_segundos = v.duracao_segundos;
  }
  return summary;
}

function validCriterion(raw: unknown): AutomationCriterion | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const v = raw as Record<string, unknown>;
  const id = text(v.id, 120);
  const taskId = text(v.taskId, 200);
  const computerId = text(v.computerId, 120);
  const path = text(v.path, 1_000);
  if (!id || !taskId || !computerId || !path) return undefined;
  const criterion: AutomationCriterion = {
    id,
    taskId,
    computerId,
    path,
    enabled: v.enabled !== false,
    createdAt: finite(v.createdAt) ?? 0,
    updatedAt: finite(v.updatedAt) ?? 0,
  };
  const label = text(v.label, 120);
  if (label) criterion.label = label;
  const minSize = finite(v.minSizeBytes);
  if (minSize !== undefined && minSize >= 0) criterion.minSizeBytes = minSize;
  const maxAge = finite(v.maxAgeMinutes);
  if (maxAge !== undefined && maxAge >= 1) criterion.maxAgeMinutes = maxAge;
  return criterion;
}
function validEvidenceCheck(raw: unknown): AutomationEvidenceCheck | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const v = raw as Record<string, unknown>;
  const criterionId = text(v.criterionId, 120);
  const path = text(v.path, 1_000);
  if (!criterionId || !path || !EVIDENCE_CHECK_STATES.has(String(v.state)) || !EVIDENCE_REASONS.has(String(v.reason))) return undefined;
  const check: AutomationEvidenceCheck = {
    criterionId,
    path,
    state: v.state as AutomationEvidenceCheck['state'],
    reason: v.reason as AutomationEvidenceReason,
    checkedAt: finite(v.checkedAt) ?? 0,
  };
  const label = text(v.label, 120);
  if (label) check.label = label;
  const exists = v.exists === true || v.exists === false ? v.exists : undefined;
  if (exists !== undefined) check.exists = exists;
  for (const key of ['sizeBytes', 'modifiedAt', 'minSizeBytes', 'maxAgeMinutes'] as const) {
    const n = finite(v[key]);
    if (n !== undefined && n >= 0) check[key] = n;
  }
  const error = text(v.error, 240);
  if (error) check.error = error;
  const jobCycle = validJobCycleSummary(v.jobCycle);
  if (jobCycle) check.jobCycle = jobCycle;
  return check;
}
function validTaskEvidence(raw: unknown): AutomationTaskEvidence | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const v = raw as Record<string, unknown>;
  const taskId = text(v.taskId, 200);
  const computerId = text(v.computerId, 120);
  if (!taskId || !computerId || !BUSINESS_STATUSES.has(String(v.businessStatus)) || !EVIDENCE_REASONS.has(String(v.reason))) return undefined;
  const checks = Array.isArray(v.checks)
    ? v.checks.slice(0, 40).flatMap((item) => { const parsed = validEvidenceCheck(item); return parsed ? [parsed] : []; })
    : [];
  const evidence: AutomationTaskEvidence = {
    taskId,
    computerId,
    businessStatus: v.businessStatus as AutomationBusinessStatus,
    reason: v.reason as AutomationEvidenceReason,
    checks,
  };
  const checkedAt = finite(v.checkedAt);
  if (checkedAt !== undefined && checkedAt > 0) evidence.checkedAt = checkedAt;
  if (v.stale === true) evidence.stale = true;
  if (v.offline === true) evidence.offline = true;
  return evidence;
}
function validComputer(raw: unknown): AutomationComputer | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const v = raw as Record<string, unknown>;
  const id = text(v.id, 120);
  const name = text(v.name, 160);
  if (!id || !name) return undefined;
  const computer: AutomationComputer = {
    id,
    name,
    kind: v.kind === 'worker' ? 'worker' : 'local',
    online: v.online === true,
    stale: v.stale === true,
    collectorAvailable: v.collectorAvailable !== false,
    taskCount: finite(v.taskCount) ?? 0,
    candidateCount: finite(v.candidateCount) ?? 0,
  };
  for (const key of ['lastSeen', 'lastCollectedAt', 'lastErrorAt', 'version'] as const) {
    const value = key === 'version' ? text(v.version, 40) : finite(v[key]);
    if (value !== undefined) (computer as unknown as Record<string, unknown>)[key] = value;
  }
  for (const key of ['lastError', 'note'] as const) {
    const value = text(v[key], 500);
    if (value) computer[key] = value;
  }
  return computer;
}
function validHistory(raw: unknown): AutomationHistoryEvent | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const v = raw as Record<string, unknown>;
  const id = text(v.id, 160);
  const computerId = text(v.computerId, 120);
  const at = finite(v.at);
  const kind = String(v.kind ?? '');
  const allowed = new Set([
    'task-discovered', 'task-removed', 'last-run', 'result-changed', 'status-changed', 'enabled', 'disabled',
    'computer-offline', 'computer-reconnected', 'collection-failed', 'collection-recovered',
    'business-verified', 'business-failed', 'business-expired', 'business-unverified',
  ]);
  if (!id || !computerId || at === undefined || !allowed.has(kind)) return undefined;
  const event: AutomationHistoryEvent = {
    id,
    computerId,
    at,
    kind: kind as AutomationHistoryEvent['kind'],
    message: text(v.message, 1_000) ?? kind,
  };
  const taskId = text(v.taskId, 200);
  if (taskId) event.taskId = taskId;
  if (v.data && typeof v.data === 'object' && !Array.isArray(v.data)) event.data = v.data as Record<string, unknown>;
  return event;
}

export class AutomationStore {
  private computers = new Map<string, AutomationComputer>();
  private tasks = new Map<string, AutomationTask>();
  private history: AutomationHistoryEvent[] = [];
  private overrides = new Map<string, 'visible' | 'hidden'>();
  private criteria = new Map<string, AutomationCriterion[]>();
  private evidence = new Map<string, AutomationTaskEvidence>();
  private refreshState: AutomationRefreshStatus = { running: false };
  private updatedAt: number | undefined;
  private seq = 0;
  private readonly now: () => number;
  private readonly maxHistory: number;
  private readonly maxPerTask: number;

  constructor(private readonly file: string | null, opts: AutomationStoreOptions = {}) {
    this.now = opts.now ?? Date.now;
    this.maxHistory = Math.max(1, opts.maxHistory ?? MAX_AUTOMATION_HISTORY);
    this.maxPerTask = Math.max(1, opts.maxPerTask ?? MAX_AUTOMATION_HISTORY_PER_TASK);
    this.load();
  }

  get updatedAtValue(): number | undefined { return this.updatedAt; }
  refreshStatus(): AutomationRefreshStatus { return { ...this.refreshState }; }

  setRefreshStatus(status: AutomationRefreshStatus): void {
    this.refreshState = { ...status };
    this.persist(false);
  }

  listComputers(): AutomationComputer[] {
    return [...this.computers.values()].map((c) => structuredClone(c)).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }
  getComputer(id: string): AutomationComputer | undefined {
    const c = this.computers.get(id);
    return c ? structuredClone(c) : undefined;
  }
  setComputer(computer: AutomationComputer): void {
    this.computers.set(computer.id, structuredClone(computer));
    this.touch();
  }
  hasComputer(id: string): boolean { return this.computers.has(id); }

  allTasks(): AutomationTask[] {
    return [...this.tasks.values()].map((t) => structuredClone(t));
  }
  tasksFor(computerId: string): AutomationTask[] {
    return [...this.tasks.values()].filter((t) => t.computerId === computerId).map((t) => structuredClone(t));
  }
  getTask(id: string): AutomationTask | undefined {
    const task = this.tasks.get(id);
    return task ? structuredClone(task) : undefined;
  }
  replaceTasksFor(computerId: string, tasks: readonly AutomationTask[]): void {
    for (const [id, task] of this.tasks) if (task.computerId === computerId) this.tasks.delete(id);
    for (const task of tasks) this.tasks.set(task.id, structuredClone(task));
    this.touch();
  }
  removeTasksFor(computerId: string): void {
    for (const [id, task] of this.tasks) if (task.computerId === computerId) this.tasks.delete(id);
    this.touch();
  }

  getOverride(id: string): 'visible' | 'hidden' | undefined { return this.overrides.get(id); }
  setOverride(id: string, decision: 'visible' | 'hidden' | 'auto'): void {
    if (decision === 'auto') this.overrides.delete(id);
    else this.overrides.set(id, decision);
    this.touch();
    this.persist(true);
  }
  overridesSnapshot(): Record<string, 'visible' | 'hidden'> {
    return Object.fromEntries([...this.overrides.entries()]);
  }

  criteriaFor(taskId: string): AutomationCriterion[] {
    return (this.criteria.get(taskId) ?? []).map((criterion) => structuredClone(criterion));
  }
  allCriteria(): AutomationCriterion[] {
    return [...this.criteria.values()].flat().map((criterion) => structuredClone(criterion));
  }
  setCriteria(taskId: string, list: readonly AutomationCriterion[]): void {
    if (!list.length) this.criteria.delete(taskId);
    else this.criteria.set(taskId, list.slice(0, MAX_CRITERIA_PER_TASK).map((criterion) => structuredClone(criterion)));
    this.touch();
    this.persist(true);
  }
  addCriterion(criterion: AutomationCriterion): boolean {
    const list = this.criteria.get(criterion.taskId) ?? [];
    if (list.length >= MAX_CRITERIA_PER_TASK) return false;
    list.push(structuredClone(criterion));
    this.criteria.set(criterion.taskId, list);
    this.touch();
    this.persist(true);
    return true;
  }
  updateCriterion(taskId: string, criterion: AutomationCriterion): boolean {
    const list = this.criteria.get(taskId) ?? [];
    const index = list.findIndex((item) => item.id === criterion.id);
    if (index < 0) return false;
    list[index] = structuredClone(criterion);
    this.criteria.set(taskId, list);
    this.touch();
    this.persist(true);
    return true;
  }
  removeCriterion(taskId: string, criterionId: string): boolean {
    const list = this.criteria.get(taskId) ?? [];
    const next = list.filter((item) => item.id !== criterionId);
    if (next.length === list.length) return false;
    if (next.length) this.criteria.set(taskId, next);
    else this.criteria.delete(taskId);
    this.touch();
    this.persist(true);
    return true;
  }
  criteriaCount(taskId: string): number { return (this.criteria.get(taskId) ?? []).length; }

  evidenceFor(taskId: string): AutomationTaskEvidence | undefined {
    const evidence = this.evidence.get(taskId);
    return evidence ? structuredClone(evidence) : undefined;
  }
  allEvidence(): AutomationTaskEvidence[] {
    return [...this.evidence.values()].map((evidence) => structuredClone(evidence));
  }
  setEvidence(evidence: AutomationTaskEvidence): void {
    this.evidence.set(evidence.taskId, structuredClone(evidence));
    this.touch();
    this.persist(true);
  }
  removeEvidence(taskId: string): void {
    if (!this.evidence.delete(taskId)) return;
    this.touch();
    this.persist(true);
  }
  removeTaskConfig(taskId: string): void {
    let changed = false;
    if (this.criteria.delete(taskId)) changed = true;
    if (this.evidence.delete(taskId)) changed = true;
    if (this.overrides.delete(taskId)) changed = true;
    if (changed) {
      this.touch();
      this.persist(true);
    }
  }

  historyFor(taskId: string): AutomationHistoryEvent[] {
    return this.history.filter((event) => event.taskId === taskId).map((event) => ({ ...event })).sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
  }
  allHistory(): AutomationHistoryEvent[] { return this.history.map((event) => ({ ...event })); }
  addHistory(events: readonly Omit<AutomationHistoryEvent, 'id'>[]): void {
    let changed = false;
    for (const input of events) {
      const at = Number.isFinite(input.at) ? Math.trunc(input.at) : this.now();
      this.seq += 1;
      const event: AutomationHistoryEvent = {
        ...input,
        id: `${at.toString(36)}-${this.seq.toString(36)}`,
        at,
      };
      this.history.push(event);
      changed = true;
    }
    if (!changed) return;
    this.pruneHistory();
    this.touch();
    this.persist(true);
  }
  private pruneHistory(): void {
    if (this.history.length > this.maxHistory) this.history = this.history.slice(this.history.length - this.maxHistory);
    // Limita por tarefa mantendo o corte global: percorre do mais novo para o mais antigo.
    const perTask = new Map<string, number>();
    const keptReversed: AutomationHistoryEvent[] = [];
    for (let i = this.history.length - 1; i >= 0; i -= 1) {
      const event = this.history[i];
      const key = event.taskId ?? `computer:${event.computerId}`;
      const count = perTask.get(key) ?? 0;
      if (count >= this.maxPerTask) continue;
      perTask.set(key, count + 1);
      keptReversed.push(event);
    }
    this.history = keptReversed.reverse();
  }

  private touch(): void { this.updatedAt = this.now(); }

  persist(sync = true): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const payload = {
        version: AUTOMATIONS_FILE_VERSION,
        updatedAt: this.updatedAt,
        refresh: this.refreshState,
        computers: [...this.computers.values()],
        tasks: [...this.tasks.values()].sort((a, b) => a.computerId.localeCompare(b.computerId) || a.taskName.localeCompare(b.taskName)),
        history: this.history,
        overrides: Object.fromEntries(this.overrides.entries()),
        criteria: Object.fromEntries(this.criteria.entries()),
        evidence: Object.fromEntries([...this.evidence.values()].map((evidence) => [evidence.taskId, evidence])),
      };
      const temp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(temp, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
      renameSync(temp, this.file);
    } catch {
      /* falha de disco não derruba o servidor: o último estado em memória continua disponível */
    }
    if (!sync) return;
  }

  private load(): void {
    if (!this.file) return;
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8')) as StoredFile;
      if (!raw || typeof raw !== 'object') return;
      if (raw.updatedAt !== undefined) {
        const t = finite(raw.updatedAt);
        if (t !== undefined) this.updatedAt = t;
      }
      if (raw.refresh && typeof raw.refresh === 'object') {
        const r = raw.refresh as unknown as Record<string, unknown>;
        this.refreshState = {
          running: false,
          ...(r.mode === 'full' || r.mode === 'status' ? { mode: r.mode } : {}),
          ...(finite(r.startedAt) !== undefined ? { startedAt: finite(r.startedAt) } : {}),
          ...(finite(r.finishedAt) !== undefined ? { finishedAt: finite(r.finishedAt) } : {}),
          ...(finite(r.lastFullAt) !== undefined ? { lastFullAt: finite(r.lastFullAt) } : {}),
          ...(finite(r.lastStatusAt) !== undefined ? { lastStatusAt: finite(r.lastStatusAt) } : {}),
          ...(text(r.lastError, 500) ? { lastError: text(r.lastError, 500) } : {}),
        };
      }
      if (Array.isArray(raw.computers)) {
        for (const item of raw.computers) {
          const computer = validComputer(item);
          if (computer) this.computers.set(computer.id, computer);
        }
      }
      if (Array.isArray(raw.tasks)) {
        for (const item of raw.tasks) {
          const task = validTask(item);
          if (task) this.tasks.set(task.id, task);
        }
      }
      if (Array.isArray(raw.history)) {
        this.history = raw.history.flatMap((item) => {
          const event = validHistory(item);
          return event ? [event] : [];
        }).sort((a, b) => a.at - b.at);
        this.pruneHistory();
      }
      if (raw.overrides && typeof raw.overrides === 'object' && !Array.isArray(raw.overrides)) {
        for (const [id, value] of Object.entries(raw.overrides as Record<string, unknown>)) {
          if (value === 'visible' || value === 'hidden') this.overrides.set(id.slice(0, 200), value);
        }
      }
      if (raw.criteria && typeof raw.criteria === 'object' && !Array.isArray(raw.criteria)) {
        for (const [taskId, value] of Object.entries(raw.criteria as Record<string, unknown>)) {
          if (!Array.isArray(value)) continue;
          const list = value.slice(0, MAX_CRITERIA_PER_TASK).flatMap((item) => {
            const criterion = validCriterion(item);
            return criterion && criterion.taskId === taskId.slice(0, 200) ? [criterion] : [];
          });
          if (list.length) this.criteria.set(taskId.slice(0, 200), list);
        }
      }
      if (raw.evidence && typeof raw.evidence === 'object' && !Array.isArray(raw.evidence)) {
        for (const [taskId, value] of Object.entries(raw.evidence as Record<string, unknown>)) {
          const evidence = validTaskEvidence(value);
          if (evidence && evidence.taskId === taskId.slice(0, 200)) this.evidence.set(evidence.taskId, evidence);
        }
      }
    } catch {
      /* arquivo ausente ou corrompido: começa vazio, sem inventar tarefas */
    }
  }
}
