// Orquestra a coleta de automações: Notebook + Workers, com cache persistente, histórico
// somente de mudanças observadas, controle de concorrência e preservação do último inventário válido.
import { randomUUID } from 'node:crypto';
import type {
  AutomationCollectorPayload,
  AutomationComputer,
  AutomationHistoryEvent,
  AutomationSnapshot,
  AutomationTask,
} from '../../shared/automations';
import {
  automationFailedTasks,
  businessHistoryKind,
  computeAutomationSummary,
  deriveAutomationAttention,
  evaluateBusinessEvidence,
  isTaskVisible,
  normalizeAutomationPayload,
} from '../../shared/automations';
import type {
  AutomationBusinessStatus,
  AutomationCriterion,
  AutomationEvidenceCheck,
  AutomationEvidenceReason,
  AutomationEvidenceStat,
  AutomationTaskEvidence,
} from '../../shared/business-evidence';
import { tr } from '../../shared/i18n';
import { expandDatedEvidencePath } from '../../shared/date-evidence';
import { FX_WORKER_AUTOMATIONS_MIN_VERSION, FX_WORKER_EVIDENCE_MIN_VERSION } from '../../shared/fx-worker';
import type { WorkerManager } from '../workers/manager';
import { AutomationStore, MAX_CRITERIA_PER_TASK } from './store';
import { authorizedEvidenceRoots, resolveAuthorizedEvidencePath, statLocalEvidence as defaultStatLocalEvidence } from './evidence';

export interface AutomationManagerOptions {
  audit?: AuditSink;
  file: string | null;
  workers?: WorkerManager;
  collectLocal?: (opts: { statusOnly: boolean }) => Promise<AutomationCollectorPayload>;
  now?: () => number;
  localComputerId?: string;
  localComputerName?: string;
  fullIntervalMs?: number;
  statusIntervalMs?: number;
  staleAfterMs?: number;
  workerTimeoutMs?: number;
  localTimeoutMs?: number;
  minWorkerVersion?: string;
  minWorkerEvidenceVersion?: string;
  knownRoots?: string[];
  extraEvidenceRoots?: string[];
  statLocalEvidence?: (requests: readonly { criterionId: string; path: string; root?: string }[]) => Promise<AutomationEvidenceStat[]>;
  maxHistory?: number;
  maxHistoryPerTask?: number;
  initialDelayMs?: number;
}

export interface AutomationCriterionInput {
  label?: unknown;
  path?: unknown;
  minSizeBytes?: unknown;
  maxAgeMinutes?: unknown;
  enabled?: unknown;
}

export type AutomationCriteriaResult =
  | { ok: true; criterion: AutomationCriterion }
  | { ok: false; error: string };

export interface AutomationTaskDetail {
  task: AutomationTask;
  computer?: AutomationComputer;
  history: AutomationHistoryEvent[];
  criteria: AutomationCriterion[];
  evidence?: AutomationTaskEvidence;
  allowedRoots: string[];
}

interface EvidenceRequest { criterionId: string; path: string; root?: string }
interface EvidenceWorkerTask { taskName: string; taskPath: string; criteria: Array<{ criterionId: string; path: string }> }

export const AUTOMATION_FULL_INTERVAL_MS = 5 * 60_000;
export const AUTOMATION_STATUS_INTERVAL_MS = 60_000;
export const AUTOMATION_STALE_MS = 15 * 60_000;
export const AUTOMATION_WORKER_TIMEOUT_MS = 20_000;
export const AUTOMATION_LOCAL_TIMEOUT_MS = 25_000;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    timer.unref?.();
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

function versionAtLeast(version: string | undefined, min: string): boolean {
  if (!version) return false;
  const a = version.split(/[.-]/).map((part) => Number.parseInt(part, 10));
  const b = min.split(/[.-]/).map((part) => Number.parseInt(part, 10));
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = Number.isFinite(a[i]) ? a[i] : 0;
    const y = Number.isFinite(b[i]) ? b[i] : 0;
    if (x > y) return true;
    if (x < y) return false;
  }
  return true;
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message.replace(/\s+/g, ' ').trim().slice(0, 300);
  return String(error ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) || tr('erro desconhecido');
}

function validCollectedAt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback;
}

const EVIDENCE_REASON_SET = new Set<AutomationEvidenceReason>([
  'ok', 'missing', 'not-file', 'too-small', 'too-large', 'too-old', 'access-denied', 'path-not-authorized',
  'error', 'no-criteria', 'not-checked',
  'job-invalid-json', 'job-invalid-schema', 'job-timestamp-invalid', 'job-timestamp-future',
  'job-dry-run', 'job-failed', 'job-postponed', 'job-blocked', 'job-validation-unavailable',
]);

function isRawInventoryTask(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const task = value as Record<string, unknown>;
  return typeof task.taskName === 'string' && task.taskName.trim().length > 0 && typeof task.taskPath === 'string';
}

export class AutomationManager {
  private readonly audit?: AuditSink;
  private addHistory(events: readonly Omit<AutomationHistoryEvent, 'id'>[]): void {
    this.store.addHistory(events);
    for (const event of events) {
      // Uma execução observada não comprova o resultado de negócio. O histórico
      // de automações já conserva last-run, sem inflar a auditoria de resultados.
      const kind = event.kind === 'business-verified' ? 'reported'
        : event.kind === 'business-failed' || event.kind === 'collection-failed' ? 'failed' : undefined;
      if (kind) this.audit?.({ area: 'automation', kind, reference: event.taskId || event.computerId,
        project: event.taskId ? this.store.getTask(event.taskId)?.taskPath : undefined,
        actor: event.computerId, summary: kind === 'reported' ? event.message : undefined,
        ...(kind === 'reported' && typeof event.data?.evidencePath === 'string' ? { evidence: event.data.evidencePath } : {}),
        reason: kind === 'failed' ? String(event.data?.reason || event.kind) : undefined });
    }
  }
  private readonly store: AutomationStore;
  private readonly workers?: WorkerManager;
  private readonly collectLocal: (opts: { statusOnly: boolean }) => Promise<AutomationCollectorPayload>;
  private readonly now: () => number;
  private readonly localId: string;
  private readonly localName: string;
  private readonly fullIntervalMs: number;
  private readonly statusIntervalMs: number;
  private readonly staleAfterMs: number;
  private readonly workerTimeoutMs: number;
  private readonly localTimeoutMs: number;
  private readonly minWorkerVersion: string;
  private readonly minWorkerEvidenceVersion: string;
  private readonly knownRoots: string[];
  private readonly evidenceRoots: string[];
  private readonly statLocalEvidence: (requests: readonly { criterionId: string; path: string; root?: string }[]) => Promise<AutomationEvidenceStat[]>;
  private readonly initialDelayMs: number;
  private inFlight?: Promise<void>;
  private inFlightMode?: 'full' | 'status';
  private fullTimer?: ReturnType<typeof setInterval>;
  private statusTimer?: ReturnType<typeof setInterval>;
  private initialTimer?: ReturnType<typeof setTimeout>;
  private lastViewedAt = 0;
  private stopped = false;

