// Modelo compartilhado das automações do Windows Task Scheduler.
// Sem dependências de Node: o mesmo módulo interpreta os dados no servidor e no navegador.
import { tr } from './i18n';
import type { AutomationBusinessStatus, AutomationTaskEvidence } from './business-evidence';

export type {
  AutomationBusinessStatus,
  AutomationCriterion,
  AutomationEvidenceCheck,
  AutomationEvidenceCheckState,
  AutomationEvidenceReason,
  AutomationEvidenceStat,
  AutomationTaskEvidence,
} from './business-evidence';
export { businessHistoryKind, evaluateBusinessEvidence, unknownTaskEvidence } from './business-evidence';

export type AutomationSource = 'windows-scheduler';
export type AutomationTechnicalStatus = 'running' | 'scheduled' | 'disabled' | 'never-run' | 'error' | 'ok' | 'unknown';
export type AutomationRelevance = 'relevant' | 'candidate' | 'native';
export type AutomationClassification = 'auto' | 'visible' | 'hidden';

export interface AutomationRawAction {
  execute?: unknown;
  workingDirectory?: unknown;
  scriptPath?: unknown;
}
export interface AutomationRawTrigger {
  kind?: unknown;
  type?: unknown;
  enabled?: unknown;
  startBoundary?: unknown;
  endBoundary?: unknown;
  interval?: unknown;
  duration?: unknown;
  daysInterval?: unknown;
  weeksInterval?: unknown;
  daysOfWeek?: unknown;
  monthsOfYear?: unknown;
  daysOfMonth?: unknown;
  randomDelay?: unknown;
  delay?: unknown;
}
/** Formato bruto devolvido pelo coletor PowerShell: nunca contém Arguments nem segredos. */
export interface AutomationRawTask {
  taskName?: unknown;
  taskPath?: unknown;
  description?: unknown;
  author?: unknown;
  state?: unknown;
  enabled?: unknown;
  lastRunAt?: unknown;
  nextRunAt?: unknown;
  lastResultCode?: unknown;
  missedRuns?: unknown;
  durationMs?: unknown;
  actions?: unknown;
  triggers?: unknown;
  native?: unknown;
}
export interface AutomationCollectorFailedTask {
  taskName?: unknown;
  taskPath?: unknown;
  error?: unknown;
}
export interface AutomationCollectorPayload {
  ok?: boolean;
  computerName?: string;
  collectedAt?: number;
  tasks?: AutomationRawTask[];
  error?: string;
  truncated?: boolean;
  busy?: boolean;
  /** true somente quando a listagem completa foi lida sem truncamento nem falha individual. */
  complete?: boolean;
  /** Modo realmente executado pelo coletor: inventário completo ou apenas atualização de estado. */
  mode?: 'full' | 'status';
  failedCount?: number;
  failedTasks?: AutomationCollectorFailedTask[];
  accessDenied?: boolean;
}

export interface AutomationTrigger {
  kind: string;
  enabled?: boolean;
  startBoundary?: string;
  endBoundary?: string;
  interval?: string;
  duration?: string;
  daysInterval?: number;
  weeksInterval?: number;
  daysOfWeek?: number;
  monthsOfYear?: number;
  daysOfMonth?: number[];
  randomDelay?: string;
  delay?: string;
}

export interface AutomationTask {
  id: string;
  computerId: string;
  computerName: string;
  taskName: string;
  taskPath: string;
  projectName?: string;
  description?: string;
  enabled: boolean;
  state: string;
  lastRunAt?: number;
  nextRunAt?: number;
  lastResultCode?: number;
  executable?: string;
  workingDirectory?: string;
  scriptPath?: string;
  triggerSummary?: string;
  scheduleType?: string;
  frequency?: string;
  triggers?: AutomationTrigger[];
  missedRuns?: number;
  durationMs?: number;
  collectedAt: number;
  online: boolean;
  stale: boolean;
  source: AutomationSource;
  technicalStatus: AutomationTechnicalStatus;
  businessStatus: AutomationBusinessStatus;
  businessReason?: string;
  evidence?: AutomationTaskEvidence;
  criteriaCount?: number;
  /** Nome técnico do código especial do Agendador, quando aplicável. */
  resultCodeName?: string;
  /** Classificação automática; a decisão manual fica em `classification`. */
  relevance: AutomationRelevance;
  classification: AutomationClassification;
}

export interface AutomationComputer {
  id: string;
  name: string;
  kind: 'local' | 'worker';
  online: boolean;
  stale: boolean;
  lastSeen?: number;
  lastCollectedAt?: number;
  lastError?: string;
  lastErrorAt?: number;
  note?: string;
  collectorAvailable: boolean;
  version?: string;
  taskCount: number;
  candidateCount: number;
}

