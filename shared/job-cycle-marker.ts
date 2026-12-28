// Validação estrita do marcador operacional ULTIMO_CICLO.json.
// O marcador contém apenas metadados do ciclo; nunca inclui dados financeiros.
export const JOB_CYCLE_MARKER_SCHEMA = 1;
export const JOB_CYCLE_MARKER_MAX_BYTES = 4_096;
export const JOB_CYCLE_MARKER_FILENAME = 'ultimo_ciclo.json';

export type JobCycleMarkerOutcome = 'success' | 'failed' | 'postponed' | 'blocked' | 'dry-run';

export type JobCycleMarkerInvalidReason =
  | 'too-large'
  | 'job-invalid-json'
  | 'job-invalid-schema'
  | 'job-timestamp-invalid';

export interface JobCycleMarkerSummary {
  schema: 1;
  timestamp: string;
  timestampMs: number;
  execucao: string;
  status: string;
  sucesso: boolean;
  codigo: number;
  dry_run: boolean;
  etapa?: string;
  data_inicial?: string;
  data_final?: string;
  checkpoint?: string;
  mensagem?: string;
  falhas_consecutivas?: number;
  duracao_segundos?: number | null;
}

export type JobCycleMarkerParseResult =
  | { ok: true; marker: JobCycleMarkerSummary; outcome: JobCycleMarkerOutcome }
  | { ok: false; reason: JobCycleMarkerInvalidReason };

const KNOWN_KEYS = new Set([
  'schema',
  'timestamp',
  'execucao',
  'data_inicial',
  'data_final',
  'status',
  'sucesso',
  'codigo',
  'etapa',
  'mensagem',
  'checkpoint',
  'falhas_consecutivas',
  'duracao_segundos',
  'dry_run',
]);

const STATUS_PATTERN = /^(SUCESSO|SUCESSO_COM_ALERTA|SUCESSO_COM_ADIAMENTO|ERRO[A-Z0-9_]*|FALHA[A-Z0-9_]*|ADIAD[A-Z0-9_]*|ADIAMENTO[A-Z0-9_]*|BLOQ[A-Z0-9_]*|POSTERG[A-Z0-9_]*)$/;
const EXECUCAO_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export function isJobCycleMarkerPath(pathValue: string): boolean {
  const base = pathValue.replace(/[\\/]+$/, '').split(/[\\/]/).pop()?.toLowerCase();
  return base === JOB_CYCLE_MARKER_FILENAME;
}

export function parseJobIsoTimestamp(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const millis = Number((match[7] ?? '').padEnd(3, '0') || '0');
  if (year < 2000 || year > 2100 || month < 1 || month > 12) return undefined;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth || hour > 23 || minute > 59 || second > 59) return undefined;
  let offsetMinutes = 0;
  if (match[8] !== 'Z') {
    const offsetHour = Number(match[10]);
    const offsetMinute = Number(match[11]);
    if (offsetHour > 14 || offsetMinute > 59) return undefined;
    offsetMinutes = (match[9] === '-' ? -1 : 1) * (offsetHour * 60 + offsetMinute);
  }
  const ms = Date.UTC(year, month - 1, day, hour, minute, second, millis) - offsetMinutes * 60_000;
  return Number.isFinite(ms) ? ms : undefined;
}

function cleanOptionalText(value: unknown, max: number): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (text.length > max) return null;
  return text;
}

function cleanOptionalDate(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  // O produtor ROTINA grava string vazia em campos opcionais de ciclos que falham antes da coleta.
  if (value === '') return undefined;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 2000 || year > 2100 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return value;
}