  constructor(opts: AutomationManagerOptions) {
    this.audit = opts.audit;
    this.store = new AutomationStore(opts.file, {
      now: opts.now,
      maxHistory: opts.maxHistory,
      maxPerTask: opts.maxHistoryPerTask,
    });
    this.workers = opts.workers;
    this.collectLocal = opts.collectLocal ?? (async () => ({ ok: false, error: tr('Coletor de automações não configurado.') }));
    this.now = opts.now ?? Date.now;
    this.localId = opts.localComputerId ?? 'local';
    this.localName = opts.localComputerName ?? 'NOTEBOOK';
    this.fullIntervalMs = Math.max(5_000, opts.fullIntervalMs ?? AUTOMATION_FULL_INTERVAL_MS);
    this.statusIntervalMs = Math.max(1_000, opts.statusIntervalMs ?? AUTOMATION_STATUS_INTERVAL_MS);
    this.staleAfterMs = Math.max(1_000, opts.staleAfterMs ?? AUTOMATION_STALE_MS);
    this.workerTimeoutMs = Math.max(1_000, opts.workerTimeoutMs ?? AUTOMATION_WORKER_TIMEOUT_MS);
    this.localTimeoutMs = Math.max(50, opts.localTimeoutMs ?? AUTOMATION_LOCAL_TIMEOUT_MS);
    this.minWorkerVersion = opts.minWorkerVersion ?? FX_WORKER_AUTOMATIONS_MIN_VERSION;
    this.minWorkerEvidenceVersion = opts.minWorkerEvidenceVersion ?? FX_WORKER_EVIDENCE_MIN_VERSION;
    this.knownRoots = opts.knownRoots ?? (process.env.FX_AUTOMATION_DIRS ?? '').split(/[;\r\n]+/).map((s) => s.trim()).filter(Boolean);
    this.evidenceRoots = opts.extraEvidenceRoots ?? (process.env.FX_EVIDENCE_ROOTS ?? '').split(/[;\r\n]+/).map((s) => s.trim()).filter(Boolean);
    this.statLocalEvidence = opts.statLocalEvidence ?? defaultStatLocalEvidence;
    this.initialDelayMs = Math.max(0, opts.initialDelayMs ?? 1_000);
  }