export type AutomationHistoryKind =
  | 'task-discovered'
  | 'task-removed'
  | 'last-run'
  | 'result-changed'
  | 'status-changed'
  | 'enabled'
  | 'disabled'
  | 'computer-offline'
  | 'computer-reconnected'
  | 'collection-failed'
  | 'collection-recovered'
  | 'business-verified'
  | 'business-failed'
  | 'business-expired'
  | 'business-unverified';

export interface AutomationHistoryEvent {
  id: string;
  computerId: string;
  taskId?: string;
  at: number;
  kind: AutomationHistoryKind;
  message: string;
  data?: Record<string, unknown>;
}

export interface AutomationRefreshStatus {
  running: boolean;
  mode?: 'full' | 'status';
  startedAt?: number;
  finishedAt?: number;
  lastFullAt?: number;
  lastStatusAt?: number;
  lastError?: string;
}

export type AutomationAttentionKind =
  | 'task-error'
  | 'missed-runs'
  | 'needs-verification'
  | 'stale-data'
  | 'computer-offline'
  | 'collection-failed'
  | 'business-failed'
  | 'business-expired'
  | 'business-unverified';

export interface AutomationAttentionItem {
  kind: AutomationAttentionKind;
  severity: 'error' | 'warning' | 'info';
  computerId: string;
  computerName: string;
  taskId?: string;
  taskName?: string;
  resultCode?: number;
  missedRuns?: number;
  error?: string;
  lastCollectedAt?: number;
  evidencePath?: string;
  evidenceReason?: string;
  criterionId?: string;
  verifiedAt?: number;
}

export interface AutomationSummary {
  total: number;
  running: number;
  scheduled: number;
  error: number;
  disabled: number;
  neverRun: number;
  unknown: number;
  computersTotal: number;
  computersOnline: number;
  stale: number;
  businessVerified: number;
  businessFailed: number;
  businessUnknown: number;
  businessExpired: number;
}

export interface AutomationSnapshot {
  generatedAt: number;
  updatedAt?: number;
  staleAfterMs: number;
  refresh: AutomationRefreshStatus;
  computers: AutomationComputer[];
  tasks: AutomationTask[];
  summary: AutomationSummary;
  attention: AutomationAttentionItem[];
  hiddenCandidates: number;
}

export interface AutomationHistoryResponse {
  taskId: string;
  events: AutomationHistoryEvent[];
}

/** Códigos especiais documentados do Agendador (SCHED_S_TASK_* e HRESULT conhecidos). */
export const AUTOMATION_SPECIAL_CODES: Readonly<Record<number, { name: string; kind: AutomationResultKind; description: string }>> = {
  0x00000000: { name: 'SCHED_S_TASK_SUCCESS', kind: 'ok', description: 'A operação terminou sem erro informado (não comprova o resultado de negócio).' },
  0x00041300: { name: 'SCHED_S_TASK_READY', kind: 'ready', description: 'A tarefa está pronta para rodar no próximo horário agendado.' },
  0x00041301: { name: 'SCHED_S_TASK_RUNNING', kind: 'running', description: 'A tarefa está executando agora.' },
  0x00041302: { name: 'SCHED_S_TASK_DISABLED', kind: 'disabled', description: 'A tarefa está desabilitada e não roda nos horários agendados.' },
  0x00041303: { name: 'SCHED_S_TASK_HAS_NOT_RUN', kind: 'not-run', description: 'A tarefa ainda não foi executada.' },
  0x00041304: { name: 'SCHED_S_TASK_NO_MORE_RUNS', kind: 'scheduler', description: 'Não há mais execuções agendadas para esta tarefa.' },
  0x00041305: { name: 'SCHED_S_TASK_NOT_SCHEDULED', kind: 'scheduler', description: 'Uma ou mais propriedades necessárias para agendar a tarefa não estão definidas.' },
  0x00041306: { name: 'SCHED_S_TASK_TERMINATED', kind: 'error', description: 'A última execução foi encerrada pelo usuário ou pelo limite de tempo.' },
  0x00041307: { name: 'SCHED_S_TASK_NO_VALID_TRIGGERS', kind: 'scheduler', description: 'A tarefa não tem gatilhos válidos ou os gatilhos existentes estão desabilitados.' },
  0x00041308: { name: 'SCHED_S_TASK_EVENT_ARRIVED', kind: 'ready', description: 'Gatilhos de evento não têm horário fixo de execução.' },
  0x8004131F: { name: 'SCHED_E_ALREADY_RUNNING', kind: 'error', description: 'Uma instância desta tarefa já estava em execução.' },
};