export function parseJobCycleMarkerText(text: string): JobCycleMarkerParseResult {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, reason: 'job-invalid-json' };
  if (new TextEncoder().encode(text).length > JOB_CYCLE_MARKER_MAX_BYTES) return { ok: false, reason: 'too-large' };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'job-invalid-json' };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'job-invalid-schema' };
  const value = raw as Record<string, unknown>;
  if (Object.keys(value).some((key) => !KNOWN_KEYS.has(key))) return { ok: false, reason: 'job-invalid-schema' };
  if (value.schema !== JOB_CYCLE_MARKER_SCHEMA) return { ok: false, reason: 'job-invalid-schema' };

  const timestampMs = parseJobIsoTimestamp(value.timestamp);
  if (timestampMs === undefined) return { ok: false, reason: 'job-timestamp-invalid' };
  const timestamp = value.timestamp as string;

  if (typeof value.execucao !== 'string' || !EXECUCAO_PATTERN.test(value.execucao)) {
    return { ok: false, reason: 'job-invalid-schema' };
  }
  if (typeof value.status !== 'string' || !STATUS_PATTERN.test(value.status)) {
    return { ok: false, reason: 'job-invalid-schema' };
  }
  if (typeof value.sucesso !== 'boolean') return { ok: false, reason: 'job-invalid-schema' };
  if (typeof value.dry_run !== 'boolean') return { ok: false, reason: 'job-invalid-schema' };
  if (typeof value.codigo !== 'number' || !Number.isInteger(value.codigo) || value.codigo < 0 || value.codigo > 255) {
    return { ok: false, reason: 'job-invalid-schema' };
  }

  const status = value.status;
  const successPrefix = status.startsWith('SUCESSO');
  if (successPrefix && value.codigo !== 0) return { ok: false, reason: 'job-invalid-schema' };
  const expectedSucesso = value.codigo === 0 && successPrefix;
  if (value.sucesso !== expectedSucesso) return { ok: false, reason: 'job-invalid-schema' };

  const etapa = cleanOptionalText(value.etapa, 120);
  if (etapa === null) return { ok: false, reason: 'job-invalid-schema' };
  const mensagem = cleanOptionalText(value.mensagem, 500);
  if (mensagem === null) return { ok: false, reason: 'job-invalid-schema' };
  const dataInicial = cleanOptionalDate(value.data_inicial);
  if (dataInicial === null) return { ok: false, reason: 'job-invalid-schema' };
  const dataFinal = cleanOptionalDate(value.data_final);
  if (dataFinal === null) return { ok: false, reason: 'job-invalid-schema' };
  const checkpoint = cleanOptionalDate(value.checkpoint);
  if (checkpoint === null) return { ok: false, reason: 'job-invalid-schema' };
  let falhasConsecutivas: number | undefined;
  if (value.falhas_consecutivas !== undefined) {
    if (
      typeof value.falhas_consecutivas !== 'number'
      || !Number.isInteger(value.falhas_consecutivas)
      || value.falhas_consecutivas < 0
      || value.falhas_consecutivas > 1_000_000
    ) {
      return { ok: false, reason: 'job-invalid-schema' };
    }
    falhasConsecutivas = value.falhas_consecutivas;
  }
  let duracaoSegundos: number | null | undefined;
  if (value.duracao_segundos !== undefined) {
    if (value.duracao_segundos === null) {
      duracaoSegundos = null;
    } else if (
      typeof value.duracao_segundos !== 'number'
      || !Number.isFinite(value.duracao_segundos)
      || value.duracao_segundos < 0
      || value.duracao_segundos > 7 * 24 * 60 * 60
    ) {
      return { ok: false, reason: 'job-invalid-schema' };
    } else {
      duracaoSegundos = value.duracao_segundos;
    }
  }

  let outcome: JobCycleMarkerOutcome;
  if (value.dry_run) {
    outcome = 'dry-run';
  } else if (status === 'SUCESSO_COM_ADIAMENTO') {
    outcome = 'postponed';
  } else if (status.startsWith('ADIAD') || status.startsWith('ADIAMENTO') || status.startsWith('POSTERG')) {
    outcome = status.includes('CONCORRENCIA') || status.includes('LOCK') || etapa === 'LOCK' ? 'blocked' : 'postponed';
  } else if (status.startsWith('BLOQ') || status.includes('LOCK') || etapa === 'LOCK') {
    outcome = 'blocked';
  } else if (status === 'SUCESSO' || status === 'SUCESSO_COM_ALERTA') {
    outcome = 'success';
  } else {
    outcome = 'failed';
  }

  const marker: JobCycleMarkerSummary = {
    schema: 1,
    timestamp,
    timestampMs,
    execucao: value.execucao,
    status,
    sucesso: value.sucesso,
    codigo: value.codigo,
    dry_run: value.dry_run,
    ...(etapa !== undefined ? { etapa } : {}),
    ...(dataInicial !== undefined ? { data_inicial: dataInicial } : {}),
    ...(dataFinal !== undefined ? { data_final: dataFinal } : {}),
    ...(checkpoint !== undefined ? { checkpoint } : {}),
    ...(mensagem !== undefined ? { mensagem } : {}),
    ...(falhasConsecutivas !== undefined ? { falhas_consecutivas: falhasConsecutivas } : {}),
    ...(duracaoSegundos !== undefined ? { duracao_segundos: duracaoSegundos } : {}),
  };
  return { ok: true, marker, outcome };
}