  start(): void {
    if (this.fullTimer || this.stopped) return;
    this.initialTimer = setTimeout(() => { void this.refresh('full').catch(() => undefined); }, this.initialDelayMs);
    this.initialTimer.unref?.();
    this.fullTimer = setInterval(() => { void this.refresh('full').catch(() => undefined); }, this.fullIntervalMs);
    this.fullTimer.unref?.();
    this.statusTimer = setInterval(() => {
      // Atualização de estados mais curta só quando alguém está com a tela de Automações aberta.
      if (this.now() - this.lastViewedAt <= Math.max(this.statusIntervalMs * 2, 90_000)) {
        void this.refresh('status').catch(() => undefined);
      }
    }, this.statusIntervalMs);
    this.statusTimer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.initialTimer) clearTimeout(this.initialTimer);
    if (this.fullTimer) clearInterval(this.fullTimer);
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.initialTimer = undefined;
    this.fullTimer = undefined;
    this.statusTimer = undefined;
  }

  /** Marca que a tela de Automações consultou o painel: habilita a atualização de estados mais frequente. */
  touchViewer(): void { this.lastViewedAt = this.now(); }

  refresh(mode: 'full' | 'status' = 'full'): Promise<void> {
    if (this.inFlight) {
      if (this.inFlightMode === 'full' || mode === 'status') return this.inFlight;
      const waitThenFull = this.inFlight.then(() => this.refresh('full'));
      return waitThenFull;
    }
    const run = this.doRefresh(mode).finally(() => {
      if (this.inFlight === run) {
        this.inFlight = undefined;
        this.inFlightMode = undefined;
      }
    });
    this.inFlight = run;
    this.inFlightMode = mode;
    return run;
  }

  private async doRefresh(mode: 'full' | 'status'): Promise<void> {
    const startedAt = this.now();
    const previousRefresh = this.store.refreshStatus();
    this.store.setRefreshStatus({ ...previousRefresh, running: true, mode, startedAt });
    const failures: string[] = [];
    const statusOnly = mode === 'status';

    const jobs: Promise<void>[] = [];
    jobs.push(this.refreshLocal(statusOnly, failures));

    const workers = this.workers?.list() ?? [];
    const seenWorkerIds = new Set<string>();
    for (const worker of workers) {
      seenWorkerIds.add(worker.id);
      jobs.push(this.refreshWorker(worker, statusOnly, failures));
    }
    // Workers que já tinham inventário e sumiram da lista (ex.: revogados) continuam preservados como offline.
    if (this.workers) {
      for (const computer of this.store.listComputers()) {
        if (computer.kind === 'worker' && !seenWorkerIds.has(computer.id)) {
          jobs.push(Promise.resolve(this.markWorkerMissing(computer)));
        }
      }
    }
    await Promise.allSettled(jobs);
    // Evidências de negócio: verificação local/Wokers depois do inventário; sem IA e sem executar tarefas.
    try {
      const evidenceTaskIds = this.store.allTasks().filter((task) => this.store.criteriaCount(task.id) > 0).map((task) => task.id);
      if (evidenceTaskIds.length) await this.verifyTasksEvidence(evidenceTaskIds, this.now());
    } catch { /* falha de evidência nunca derruba a coleta de inventário */ }

    const finishedAt = this.now();
    const next = this.store.refreshStatus();
    this.store.setRefreshStatus({
      ...next,
      running: false,
      mode,
      startedAt,
      finishedAt,
      ...(mode === 'full' ? { lastFullAt: finishedAt } : { lastStatusAt: finishedAt }),
      ...(failures.length ? { lastError: failures[0] } : { lastError: undefined }),
    });
  }

  private async refreshLocal(statusOnly: boolean, failures: string[]): Promise<void> {
    const now = this.now();
    const previous = this.store.getComputer(this.localId);
    try {
      const payload = await withTimeout(
        this.collectLocal({ statusOnly }),
        this.localTimeoutMs,
        tr('Tempo esgotado ao consultar o Agendador de Tarefas.'),
      );
      if (!payload || payload.ok === false) {
        const error = payload?.error ? String(payload.error).slice(0, 300) : tr('Falha ao consultar o Agendador de Tarefas.');
        failures.push(error);
        this.recordCollectionFailure({ id: this.localId, name: this.localName, kind: 'local', version: undefined, lastSeen: now }, error, previous, now);
        return;
      }
      const collectedAt = validCollectedAt(payload.collectedAt, now);
      this.applyCollection({
        id: this.localId,
        name: this.localName,
        kind: 'local',
        version: undefined,
        lastSeen: now,
        collectorAvailable: true,
        payload,
        collectedAt,
        previous,
        at: now,
        statusOnly,
      });
    } catch (error) {
      const message = errorText(error);
      failures.push(message);
      this.recordCollectionFailure({ id: this.localId, name: this.localName, kind: 'local', version: undefined, lastSeen: now }, message, previous, now);
    }
  }

  private async refreshWorker(worker: { id: string; name: string; version: string; status: string; lastSeen: number }, statusOnly: boolean, failures: string[]): Promise<void> {
    const now = this.now();
    const previous = this.store.getComputer(worker.id);
    const online = worker.status === 'online';
    if (!online) {
      this.markWorkerOffline(worker, previous, now);
      return;
    }
    if (!versionAtLeast(worker.version, this.minWorkerVersion)) {
      this.markWorkerUnsupported(worker, previous, now);
      return;
    }
    try {
      const result = await this.workers!.enqueue(
        worker.id,
        'automation-list',
        statusOnly ? { mode: 'status' } : {},
        this.workerTimeoutMs,
      );
      if (result.ok === false) {
        if (result.busy === true) {
          this.markWorkerBusy(worker, previous, now);
          return;
        }
        const error = typeof result.error === 'string' && result.error.trim() ? result.error.trim().slice(0, 300) : tr('O Worker não respondeu a tempo.');
        failures.push(`${worker.name}: ${error}`);
        this.recordCollectionFailure(worker, error, previous, now);
        return;
      }
      const payload = result as unknown as AutomationCollectorPayload;
      if (payload.ok === false) {
        const error = payload.error ? String(payload.error).slice(0, 300) : tr('Falha ao coletar automações no Worker.');
        failures.push(`${worker.name}: ${error}`);
        this.recordCollectionFailure(worker, error, previous, now);
        return;
      }
      const collectedAt = validCollectedAt(payload.collectedAt, now);
      this.applyCollection({
        id: worker.id,
        name: worker.name,
        kind: 'worker',
        version: worker.version,
        lastSeen: worker.lastSeen,
        collectorAvailable: true,
        payload,
        collectedAt,
        previous,
        at: now,
        statusOnly,
      });
    } catch (error) {
      const message = errorText(error);
      failures.push(`${worker.name}: ${message}`);
      this.recordCollectionFailure(worker, message, previous, now);
    }
  }

  private mergeStatusTask(old: AutomationTask, update: AutomationTask, input: { computerName: string; collectedAt: number }): AutomationTask {
    const merged: AutomationTask = {
      ...old,
      computerName: input.computerName,
      enabled: update.enabled,
      state: update.state,
      collectedAt: input.collectedAt,
      online: true,
      stale: false,
      technicalStatus: update.technicalStatus,
      businessStatus: old.businessStatus,
      relevance: old.relevance,
      classification: old.classification,
    };
    if (update.lastRunAt !== undefined) merged.lastRunAt = update.lastRunAt; else delete merged.lastRunAt;
    if (update.nextRunAt !== undefined) merged.nextRunAt = update.nextRunAt; else delete merged.nextRunAt;
    if (update.lastResultCode !== undefined) merged.lastResultCode = update.lastResultCode; else delete merged.lastResultCode;
    if (update.missedRuns !== undefined) merged.missedRuns = update.missedRuns; else delete merged.missedRuns;
    if (update.resultCodeName) merged.resultCodeName = update.resultCodeName; else delete merged.resultCodeName;
    return merged;
  }

  private applyCollection(input: {
    id: string;
    name: string;
    kind: 'local' | 'worker';
    version?: string;
    lastSeen?: number;
    collectorAvailable: boolean;
    payload: AutomationCollectorPayload;
    collectedAt: number;
    previous?: AutomationComputer;
    at: number;
    statusOnly?: boolean;
  }): void {
    const { id, name, kind, previous, at } = input;
    const failed = automationFailedTasks(input.payload);
    const declaredFailed = typeof input.payload.failedCount === 'number' && Number.isFinite(input.payload.failedCount)
      ? Math.max(0, Math.trunc(input.payload.failedCount)) : 0;
    const rawFailedCount = Array.isArray(input.payload.failedTasks) ? input.payload.failedTasks.length : 0;
    const failedFieldsValid = (input.payload.failedTasks === undefined || Array.isArray(input.payload.failedTasks))
      && (input.payload.failedCount === undefined || (typeof input.payload.failedCount === 'number' && Number.isInteger(input.payload.failedCount) && input.payload.failedCount >= 0));
    const failedCount = failedFieldsValid ? Math.max(failed.length, declaredFailed, rawFailedCount) : Math.max(1, failed.length, declaredFailed, rawFailedCount);
    const truncated = input.payload.truncated === true;
    const accessDenied = input.payload.accessDenied === true;
    const payloadStatusOnly = input.payload.mode === 'status';
    const statusOnly = input.statusOnly === true || payloadStatusOnly;
    const modeFull = input.payload.mode === 'full';
    const completeFlag = input.payload.complete === true;
    const validTasks = Array.isArray(input.payload.tasks) && input.payload.tasks.every(isRawInventoryTask);
    // Somente uma coleta explicitamente completa, sem truncamento, falhas, acesso negado ou lista inválida confirma remoção.
    const reliableFull = input.statusOnly !== true
      && modeFull
      && completeFlag
      && validTasks
      && !truncated
      && !accessDenied
      && failedFieldsValid
      && failedCount === 0;
    const incoming = validTasks ? normalizeAutomationPayload(input.payload, {
      computerId: id,
      computerName: name,
      collectedAt: input.collectedAt,
      online: true,
      stale: false,
      knownRoots: this.knownRoots,
    }) : [];
    const knownAll = this.store.tasksFor(id);
    const knownById = new Map(knownAll.map((task) => [task.id, task]));
    const hadBaseline = !!previous && previous.lastCollectedAt !== undefined;
    const nextById = new Map<string, AutomationTask>();
    const incomingIds = new Set(incoming.map((task) => task.id));

    for (const task of incoming) {
      const old = knownById.get(task.id);
      if (statusOnly) {
        // Atualização de estado não cria tarefa nova nem apaga campos estáticos do inventário completo.
        if (!old) continue;
        nextById.set(task.id, this.mergeStatusTask(old, task, { computerName: name, collectedAt: input.collectedAt }));
      } else {
        nextById.set(task.id, { ...task, stale: false, classification: old?.classification ?? task.classification });
      }
    }

    const removed: AutomationTask[] = [];
    for (const old of knownAll) {
      if (incomingIds.has(old.id) || nextById.has(old.id)) continue;
      if (!statusOnly && reliableFull) {
        removed.push(old);
        continue;
      }
      // Falha parcial, consulta de estado, truncamento ou resposta incompleta: preserva o último
      // dado válido e marca a tarefa como desatualizada. Nunca registra remoção nesses casos.
      nextById.set(old.id, { ...old, computerName: name, online: true, stale: true });
    }

    const tasks = [...nextById.values()].sort((a, b) => a.taskName.localeCompare(b.taskName) || a.taskPath.localeCompare(b.taskPath));
    const partialError = truncated
      ? tr('Coleta truncada: o limite de tarefas foi atingido; as tarefas ausentes foram preservadas e marcadas como desatualizadas.')
      : failedCount > 0
        ? tr('Falha parcial na coleta: {0} tarefa(s) não pôde(ram) ser lida(s); os dados anteriores foram preservados.', [failedCount])
        : accessDenied
          ? tr('Acesso negado ao Agendador de Tarefas em parte da coleta; os dados anteriores foram preservados.')
          : !statusOnly && input.payload.mode !== undefined && !modeFull
            ? tr('Resposta inconsistente: a coleta não confirmou o modo de inventário completo; nenhuma tarefa foi removida.')
            : !statusOnly && input.payload.complete === false
              ? tr('Coleta incompleta: o inventário retornado não confirmou a listagem completa; nenhuma tarefa foi removida.')
              : !statusOnly && !validTasks
                ? tr('Resposta inconsistente: a lista de tarefas retornada não é válida; nenhuma tarefa foi removida.')
                : undefined;

    const history: Omit<AutomationHistoryEvent, 'id'>[] = [];
    if (previous && !previous.online) {
      history.push({
        computerId: id,
        at,
        kind: 'computer-reconnected',
        message: tr('{0} voltou a responder à coleta de automações.', [name]),
      });
    }
    if (partialError) {
      if (previous?.lastError !== partialError) {
        history.push({
          computerId: id,
          at,
          kind: 'collection-failed',
          message: tr('Falha na coleta de automações de {0}: {1}', [name, partialError]),
          data: { error: partialError, failedCount },
        });
      }
    } else if (previous?.lastError) {
      history.push({
        computerId: id,
        at,
        kind: 'collection-recovered',
        message: tr('A coleta de automações de {0} voltou a funcionar.', [name]),
      });
    }
    if (hadBaseline) history.push(...this.diffTasks(knownAll, tasks, id, at, removed, reliableFull));

    const candidateCount = tasks.filter((task) => task.relevance === 'candidate').length;
    const computer: AutomationComputer = {
      id,
      name,
      kind,
      online: true,
      stale: false,
      lastSeen: input.lastSeen,
      lastCollectedAt: input.collectedAt,
      collectorAvailable: input.collectorAvailable,
      ...(input.version ? { version: input.version } : {}),
      ...(partialError ? { lastError: partialError, lastErrorAt: at, note: tr('Algumas tarefas podem estar desatualizadas; o último inventário válido foi preservado.') } : {}),
      taskCount: tasks.length,
      candidateCount,
    };
    this.store.replaceTasksFor(id, tasks);
    this.store.setComputer(computer);
    for (const old of removed) this.store.removeTaskConfig(old.id);
    if (history.length) this.addHistory(history);
    else this.store.persist(true);
  }

  private diffTasks(previous: AutomationTask[], next: AutomationTask[], computerId: string, at: number, removed: AutomationTask[] = [], reliableFull = false): Omit<AutomationHistoryEvent, 'id'>[] {
    const events: Omit<AutomationHistoryEvent, 'id'>[] = [];
    const oldById = new Map(previous.map((task) => [task.id, task]));
    for (const task of next) {
      const old = oldById.get(task.id);
      if (!old) {
        events.push({
          computerId,
          taskId: task.id,
          at,
          kind: 'task-discovered',
          message: tr('Nova automação observada: {0}.', [task.taskName]),
        });
        continue;
      }
      const runChanged = old.lastRunAt !== task.lastRunAt;
      const resultChanged = old.lastResultCode !== task.lastResultCode;
      const enabledChanged = old.enabled !== task.enabled;
      if (runChanged) {
        events.push({
          computerId,
          taskId: task.id,
          at,
          kind: 'last-run',
          message: tr('Nova execução observada em {0}.', [task.taskName]),
          data: { previous: old.lastRunAt ?? null, next: task.lastRunAt ?? null, resultCode: task.lastResultCode ?? null },
        });
      }
      if (resultChanged) {
        events.push({
          computerId,
          taskId: task.id,
          at,
          kind: 'result-changed',
          message: tr('O resultado de {0} mudou.', [task.taskName]),
          data: { previous: old.lastResultCode ?? null, next: task.lastResultCode ?? null },
        });
      }
      if (enabledChanged) {
        events.push({
          computerId,
          taskId: task.id,
          at,
          kind: task.enabled ? 'enabled' : 'disabled',
          message: task.enabled ? tr('Automação habilitada: {0}.', [task.taskName]) : tr('Automação desabilitada: {0}.', [task.taskName]),
        });
      }
      if (!runChanged && !resultChanged && !enabledChanged && !task.stale && old.technicalStatus !== task.technicalStatus) {
        events.push({
          computerId,
          taskId: task.id,
          at,
          kind: 'status-changed',
          message: tr('O estado técnico de {0} mudou.', [task.taskName]),
          data: { previous: old.technicalStatus, next: task.technicalStatus },
        });
      }
    }
    if (reliableFull) {
      for (const old of removed) {
        events.push({
          computerId,
          taskId: old.id,
          at,
          kind: 'task-removed',
          message: tr('Automação removida do Agendador: {0}.', [old.taskName]),
          data: { taskName: old.taskName, taskPath: old.taskPath },
        });
      }
    }
    return events;
  }

  private upsertComputer(base: { id: string; name: string; kind?: 'local' | 'worker'; version?: string; lastSeen?: number }, patch: Partial<AutomationComputer>, previous: AutomationComputer | undefined): AutomationComputer {
    const computer: AutomationComputer = {
      id: base.id,
      name: base.name,
      kind: base.kind ?? previous?.kind ?? 'worker',
      online: patch.online ?? previous?.online ?? false,
      stale: patch.stale ?? previous?.stale ?? true,
      collectorAvailable: patch.collectorAvailable ?? previous?.collectorAvailable ?? false,
      taskCount: previous?.taskCount ?? 0,
      candidateCount: previous?.candidateCount ?? 0,
      ...(previous?.lastCollectedAt !== undefined ? { lastCollectedAt: previous.lastCollectedAt } : {}),
      ...(previous?.lastError ? { lastError: previous.lastError } : {}),
      ...(previous?.lastErrorAt !== undefined ? { lastErrorAt: previous.lastErrorAt } : {}),
      ...(previous?.note ? { note: previous.note } : {}),
      ...(previous?.version ? { version: previous.version } : {}),
      ...(previous?.lastSeen !== undefined ? { lastSeen: previous.lastSeen } : {}),
      ...patch,
      ...(base.version ? { version: base.version } : {}),
      ...(base.lastSeen !== undefined ? { lastSeen: base.lastSeen } : {}),
    };
    return computer;
  }

  private markWorkerOffline(worker: { id: string; name: string; version: string; lastSeen: number }, previous: AutomationComputer | undefined, now: number): void {
    const history: Omit<AutomationHistoryEvent, 'id'>[] = [];
    if (previous?.online) {
      history.push({
        computerId: worker.id,
        at: now,
        kind: 'computer-offline',
        message: tr('{0} ficou indisponível; o último inventário válido foi preservado.', [worker.name]),
      });
    }
    const computer = this.upsertComputer(worker, {
      online: false,
      stale: true,
      ...(previous?.lastError ? {} : { note: tr('Computador desconectado; exibindo o último inventário conhecido.') }),
    }, previous);
    this.store.setComputer(computer);
    if (history.length) this.addHistory(history);
    else this.store.persist(true);
  }

  private markWorkerMissing(computer: AutomationComputer): void {
    if (!computer.online) return;
    const at = this.now();
    this.store.setComputer({ ...computer, online: false, stale: true });
    this.addHistory([{
      computerId: computer.id,
      at,
      kind: 'computer-offline',
      message: tr('{0} saiu da lista de Workers; o último inventário válido foi preservado.', [computer.name]),
    }]);
  }

  private markWorkerUnsupported(worker: { id: string; name: string; version: string; lastSeen: number }, previous: AutomationComputer | undefined, now: number): void {
    const history: Omit<AutomationHistoryEvent, 'id'>[] = [];
    if (previous && !previous.online) {
      history.push({
        computerId: worker.id,
        at: now,
        kind: 'computer-reconnected',
        message: tr('{0} voltou a responder.', [worker.name]),
      });
    }
    const note = tr('Worker na versão {0}: precisa da versão {1} para coletar automações.', [worker.version || tr('desconhecida'), this.minWorkerVersion]);
    const computer = this.upsertComputer(worker, { online: true, stale: true, collectorAvailable: false, note }, previous);
    delete computer.lastError;
    delete computer.lastErrorAt;
    this.store.setComputer(computer);
    if (history.length) this.addHistory(history);
    else this.store.persist(true);
  }

  private markWorkerBusy(worker: { id: string; name: string; version: string; lastSeen: number }, previous: AutomationComputer | undefined, now: number): void {
    const history: Omit<AutomationHistoryEvent, 'id'>[] = [];
    if (previous && !previous.online) {
      history.push({
        computerId: worker.id,
        at: now,
        kind: 'computer-reconnected',
        message: tr('{0} voltou a responder.', [worker.name]),
      });
    }
    const note = tr('Coleta adiada: o Worker está ocupado com uma tarefa ativa.');
    const computer = this.upsertComputer(worker, { online: true, collectorAvailable: true, note }, previous);
    this.store.setComputer(computer);
    if (history.length) this.addHistory(history);
    else this.store.persist(true);
  }

  private recordCollectionFailure(base: { id: string; name: string; kind?: 'local' | 'worker'; version?: string; lastSeen?: number }, error: string, previous: AutomationComputer | undefined, now: number): void {
    const history: Omit<AutomationHistoryEvent, 'id'>[] = [];
    if (previous && !previous.online) {
      history.push({
        computerId: base.id,
        at: now,
        kind: 'computer-reconnected',
        message: tr('{0} voltou a responder.', [base.name]),
      });
    }
    if (previous?.lastError !== error) {
      history.push({
        computerId: base.id,
        at: now,
        kind: 'collection-failed',
        message: tr('Falha na coleta de automações de {0}: {1}', [base.name, error]),
        data: { error },
      });
    }
    const computer = this.upsertComputer({ ...base, kind: base.kind ?? 'worker' }, {
      online: true,
      collectorAvailable: true,
      lastSeen: now,
      stale: true,
    }, previous);
    computer.lastError = error;
    computer.lastErrorAt = now;
    delete computer.note;
    const existingTasks = this.store.tasksFor(base.id);
    if (existingTasks.length) {
      this.store.replaceTasksFor(base.id, existingTasks.map((task) => ({ ...task, stale: true })));
    }
    this.store.setComputer(computer);
    if (history.length) this.addHistory(history);
    else this.store.persist(true);
  }

  private prepareEvidenceRequests(task: AutomationTask, criteria: readonly AutomationCriterion[], extraRoots: readonly string[], now: number): { requests: EvidenceRequest[]; invalid: AutomationEvidenceStat[] } {
    const requests: EvidenceRequest[] = [];
    const invalid: AutomationEvidenceStat[] = [];
    for (const criterion of criteria) {
      if (!criterion.enabled) continue;
      const expanded = expandDatedEvidencePath(criterion.path, now);
      if (expanded.kind === 'invalid' || (expanded.kind === 'dated' && (task.computerId !== this.localId || criterion.maxAgeMinutes === undefined))) {
        invalid.push({ criterionId: criterion.id, path: criterion.path, state: 'denied', reason: 'path-not-authorized', error: tr('Arquivo datado exige computador local e validade definida.') });
        continue;
      }
      const auth = resolveAuthorizedEvidencePath(expanded.path, task, extraRoots);
      if (!auth.ok) {
        invalid.push({ criterionId: criterion.id, path: criterion.path, state: 'denied', reason: 'path-not-authorized', error: auth.error });
      } else {
        requests.push({ criterionId: criterion.id, path: auth.path, root: auth.root });
      }
    }
    return { requests, invalid };
  }

  private async recordTaskEvidence(task: AutomationTask, criteria: readonly AutomationCriterion[], stats: readonly AutomationEvidenceStat[], now: number): Promise<void> {
    const previous = this.store.evidenceFor(task.id);
    const evaluation = evaluateBusinessEvidence(criteria, stats, now, task.computerId, task.id);
    const evidence: AutomationTaskEvidence = {
      taskId: task.id,
      computerId: task.computerId,
      businessStatus: evaluation.businessStatus,
      reason: evaluation.reason,
      checkedAt: now,
      checks: evaluation.checks,
    };
    this.store.setEvidence(evidence);
    const previousStatus = previous?.businessStatus ?? 'unknown';
    if (evidence.businessStatus !== previousStatus) {
      const firstRelevant = evidence.checks.find((check) => check.state !== 'ok');
      const kind = businessHistoryKind(evidence.businessStatus);
      const message = evidence.businessStatus === 'verified-ok'
        ? tr('Resultado de negócio comprovado em {0}.', [task.taskName])
        : evidence.businessStatus === 'verified-failed'
          ? tr('Resultado de negócio com falha em {0}: {1}.', [task.taskName, firstRelevant?.reason ?? evidence.reason])
          : evidence.businessStatus === 'evidence-expired'
            ? tr('Evidência vencida em {0}; verificação necessária.', [task.taskName])
            : tr('Resultado de negócio de {0} voltou a não verificado.', [task.taskName]);
      this.addHistory([{
        computerId: task.computerId,
        taskId: task.id,
        at: now,
        kind,
        message,
        data: {
          previous: previousStatus,
          next: evidence.businessStatus,
          reason: evidence.reason,
          ...((firstRelevant ?? evidence.checks[0]) ? {
            evidencePath: (firstRelevant ?? evidence.checks[0]).path,
            criterionId: (firstRelevant ?? evidence.checks[0]).criterionId,
          } : {}),
        },
      }]);
    }
  }

  private async recordNoCriteriaEvidence(task: AutomationTask, now: number): Promise<void> {
    const previous = this.store.evidenceFor(task.id);
    if (!previous) return;
    if (previous.businessStatus !== 'unknown') {
      this.addHistory([{
        computerId: task.computerId,
        taskId: task.id,
        at: now,
        kind: businessHistoryKind('unknown'),
        message: tr('Resultado de negócio de {0} voltou a não verificado.', [task.taskName]),
        data: { previous: previous.businessStatus, next: 'unknown', reason: 'no-criteria' },
      }]);
    }
    this.store.removeEvidence(task.id);
  }

  private parseWorkerStat(raw: unknown, criterionId: string, path: string): AutomationEvidenceStat {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { criterionId, path, state: 'error', error: tr('sem resultado da verificação') };
    }
    const value = raw as Record<string, unknown>;
    const state = ['ok', 'missing', 'not-file', 'denied', 'error'].includes(String(value.state))
      ? value.state as AutomationEvidenceStat['state'] : 'error';
    const reason = typeof value.reason === 'string' && EVIDENCE_REASON_SET.has(value.reason as AutomationEvidenceReason)
      ? value.reason as AutomationEvidenceReason : undefined;
    const stat: AutomationEvidenceStat = { criterionId, path, state };
    if (value.exists === true || value.exists === false) stat.exists = value.exists;
    if (typeof value.sizeBytes === 'number' && Number.isFinite(value.sizeBytes) && value.sizeBytes >= 0) stat.sizeBytes = Math.trunc(value.sizeBytes);
    if (typeof value.modifiedAt === 'number' && Number.isFinite(value.modifiedAt) && value.modifiedAt >= 0) stat.modifiedAt = Math.trunc(value.modifiedAt);
    if (reason) stat.reason = reason;
    if (typeof value.error === 'string' && value.error.trim()) stat.error = value.error.trim().slice(0, 240);
    return stat;
  }

  private async verifyTasksEvidence(taskIds: readonly string[], now: number): Promise<void> {
    const tasks = taskIds.flatMap((id) => { const task = this.store.getTask(id); return task ? [task] : []; });
    if (!tasks.length) return;
    const remaining: AutomationTask[] = [];
    for (const task of tasks) {
      const criteria = this.store.criteriaFor(task.id);
      if (!criteria.length) { await this.recordNoCriteriaEvidence(task, now); continue; }
      remaining.push(task);
    }

    const localTasks = remaining.filter((task) => task.computerId === this.localId);
    if (localTasks.length) {
      const pending: Array<{ task: AutomationTask; criteria: AutomationCriterion[]; invalid: AutomationEvidenceStat[]; requests: EvidenceRequest[] }> = [];
      const allRequests: EvidenceRequest[] = [];
      for (const task of localTasks) {
        const criteria = this.store.criteriaFor(task.id);
        const prepared = this.prepareEvidenceRequests(task, criteria, this.evidenceRoots, now);
        pending.push({ task, criteria, ...prepared });
        allRequests.push(...prepared.requests);
      }
      let allStats: AutomationEvidenceStat[] = [];
      if (allRequests.length) {
        try {
          allStats = await this.statLocalEvidence(allRequests);
        } catch (error) {
          allStats = allRequests.map((request) => ({ criterionId: request.criterionId, path: request.path, state: 'error', error: error instanceof Error ? error.message.slice(0, 240) : tr('erro desconhecido') }));
        }
      }
      const byCriterion = new Map(allStats.map((stat) => [stat.criterionId, stat]));
      for (const item of pending) {
        const stats: AutomationEvidenceStat[] = [
          ...item.invalid,
          ...item.requests.map((request): AutomationEvidenceStat => byCriterion.get(request.criterionId) ?? { criterionId: request.criterionId, path: request.path, state: 'error', error: tr('sem resultado da verificação') }),
        ];
        await this.recordTaskEvidence(item.task, item.criteria, stats, now);
      }
    }

    const workerTasks = remaining.filter((task) => task.computerId !== this.localId);
    if (!workerTasks.length || !this.workers) return;
    const liveWorkers = new Map(this.workers.list().map((worker) => [worker.id, worker]));
    const byWorker = new Map<string, AutomationTask[]>();
    for (const task of workerTasks) {
      const list = byWorker.get(task.computerId) ?? [];
      list.push(task);
      byWorker.set(task.computerId, list);
    }
    for (const [workerId, group] of byWorker) {
      const worker = liveWorkers.get(workerId);
      if (!worker || worker.status !== 'online' || !versionAtLeast(worker.version, this.minWorkerEvidenceVersion)) continue;
      const prepared = group.map((task) => {
        const criteria = this.store.criteriaFor(task.id);
        return { task, criteria, ...this.prepareEvidenceRequests(task, criteria, [], now) };
      });
      const payloadTasks: EvidenceWorkerTask[] = prepared
        .filter((item) => item.requests.length)
        .map((item) => ({
          taskName: item.task.taskName,
          taskPath: item.task.taskPath,
          criteria: item.requests.map((request) => ({ criterionId: request.criterionId, path: request.path })),
        }));
      const resultsByTask = new Map<string, Record<string, unknown>>();
      if (payloadTasks.length) {
        try {
          const result = await this.workers.enqueue(workerId, 'evidence-check', { tasks: payloadTasks }, this.workerTimeoutMs);
          if (result.ok === false) {
            for (const item of prepared) if (!item.requests.length) await this.recordTaskEvidence(item.task, item.criteria, item.invalid, now);
            continue;
          }
          const items = Array.isArray(result.results) ? result.results : [];
          for (const raw of items) {
            if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
            const value = raw as Record<string, unknown>;
            const taskName = typeof value.taskName === 'string' ? value.taskName : '';
            const taskPath = typeof value.taskPath === 'string' ? value.taskPath : '';
            if (taskName) resultsByTask.set(`${taskPath}\u0000${taskName}`, value);
          }
        } catch {
          for (const item of prepared) if (!item.requests.length) await this.recordTaskEvidence(item.task, item.criteria, item.invalid, now);
          continue;
        }
      }
      for (const item of prepared) {
        if (!item.requests.length) { await this.recordTaskEvidence(item.task, item.criteria, item.invalid, now); continue; }
        const resultRow = resultsByTask.get(`${item.task.taskPath}\u0000${item.task.taskName}`);
        const criteriaRows = resultRow && Array.isArray(resultRow.criteria) ? resultRow.criteria : [];
        const byCriterion = new Map<string, unknown>();
        for (const raw of criteriaRows) {
          if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
          const value = raw as Record<string, unknown>;
          if (typeof value.criterionId === 'string') byCriterion.set(value.criterionId, raw);
        }
        const stats: AutomationEvidenceStat[] = [
          ...item.invalid,
          ...item.requests.map((request) => {
            const raw = byCriterion.get(request.criterionId);
            if (!raw) return { criterionId: request.criterionId, path: request.path, state: 'error', error: tr('sem resultado da verificação') } as AutomationEvidenceStat;
            return this.parseWorkerStat(raw, request.criterionId, request.path);
          }),
        ];
        await this.recordTaskEvidence(item.task, item.criteria, stats, now);
      }
    }
  }

  async verifyTask(taskId: string): Promise<boolean> {
    if (!this.store.getTask(taskId)) return false;
    await this.verifyTasksEvidence([taskId], this.now());
    return true;
  }

  criteriaFor(taskId: string): AutomationCriterion[] { return this.store.criteriaFor(taskId); }
  evidenceFor(taskId: string): AutomationTaskEvidence | undefined { return this.store.evidenceFor(taskId); }
  allowedEvidenceRoots(taskId: string): string[] {
    const task = this.store.getTask(taskId);
    if (!task) return [];
    return authorizedEvidenceRoots(task, task.computerId === this.localId ? this.evidenceRoots : []);
  }

  private parseCriterionInput(raw: unknown, task: AutomationTask, current?: AutomationCriterion): { ok: true; value: Omit<AutomationCriterion, 'id' | 'taskId' | 'computerId' | 'createdAt' | 'updatedAt'> } | { ok: false; error: string } {
    if (raw !== undefined && (raw === null || typeof raw !== 'object' || Array.isArray(raw))) return { ok: false, error: tr('Dados do critério inválidos.') };
    const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const has = (key: string) => Object.prototype.hasOwnProperty.call(value, key);
    const pathInput = has('path') ? value.path : current?.path;
    const path = resolveAuthorizedEvidencePath(pathInput, task, this.evidenceRoots);
    if (!path.ok) return { ok: false, error: path.error };
    let label = current?.label;
    if (has('label')) {
      if (value.label === null || value.label === undefined || value.label === '') label = undefined;
      else if (typeof value.label === 'string' && value.label.trim().length > 0 && value.label.trim().length <= 120) label = value.label.trim();
      else return { ok: false, error: tr('Rótulo do critério inválido.') };
    }
    const parseLimit = (limit: unknown, min: number, max: number): number | undefined | null => {
      if (limit === undefined || limit === null || limit === '') return undefined;
      const number = typeof limit === 'number' ? limit : typeof limit === 'string' && limit.trim() ? Number(limit) : Number.NaN;
      if (!Number.isFinite(number) || !Number.isInteger(number) || number < min || number > max) return null;
      return number;
    };
    let minSizeBytes = current?.minSizeBytes;
    if (has('minSizeBytes')) {
      const parsed = parseLimit(value.minSizeBytes, 0, 1_000_000_000_000);
      if (parsed === null) return { ok: false, error: tr('Tamanho mínimo inválido.') };
      minSizeBytes = parsed;
    }
    let maxAgeMinutes = current?.maxAgeMinutes;
    if (has('maxAgeMinutes')) {
      const parsed = parseLimit(value.maxAgeMinutes, 1, 525_600);
      if (parsed === null) return { ok: false, error: tr('Validade da evidência inválida.') };
      maxAgeMinutes = parsed;
    }
    const dated = expandDatedEvidencePath(path.path, this.now());
    if (dated.kind === 'invalid' || (dated.kind === 'dated' && (task.computerId !== this.localId || maxAgeMinutes === undefined))) {
      return { ok: false, error: tr('Arquivo datado exige computador local e validade definida.') };
    }
    let enabled = current?.enabled ?? true;
    if (has('enabled')) {
      if (typeof value.enabled !== 'boolean') return { ok: false, error: tr('Campo enabled inválido.') };
      enabled = value.enabled;
    }
    return {
      ok: true,
      value: {
        path: path.path,
        ...(label ? { label } : {}),
        ...(minSizeBytes !== undefined ? { minSizeBytes } : {}),
        ...(maxAgeMinutes !== undefined ? { maxAgeMinutes } : {}),
        enabled,
      },
    };
  }

  addCriterion(taskId: string, raw: unknown): AutomationCriteriaResult {
    const task = this.store.getTask(taskId);
    if (!task) return { ok: false, error: tr('Automação não encontrada.') };
    if (this.store.criteriaCount(taskId) >= MAX_CRITERIA_PER_TASK) return { ok: false, error: tr('Limite de critérios por automação atingido.') };
    const parsed = this.parseCriterionInput(raw, task);
    if (!parsed.ok) return parsed;
    const now = this.now();
    const criterion: AutomationCriterion = { id: randomUUID(), taskId, computerId: task.computerId, ...parsed.value, createdAt: now, updatedAt: now };
    if (!this.store.addCriterion(criterion)) return { ok: false, error: tr('Limite de critérios por automação atingido.') };
    return { ok: true, criterion };
  }

  updateCriterion(taskId: string, criterionId: string, raw: unknown): AutomationCriteriaResult {
    const task = this.store.getTask(taskId);
    if (!task) return { ok: false, error: tr('Automação não encontrada.') };
    const current = this.store.criteriaFor(taskId).find((item) => item.id === criterionId);
    if (!current) return { ok: false, error: tr('Critério não encontrado.') };
    const parsed = this.parseCriterionInput(raw, task, current);
    if (!parsed.ok) return parsed;
    const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const has = (key: string) => Object.prototype.hasOwnProperty.call(input, key);
    const criterion: AutomationCriterion = { ...current, ...parsed.value, updatedAt: this.now() };
    if (has('minSizeBytes') && parsed.value.minSizeBytes === undefined) delete criterion.minSizeBytes;
    if (has('maxAgeMinutes') && parsed.value.maxAgeMinutes === undefined) delete criterion.maxAgeMinutes;
    if (has('label') && !parsed.value.label) delete criterion.label;
    if (!this.store.updateCriterion(taskId, criterion)) return { ok: false, error: tr('Critério não encontrado.') };
    return { ok: true, criterion };
  }

  removeCriterion(taskId: string, criterionId: string): boolean {
    return this.store.removeCriterion(taskId, criterionId);
  }

  /** Instantâneo para a API: não executa PowerShell; apenas lê o último estado válido e calcula atualidade. */
  snapshot(opts: { includeCandidates?: boolean } = {}): AutomationSnapshot {
    const now = this.now();
    const includeCandidates = opts.includeCandidates === true;
    const liveWorkers = new Map((this.workers?.list() ?? []).map((worker) => [worker.id, worker]));
    const computers: AutomationComputer[] = [];
    for (const stored of this.store.listComputers()) {
      const live = stored.kind === 'worker' ? liveWorkers.get(stored.id) : undefined;
      const online = stored.kind === 'local' ? true : live ? live.status === 'online' : stored.online;
      const lastCollectedAt = stored.lastCollectedAt;
      const stale = !online || lastCollectedAt === undefined || now - lastCollectedAt > this.staleAfterMs;
      computers.push({
        ...stored,
        ...(live ? { name: live.name, version: live.version, lastSeen: live.lastSeen } : {}),
        online,
        stale,
        taskCount: stored.taskCount,
      });
    }
    // Se um Worker ainda não foi coletado, ele aparece assim que o primeiro refresh terminar; não inventamos tarefas.
    const overrides = this.store.overridesSnapshot();
    const evidenceByTask = new Map(this.store.allEvidence().map((evidence) => [evidence.taskId, evidence]));
    const enabledCriteriaCount = new Map<string, number>();
    for (const criterion of this.store.allCriteria()) {
      if (criterion.enabled) enabledCriteriaCount.set(criterion.taskId, (enabledCriteriaCount.get(criterion.taskId) ?? 0) + 1);
    }
    const allTasks = this.store.allTasks().map((task) => {
      const computer = computers.find((c) => c.id === task.computerId);
      const decision = overrides[task.id] ?? 'auto';
      const online = computer?.online ?? false;
      const computerStale = computer?.stale ?? true;
      const storedEvidence = evidenceByTask.get(task.id);
      const hasEnabled = (enabledCriteriaCount.get(task.id) ?? 0) > 0;
      const evidence: AutomationTaskEvidence | undefined = storedEvidence
        ? { ...storedEvidence, stale: storedEvidence.stale === true || computerStale || task.stale === true || !online, offline: !online }
        : undefined;
      const businessStatus: AutomationBusinessStatus = hasEnabled && evidence ? evidence.businessStatus : 'unknown';
      const businessReason = hasEnabled && evidence ? evidence.reason : hasEnabled ? 'not-checked' : 'no-criteria';
      return {
        ...task,
        computerName: computer?.name ?? task.computerName,
        online,
        stale: computerStale || task.stale === true,
        classification: decision,
        businessStatus,
        businessReason,
        criteriaCount: this.store.criteriaCount(task.id),
        ...(hasEnabled && evidence ? { evidence } : {}),
      };
    });
    const overrideOf = (id: string): 'visible' | 'hidden' | undefined => (overrides as Record<string, 'visible' | 'hidden' | undefined>)[id];
    const tasks = allTasks.filter((task) => isTaskVisible(task, overrideOf(task.id), includeCandidates));
    const hiddenCandidates = allTasks.filter((task) => task.relevance === 'candidate' && (overrideOf(task.id) ?? 'auto') === 'auto').length;
    const summary = computeAutomationSummary(tasks, computers);
    const attention = deriveAutomationAttention(tasks, computers);
    return {
      generatedAt: now,
      ...(this.store.updatedAtValue !== undefined ? { updatedAt: this.store.updatedAtValue } : {}),
      staleAfterMs: this.staleAfterMs,
      refresh: this.store.refreshStatus(),
      computers,
      tasks: tasks.sort((a, b) => a.computerName.localeCompare(b.computerName) || a.taskName.localeCompare(b.taskName)),
      summary,
      attention,
      hiddenCandidates,
    };
  }

  taskDetail(id: string): AutomationTaskDetail | undefined {
    const raw = this.store.getTask(id);
    if (!raw) return undefined;
    const snapshot = this.snapshot({ includeCandidates: true });
    const computer = snapshot.computers.find((item) => item.id === raw.computerId);
    let task = snapshot.tasks.find((item) => item.id === id);
    if (!task) {
      const storedEvidence = this.store.evidenceFor(id);
      const hasEnabled = this.store.criteriaFor(id).some((criterion) => criterion.enabled);
      const evidence: AutomationTaskEvidence | undefined = storedEvidence
        ? { ...storedEvidence, stale: storedEvidence.stale === true || (computer?.stale ?? true) || raw.stale === true || !(computer?.online ?? false), offline: !(computer?.online ?? false) }
        : undefined;
      task = {
        ...raw,
        computerName: computer?.name ?? raw.computerName,
        online: computer?.online ?? false,
        stale: (computer?.stale ?? true) || raw.stale === true,
        businessStatus: hasEnabled && evidence ? evidence.businessStatus : 'unknown',
        businessReason: hasEnabled && evidence ? evidence.reason : hasEnabled ? 'not-checked' : 'no-criteria',
        criteriaCount: this.store.criteriaCount(id),
        ...(hasEnabled && evidence ? { evidence } : {}),
      };
    }
    // Evidência histórica de um critério desativado não é resultado atual.
    const evidence = task.evidence;
    return {
      task,
      ...(computer ? { computer } : {}),
      history: this.store.historyFor(id),
      criteria: this.store.criteriaFor(id),
      ...(evidence ? { evidence } : {}),
      allowedRoots: this.allowedEvidenceRoots(id),
    };
  }

  history(id: string): AutomationHistoryEvent[] {
    return this.store.historyFor(id);
  }

  classify(id: string, decision: 'visible' | 'hidden' | 'auto'): boolean {
    if (!this.store.getTask(id)) return false;
    this.store.setOverride(id, decision);
    return true;
  }

  refreshStatus(): ReturnType<AutomationStore['refreshStatus']> {
    return this.store.refreshStatus();
  }
}
import type { AuditSink } from '../audit/journal';