export type AutomationResultKind = 'ok' | 'ready' | 'running' | 'disabled' | 'not-run' | 'scheduler' | 'error' | 'unknown';

export interface AutomationResultInfo {
  code: number;
  hex: string;
  name?: string;
  kind: AutomationResultKind;
  description?: string;
}

function toUint32(value: number): number {
  return value >>> 0;
}

export function interpretAutomationResult(raw: number | undefined): AutomationResultInfo | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return undefined;
  const code = toUint32(Math.trunc(raw));
  const special = AUTOMATION_SPECIAL_CODES[code];
  const hex = `0x${code.toString(16).toUpperCase().padStart(8, '0')}`;
  if (special) return { code, hex, name: special.name, kind: special.kind, description: special.description };
  if (code === 0) return { code, hex, name: '0', kind: 'ok' };
  return { code, hex, kind: 'error' };
}

export interface AutomationStatusInput {
  enabled: boolean;
  state?: string;
  lastRunAt?: number;
  nextRunAt?: number;
  lastResultCode?: number;
}

/** Separa o estado técnico observado no Agendador do resultado de negócio (sempre não verificado aqui). */
export function interpretAutomationTechnicalStatus(input: AutomationStatusInput): AutomationTechnicalStatus {
  const state = (input.state ?? '').trim().toLowerCase();
  const code = typeof input.lastResultCode === 'number' && Number.isFinite(input.lastResultCode)
    ? toUint32(Math.trunc(input.lastResultCode))
    : undefined;
  const result = code === undefined ? undefined : AUTOMATION_SPECIAL_CODES[code];
  const hasRun = typeof input.lastRunAt === 'number' && Number.isFinite(input.lastRunAt) && input.lastRunAt > 0;

  if (!input.enabled || state === 'disabled' || code === 0x00041302) return 'disabled';
  if (state === 'running' || code === 0x00041301) return 'running';
  if (code === 0x00041303) return 'never-run';
  if (code === 0x00041306 || code === 0x8004131F) return 'error';
  if (code === 0) {
    if (hasRun) return 'ok';
    return state === 'ready' || state === 'queued' ? 'scheduled' : 'never-run';
  }
  if (code === 0x00041300 || code === 0x00041308) return 'scheduled';
  if (code !== undefined && result) return 'unknown';
  if (code !== undefined && code !== 0) return hasRun || state === 'ready' || state === 'running' || state === 'queued' ? 'error' : 'unknown';
  if (state === 'ready' || state === 'queued') return 'scheduled';
  return 'unknown';
}

function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? [...text].slice(0, max).join('') : undefined;
}

function cleanPath(value: unknown, max = 600): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!text || text.length > max) return undefined;
  // Parâmetros/segredos nunca devem chegar aqui; caminhos não têm quebras nem longos trechos com "=".
  if (/[\r\n]/.test(value)) return undefined;
  return text;
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return value && typeof value === 'object' ? [value] : [];
}

function cleanTimestamp(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  // Datas vazias do Agendador (1899/1999) e séculos distantes não são execuções reais.
  if (value < Date.UTC(2000, 0, 1) || value > Date.UTC(2100, 0, 1)) return undefined;
  return Math.trunc(value);
}

function cleanInt(value: unknown, min = 0, max = 4_294_967_295): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const n = Math.trunc(value);
  if (n < min || n > max) return undefined;
  return n;
}

function cleanBool(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function cleanSmallString(value: unknown, max = 120): string | undefined {
  return cleanText(value, max);
}

function fnv1a(text: string, seed: number): number {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Hash determinístico de 64 bits (duas FNV-1a com sementes diferentes) em base36. */
export function stableAutomationHash(text: string): string {
  const a = fnv1a(text, 0x811c9dc5).toString(36);
  const b = fnv1a(`\u0001${text}`, 0x9e3779b9).toString(36);
  return `${a}${b}`.padStart(8, '0');
}

export function automationTaskId(computerId: string, taskPath: string, taskName: string): string {
  const key = `${taskPath.replace(/\\+$/g, '')}\\${taskName}`.toLowerCase();
  return `${computerId}:${stableAutomationHash(key)}`;
}

export function normalizeAutomationTrigger(raw: unknown): AutomationTrigger | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as AutomationRawTrigger;
  const rawKind = cleanSmallString(value.kind ?? value.type, 40)?.toLowerCase() ?? 'unknown';
  const known = new Set(['time', 'daily', 'weekly', 'monthly', 'logon', 'boot', 'idle', 'event', 'session-state', 'registration']);
  const kind = known.has(rawKind) ? rawKind : 'unknown';
  const trigger: AutomationTrigger = { kind };
  const enabled = cleanBool(value.enabled);
  if (enabled !== undefined) trigger.enabled = enabled;
  const startBoundary = cleanSmallString(value.startBoundary, 80);
  if (startBoundary) trigger.startBoundary = startBoundary;
  const endBoundary = cleanSmallString(value.endBoundary, 80);
  if (endBoundary) trigger.endBoundary = endBoundary;
  const interval = cleanSmallString(value.interval, 40);
  if (interval) trigger.interval = interval;
  const duration = cleanSmallString(value.duration, 40);
  if (duration) trigger.duration = duration;
  const daysInterval = cleanInt(value.daysInterval, 0, 3650);
  if (daysInterval !== undefined) trigger.daysInterval = daysInterval;
  const weeksInterval = cleanInt(value.weeksInterval, 0, 520);
  if (weeksInterval !== undefined) trigger.weeksInterval = weeksInterval;
  const daysOfWeek = cleanInt(value.daysOfWeek, 0, 127);
  if (daysOfWeek !== undefined) trigger.daysOfWeek = daysOfWeek;
  const monthsOfYear = cleanInt(value.monthsOfYear, 0, 4095);
  if (monthsOfYear !== undefined) trigger.monthsOfYear = monthsOfYear;
  const days = asArray(value.daysOfMonth).flatMap((d) => {
    const n = cleanInt(d, 0, 31);
    return n === undefined ? [] : [n];
  });
  if (days.length) trigger.daysOfMonth = days.slice(0, 31);
  const randomDelay = cleanSmallString(value.randomDelay, 40);
  if (randomDelay) trigger.randomDelay = randomDelay;
  const delay = cleanSmallString(value.delay, 40);
  if (delay) trigger.delay = delay;
  return trigger;
}

export function parseIsoDuration(iso: string | undefined): number | undefined {
  if (!iso) return undefined;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(iso.trim());
  if (!m) return undefined;
  const days = Number(m[1] ?? 0);
  const hours = Number(m[2] ?? 0);
  const minutes = Number(m[3] ?? 0);
  const seconds = Number(m[4] ?? 0);
  const total = (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
  return Number.isFinite(total) && total > 0 ? total : undefined;
}

function durationLabel(ms: number): string {
  if (ms % 86_400_000 === 0) return tr('{0} dia(s)', [ms / 86_400_000]);
  if (ms % 3_600_000 === 0) return tr('{0} hora(s)', [ms / 3_600_000]);
  if (ms % 60_000 === 0) return tr('{0} minuto(s)', [ms / 60_000]);
  return tr('{0} segundo(s)', [Math.round(ms / 1000)]);
}

function timeOfBoundary(boundary: string | undefined): string {
  if (!boundary) return '';
  const m = /T(\d{2}:\d{2})/.exec(boundary);
  return m ? m[1] : '';
}

export function describeAutomationTrigger(trigger: AutomationTrigger): string {
  const at = timeOfBoundary(trigger.startBoundary);
  const repeat = parseIsoDuration(trigger.interval);
  const suffix = trigger.enabled === false ? ` (${tr('desabilitado')})` : '';
  const every = repeat ? ` · ${tr('a cada {0}', [durationLabel(repeat)])}` : '';
  const clock = at ? ` ${tr('às {0}', [at])}` : '';
  switch (trigger.kind) {
    case 'time': return `${tr('Horário definido')}${clock}${every}${suffix}`.trim();
    case 'daily': return `${tr('Diária')}${clock}${trigger.daysInterval && trigger.daysInterval > 1 ? ` · ${tr('a cada {0} dia(s)', [trigger.daysInterval])}` : ''}${every}${suffix}`.trim();
    case 'weekly': return `${tr('Semanal')}${clock}${trigger.weeksInterval && trigger.weeksInterval > 1 ? ` · ${tr('a cada {0} semana(s)', [trigger.weeksInterval])}` : ''}${every}${suffix}`.trim();
    case 'monthly': return `${tr('Mensal')}${clock}${every}${suffix}`.trim();
    case 'logon': return `${tr('No logon')}${every}${suffix}`.trim();
    case 'boot': return `${tr('No boot')}${every}${suffix}`.trim();
    case 'idle': return `${tr('Quando ocioso')}${suffix}`.trim();
    case 'event': return `${tr('Por evento')}${every}${suffix}`.trim();
    case 'session-state': return `${tr('Mudança de sessão')}${suffix}`.trim();
    case 'registration': return `${tr('Ao registrar a tarefa')}${suffix}`.trim();
    default: return `${tr('Agendamento desconhecido')}${every}${suffix}`.trim();
  }
}

export function summarizeAutomationTriggers(triggers: readonly AutomationTrigger[]): { summary?: string; scheduleType?: string; frequency?: string } {
  if (!triggers.length) return {};
  const parts = triggers.slice(0, 3).map(describeAutomationTrigger);
  if (triggers.length > 3) parts.push(tr('+{0} gatilho(s)', [triggers.length - 3]));
  const first = triggers[0];
  const repeat = parseIsoDuration(first.interval);
  const frequency = repeat
    ? durationLabel(repeat)
    : first.kind === 'daily' ? tr('{0} dia(s)', [first.daysInterval || 1])
      : first.kind === 'weekly' ? tr('{0} semana(s)', [first.weeksInterval || 1])
        : first.kind === 'monthly' ? tr('Mensal')
          : undefined;
  return {
    summary: parts.join(' · '),
    scheduleType: first.kind,
    ...(frequency ? { frequency } : {}),
  };
}

/** Última pasta de projeto plausível a partir dos caminhos observados. */
export function deriveAutomationProjectName(paths: { executable?: string; scriptPath?: string; workingDirectory?: string }, knownRoots: readonly string[] = []): string | undefined {
  const candidates = [paths.scriptPath, paths.workingDirectory, paths.executable].filter((p): p is string => !!p);
  const norm = (p: string) => p.replace(/\//g, '\\').replace(/\\+$/g, '');
  const roots = knownRoots.map(norm).filter(Boolean);
  for (const root of roots) {
    const rootLower = root.toLowerCase();
    for (const candidate of candidates) {
      const c = norm(candidate);
      if (c.toLowerCase().startsWith(`${rootLower}\\`)) {
        const rest = c.slice(root.length + 1).split('\\')[0];
        if (rest && !/\.(py|bat|cmd|ps1|vbs|js|exe)$/i.test(rest)) return rest;
      }
    }
  }
  const base = (p: string | undefined): string | undefined => {
    if (!p) return undefined;
    const dir = norm(p).split('\\').filter(Boolean).at(-1);
    return dir || undefined;
  };
  const dirOf = (p: string | undefined): string | undefined => {
    if (!p) return undefined;
    const parts = norm(p).split('\\').filter(Boolean);
    if (parts.length < 2) return undefined;
    return parts[parts.length - 2];
  };
  const ignored = /^(windows|system32|syswow64|program files( \(x86\))?|programdata|appdata|local|roaming|microsoft|temp|tmp|bin|scripts?|venv|\.venv|site-packages|python\d*)$/i;
  const pick = (name: string | undefined) => name && !ignored.test(name) && !/^[a-z]:$/i.test(name) ? name : undefined;
  if (paths.workingDirectory) {
    const wd = pick(base(paths.workingDirectory));
    if (wd) return wd;
  }
  if (paths.scriptPath) {
    const sd = pick(dirOf(paths.scriptPath));
    if (sd) return sd;
  }
  if (paths.executable) {
    const ed = pick(dirOf(paths.executable));
    if (ed) return ed;
  }
  return undefined;
}

function isNativeSchedulerTask(raw: { taskPath?: string; author?: string; native?: boolean }): boolean {
  if (raw.native === true) return true;
  const path = raw.taskPath ?? '';
  if (/^\\Microsoft(\\|$)/i.test(path)) return true;
  return !!raw.author && /^(Microsoft|Microsoft Corporation)\b/i.test(raw.author.trim());
}

const SCRIPT_EXT = /\.(py|bat|cmd|ps1|vbs|js)$/i;
const PYTHON_EXE = /^(python|pythonw|python3|python3\.\d+|py|pyw)(\.exe)?$/i;
const SHELL_EXE = /^(cmd|powershell|pwsh|wscript|cscript)(\.exe)?$/i;

function baseName(path: string | undefined): string {
  if (!path) return '';
  return path.replace(/\//g, '\\').split('\\').filter(Boolean).at(-1) ?? '';
}

function isSystemPath(path: string | undefined): boolean {
  if (!path) return false;
  const p = path.replace(/\//g, '\\').toLowerCase();
  return /^[a-z]:\\windows(\\|$)/.test(p)
    || /^[a-z]:\\program files( \(x86\))?(\\|$)/.test(p)
    || /^[a-z]:\\programdata(\\|$)/.test(p)
    || /^\\\\/.test(p);
}

export function classifyAutomationTask(raw: { taskPath?: string; author?: string; native?: boolean; executable?: string; scriptPath?: string; workingDirectory?: string }): AutomationRelevance {
  if (isNativeSchedulerTask(raw)) return 'native';
  const exeBase = baseName(raw.executable);
  const script = raw.scriptPath;
  if (script && SCRIPT_EXT.test(script)) return 'relevant';
  if (PYTHON_EXE.test(exeBase)) return 'relevant';
  if (/\\scripts\\pythonw?(\.exe)?$/i.test(raw.executable ?? '')) return 'relevant';
  if (/\\(\.?venv|venv|env)\\/i.test(raw.executable ?? '')) return 'relevant';
  if (SHELL_EXE.test(exeBase) && script) return 'relevant';
  if (raw.executable && !isSystemPath(raw.executable) && !isSystemPath(raw.workingDirectory)) {
    const normalized = raw.executable.replace(/\//g, '\\').toLowerCase();
    if (normalized.includes('\\users\\') || normalized.includes('\\desktop\\') || normalized.includes('\\documents\\')) return 'relevant';
    if (/^[a-z]:\\[^\\]+\\.+\.exe$/i.test(raw.executable)) return 'relevant';
  }
  return 'candidate';
}

export interface NormalizeAutomationOptions {
  computerId: string;
  computerName: string;
  collectedAt: number;
  online?: boolean;
  stale?: boolean;
  classification?: AutomationClassification;
  knownRoots?: readonly string[];
}

export function normalizeAutomationTask(raw: AutomationRawTask, opts: NormalizeAutomationOptions): AutomationTask | undefined {
  const taskName = cleanText(raw.taskName, 260);
  const taskPath = cleanText(raw.taskPath, 500) || '\\';
  if (!taskName) return undefined;
  const state = cleanText(raw.state, 40) || 'Unknown';
  const enabledRaw = cleanBool(raw.enabled);
  const enabled = enabledRaw ?? state.toLowerCase() !== 'disabled';

  const actions = asArray(raw.actions)
    .filter((a): a is Record<string, unknown> => !!a && typeof a === 'object')
    .map((a) => ({
      executable: cleanPath((a as AutomationRawAction).execute),
      workingDirectory: cleanPath((a as AutomationRawAction).workingDirectory),
      scriptPath: cleanPath((a as AutomationRawAction).scriptPath),
    }));
  const primary = actions.find((a) => a.scriptPath) ?? actions.find((a) => a.executable) ?? actions[0];
  const executable = primary?.executable;
  const workingDirectory = primary?.workingDirectory;
  const scriptPath = primary?.scriptPath;

  const triggers = asArray(raw.triggers).flatMap((t) => {
    const parsed = normalizeAutomationTrigger(t);
    return parsed ? [parsed] : [];
  }).slice(0, 16);
  const triggerInfo = summarizeAutomationTriggers(triggers);

  const lastRunAt = cleanTimestamp(raw.lastRunAt);
  const nextRunAt = cleanTimestamp(raw.nextRunAt);
  const lastResultCode = cleanInt(raw.lastResultCode, 0, 0xffffffff);
  const missedRuns = cleanInt(raw.missedRuns, 0, 1_000_000);
  const durationMs = cleanInt(raw.durationMs, 0, 7 * 24 * 60 * 60 * 1000);
  const description = cleanText(raw.description, 1000);
  const resultInfo = interpretAutomationResult(lastResultCode);

  const relevance = classifyAutomationTask({
    taskPath,
    author: cleanText(raw.author, 200),
    native: raw.native === true,
    executable,
    scriptPath,
    workingDirectory,
  });
  const technicalStatus = interpretAutomationTechnicalStatus({ enabled, state, lastRunAt, nextRunAt, lastResultCode });
  const projectName = deriveAutomationProjectName({ executable, scriptPath, workingDirectory }, opts.knownRoots);

  return {
    id: automationTaskId(opts.computerId, taskPath, taskName),
    computerId: opts.computerId,
    computerName: opts.computerName,
    taskName,
    taskPath,
    ...(projectName ? { projectName } : {}),
    ...(description ? { description } : {}),
    enabled,
    state,
    ...(lastRunAt !== undefined ? { lastRunAt } : {}),
    ...(nextRunAt !== undefined ? { nextRunAt } : {}),
    ...(lastResultCode !== undefined ? { lastResultCode } : {}),
    ...(executable ? { executable } : {}),
    ...(workingDirectory ? { workingDirectory } : {}),
    ...(scriptPath ? { scriptPath } : {}),
    ...(triggerInfo.summary ? { triggerSummary: triggerInfo.summary } : {}),
    ...(triggerInfo.scheduleType ? { scheduleType: triggerInfo.scheduleType } : {}),
    ...(triggerInfo.frequency ? { frequency: triggerInfo.frequency } : {}),
    ...(triggers.length ? { triggers } : {}),
    ...(missedRuns !== undefined ? { missedRuns } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    collectedAt: opts.collectedAt,
    online: opts.online ?? true,
    stale: opts.stale ?? false,
    source: 'windows-scheduler',
    technicalStatus,
    businessStatus: 'unknown',
    ...(resultInfo?.name ? { resultCodeName: resultInfo.name } : {}),
    relevance,
    classification: opts.classification ?? 'auto',
  };
}

/** Normaliza a resposta de um coletor (local ou Worker) e descarta tarefas nativas por padrão. */
export function normalizeAutomationPayload(payload: AutomationCollectorPayload, opts: NormalizeAutomationOptions & { includeNative?: boolean }): AutomationTask[] {
  if (!payload || payload.ok === false || !Array.isArray(payload.tasks)) return [];
  const seen = new Set<string>();
  const out: AutomationTask[] = [];
  for (const raw of payload.tasks.slice(0, 600)) {
    if (!raw || typeof raw !== 'object') continue;
    const task = normalizeAutomationTask(raw, opts);
    if (!task || seen.has(task.id)) continue;
    if (task.relevance === 'native' && !opts.includeNative) continue;
    seen.add(task.id);
    out.push(task);
  }
  return out;
}

/** Lista sanitizada de tarefas que falharam na leitura individual (nunca derruba o inventário). */
export function automationFailedTasks(payload: AutomationCollectorPayload | undefined): Array<{ taskName: string; taskPath: string; error?: string }> {
  if (!payload || !Array.isArray(payload.failedTasks)) return [];
  return payload.failedTasks.slice(0, 500).flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const failed = item as AutomationCollectorFailedTask;
    const taskName = cleanText(failed.taskName, 260);
    if (!taskName) return [];
    const taskPath = cleanText(failed.taskPath, 500) || '\\';
    const error = cleanText(failed.error, 240);
    return [{ taskName, taskPath, ...(error ? { error } : {}) }];
  });
}

export function isTaskVisible(task: AutomationTask, classification: AutomationClassification | undefined, includeCandidates = false): boolean {
  const decision = classification ?? task.classification ?? 'auto';
  if (decision === 'hidden') return false;
  if (decision === 'visible') return true;
  if (task.relevance === 'native') return false;
  if (task.relevance === 'candidate') return includeCandidates;
  return true;
}

export function computeAutomationSummary(tasks: readonly AutomationTask[], computers: readonly AutomationComputer[]): AutomationSummary {
  const count = (status: AutomationTechnicalStatus) => tasks.filter((t) => t.technicalStatus === status).length;
  return {
    total: tasks.length,
    running: count('running'),
    scheduled: count('scheduled') + count('ok'),
    error: count('error'),
    disabled: count('disabled'),
    neverRun: count('never-run'),
    unknown: count('unknown'),
    computersTotal: computers.length,
    computersOnline: computers.filter((c) => c.online).length,
    stale: tasks.filter((t) => t.stale).length,
    businessVerified: tasks.filter((t) => t.businessStatus === 'verified-ok').length,
    businessFailed: tasks.filter((t) => t.businessStatus === 'verified-failed').length,
    businessUnknown: tasks.filter((t) => t.businessStatus === 'unknown').length,
    businessExpired: tasks.filter((t) => t.businessStatus === 'evidence-expired').length,
  };
}

const UNVERIFIED_ATTENTION_REASONS = new Set<string>([
  'access-denied',
  'path-not-authorized',
  'error',
  'job-invalid-json',
  'job-invalid-schema',
  'job-timestamp-invalid',
  'job-timestamp-future',
  'job-validation-unavailable',
]);

export function deriveAutomationAttention(tasks: readonly AutomationTask[], computers: readonly AutomationComputer[]): AutomationAttentionItem[] {
  const items: AutomationAttentionItem[] = [];
  for (const task of tasks) {
    if (task.technicalStatus === 'error') {
      items.push({
        kind: 'task-error',
        severity: 'error',
        computerId: task.computerId,
        computerName: task.computerName,
        taskId: task.id,
        taskName: task.taskName,
        ...(task.lastResultCode !== undefined ? { resultCode: task.lastResultCode } : {}),
      });
    }
    if (typeof task.missedRuns === 'number' && task.missedRuns > 0) {
      items.push({
        kind: 'missed-runs',
        severity: 'warning',
        computerId: task.computerId,
        computerName: task.computerName,
        taskId: task.id,
        taskName: task.taskName,
        missedRuns: task.missedRuns,
      });
    }
    if (task.technicalStatus === 'unknown') {
      items.push({
        kind: 'needs-verification',
        severity: 'warning',
        computerId: task.computerId,
        computerName: task.computerName,
        taskId: task.id,
        taskName: task.taskName,
        ...(task.lastResultCode !== undefined ? { resultCode: task.lastResultCode } : {}),
      });
    }
    if (task.stale && task.online) {
      items.push({
        kind: 'stale-data',
        severity: 'info',
        computerId: task.computerId,
        computerName: task.computerName,
        taskId: task.id,
        taskName: task.taskName,
        lastCollectedAt: task.collectedAt,
      });
    }
    const evidenceChecks = task.evidence?.checks ?? [];
    const firstRelevant = task.businessStatus === 'verified-failed'
      ? evidenceChecks.find((check) => check.state === 'failed')
      : task.businessStatus === 'evidence-expired'
        ? evidenceChecks.find((check) => check.state === 'expired')
        : task.businessStatus === 'unknown' && UNVERIFIED_ATTENTION_REASONS.has(task.businessReason ?? '')
          ? evidenceChecks.find((check) => check.state === 'denied' || check.state === 'error')
          : undefined;
    if (task.businessStatus === 'verified-failed') {
      items.push({
        kind: 'business-failed',
        severity: 'error',
        computerId: task.computerId,
        computerName: task.computerName,
        taskId: task.id,
        taskName: task.taskName,
        ...(firstRelevant ? { evidencePath: firstRelevant.path, criterionId: firstRelevant.criterionId, evidenceReason: firstRelevant.reason } : { evidenceReason: task.businessReason }),
        ...(task.evidence?.checkedAt !== undefined ? { verifiedAt: task.evidence.checkedAt } : {}),
      });
    } else if (task.businessStatus === 'evidence-expired') {
      items.push({
        kind: 'business-expired',
        severity: 'warning',
        computerId: task.computerId,
        computerName: task.computerName,
        taskId: task.id,
        taskName: task.taskName,
        ...(firstRelevant ? { evidencePath: firstRelevant.path, criterionId: firstRelevant.criterionId, evidenceReason: firstRelevant.reason } : { evidenceReason: task.businessReason }),
        ...(task.evidence?.checkedAt !== undefined ? { verifiedAt: task.evidence.checkedAt } : {}),
      });
    } else if (task.businessStatus === 'unknown' && UNVERIFIED_ATTENTION_REASONS.has(task.businessReason ?? '')) {
      items.push({
        kind: 'business-unverified',
        severity: 'warning',
        computerId: task.computerId,
        computerName: task.computerName,
        taskId: task.id,
        taskName: task.taskName,
        ...(firstRelevant ? { evidencePath: firstRelevant.path, criterionId: firstRelevant.criterionId, evidenceReason: firstRelevant.reason } : { evidenceReason: task.businessReason }),
        ...(task.evidence?.checkedAt !== undefined ? { verifiedAt: task.evidence.checkedAt } : {}),
      });
    }
  }
  for (const computer of computers) {
    if (!computer.online) {
      items.push({
        kind: 'computer-offline',
        severity: 'warning',
        computerId: computer.id,
        computerName: computer.name,
        ...(computer.lastCollectedAt !== undefined ? { lastCollectedAt: computer.lastCollectedAt } : {}),
      });
    } else if (computer.lastError) {
      items.push({
        kind: 'collection-failed',
        severity: 'error',
        computerId: computer.id,
        computerName: computer.name,
        error: computer.lastError,
        ...(computer.lastCollectedAt !== undefined ? { lastCollectedAt: computer.lastCollectedAt } : {}),
      });
    } else if (computer.stale) {
      items.push({
        kind: 'stale-data',
        severity: 'info',
        computerId: computer.id,
        computerName: computer.name,
        ...(computer.lastCollectedAt !== undefined ? { lastCollectedAt: computer.lastCollectedAt } : {}),
      });
    }
  }
  const order: Record<AutomationAttentionKind, number> = {
    'task-error': 0,
    'business-failed': 1,
    'collection-failed': 2,
    'missed-runs': 3,
    'business-expired': 4,
    'business-unverified': 5,
    'computer-offline': 6,
    'needs-verification': 7,
    'stale-data': 8,
  };
  return items.sort((a, b) => (order[a.kind] - order[b.kind]) || a.computerName.localeCompare(b.computerName) || (a.taskName ?? '').localeCompare(b.taskName ?? ''));
}
