// Evidências locais de resultado de negócio: os critérios só podem ler arquivos dentro de
// diretórios autorizados derivados da própria automação (ou configurados no computador).
// Arquivos genéricos usam somente stat. Exceção estrita: ULTIMO_CICLO.json tem o JSON
// operacional lido após a validação de caminho, com limite de tamanho e sem dados financeiros.
import type { BigIntStats, Stats } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import { sameDevice } from '../fs-identity';
import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path';
import type {
  AutomationEvidenceReason,
  AutomationEvidenceStat,
  AutomationJobCycleEvidence,
} from '../../shared/business-evidence';
import {
  parseJobCycleMarkerText,
  isJobCycleMarkerPath,
  JOB_CYCLE_MARKER_MAX_BYTES,
} from '../../shared/job-cycle-marker';
import { tr } from '../../shared/i18n';

export interface EvidenceTaskPaths {
  workingDirectory?: string;
  scriptPath?: string;
  executable?: string;
}

function cleanPathInput(value: string): string {
  return value.trim().replace(/^"(.*)"$/, '$1');
}

function isUncPath(value: string): boolean {
  return /^[\\/]{2}/.test(value.trim());
}

function normalizeRoot(value: string): string | undefined {
  const input = cleanPathInput(value);
  if (!input || input.length > 1_000 || /[\u0000-\u001f\u007f]/.test(input)) return undefined;
  // Caminhos UNC (\\servidor\compartilhamento) e \\?\ nunca são raízes de evidência.
  if (isUncPath(input)) return undefined;
  try {
    if (!isAbsolute(input)) return undefined;
    let full = resolve(input);
    const parsed = parse(full);
    // Não autoriza a raiz da unidade (C:\) nem a raiz de um compartilhamento UNC.
    const normalizedRoot = parsed.root.endsWith(sep) ? parsed.root : `${parsed.root}${sep}`;
    while (full.length > normalizedRoot.length && full.endsWith(sep)) full = full.slice(0, -1);
    if (full.toLowerCase() === normalizedRoot.toLowerCase().replace(/\\+$/, '')) return undefined;
    if (full.toLowerCase() === parsed.root.toLowerCase()) return undefined;
    if (/^\\\\[^\\]+\\[^\\]+$/.test(full)) return undefined;
    return full;
  } catch {
    return undefined;
  }
}

function isLexicallyInside(root: string, target: string): boolean {
  const base = root.toLowerCase().endsWith(sep) ? root.toLowerCase() : `${root.toLowerCase()}${sep}`;
  return target.toLowerCase().startsWith(base);
}

function relativeComponents(root: string, target: string): string[] | undefined {
  if (!isLexicallyInside(root, target)) return undefined;
  const rest = target.slice(root.length).replace(/^[\\/]+/, '');
  const parts = rest.split(/[\\/]+/).filter(Boolean);
  if (!parts.length || parts.some((part) => part === '.' || part === '..')) return undefined;
  return parts;
}

function isSystemRoot(root: string): boolean {
  const lower = root.replace(/\//g, '\\').toLowerCase();
  return /^[a-z]:\\(windows|program files( \(x86\))?|programdata)(\\|$)/.test(lower);
}

/** Diretórios autorizados para evidências da tarefa (derivados do Agendador + raízes extras do computador). */
export function authorizedEvidenceRoots(task: EvidenceTaskPaths, extraRoots: readonly string[] = []): string[] {
  const derived: string[] = [];
  if (task.workingDirectory) derived.push(task.workingDirectory);
  if (task.scriptPath) {
    try { derived.push(dirname(task.scriptPath)); } catch { /* caminho inválido */ }
  }
  if (task.executable) {
    try { derived.push(dirname(task.executable)); } catch { /* caminho inválido */ }
  }
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (root: string | undefined) => {
    if (!root) return;
    const key = root.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(root);
  };
  for (const root of derived) {
    const normalized = normalizeRoot(root);
    if (!normalized || isSystemRoot(normalized)) continue;
    add(normalized);
  }
  for (const root of extraRoots) {
    const normalized = normalizeRoot(root);
    if (normalized) add(normalized);
  }
  return out;
}

export type EvidencePathResolution =
  | { ok: true; path: string; root: string }
  | { ok: false; error: string };

/** Valida um caminho enviado pelo navegador contra as raízes autorizadas. Caminhos relativos usam a raiz primária. */
export function resolveAuthorizedEvidencePath(input: unknown, task: EvidenceTaskPaths, extraRoots: readonly string[] = []): EvidencePathResolution {
  if (typeof input !== 'string') return { ok: false, error: tr('Informe o caminho do arquivo de evidência.') };
  const raw = cleanPathInput(input);
  if (!raw || raw.length > 1_000 || /[\u0000-\u001f\u007f]/.test(raw)) {
    return { ok: false, error: tr('Caminho de evidência inválido.') };
  }
  if (isUncPath(raw)) return { ok: false, error: tr('Caminhos UNC não são permitidos para evidências.') };
  const roots = authorizedEvidenceRoots(task, extraRoots);
  if (!roots.length) return { ok: false, error: tr('Automação sem diretório autorizado para evidências neste computador.') };
  let full: string;
  try {
    full = isAbsolute(raw) ? resolve(raw) : resolve(roots[0], raw);
  } catch {
    return { ok: false, error: tr('Caminho de evidência inválido.') };
  }
  const lower = full.toLowerCase();
  const root = roots.find((candidate) => {
    const boundary = `${candidate.toLowerCase()}${sep}`;
    return lower.startsWith(boundary);
  });
  if (!root) return { ok: false, error: tr('Caminho fora dos diretórios autorizados desta automação.') };
  return { ok: true, path: full, root };
}

export function evidenceErrorText(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  const text = (code ? `${code}: ${raw}` : raw).replace(/\s+/g, ' ').trim();
  return text.slice(0, 240) || tr('erro desconhecido');
}

function isAccessDenied(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'EACCES' || code === 'EPERM') return true;
  return /access|denied|negad|unauthorized|permission/i.test(evidenceErrorText(error));
}

interface EvidenceFileIdentity {
  dev: string;
  ino: string;
  sizeBytes: number;
  modifiedAt: number;
}

interface LocalEvidenceInspection {
  state: AutomationEvidenceStat['state'];
  reason?: AutomationEvidenceReason;
  exists?: boolean;
  sizeBytes?: number;
  modifiedAt?: number;
  error?: string;
  identity?: EvidenceFileIdentity;
}

function identityFromBigStat(info: BigIntStats): EvidenceFileIdentity {
  return {
    dev: info.dev.toString(),
    ino: info.ino.toString(),
    sizeBytes: Number(info.size),
    modifiedAt: Number(info.mtimeMs),
  };
}

function sameFileIdentity(a: EvidenceFileIdentity | undefined, b: EvidenceFileIdentity | undefined): boolean {
  return !!a && !!b
    && sameDevice(a.dev, b.dev)
    && a.ino === b.ino
    && a.sizeBytes === b.sizeBytes
    && a.modifiedAt === b.modifiedAt;
}

/**
 * Valida a raiz autorizada e todos os seus diretórios ancestrais: nenhum componente do caminho
 * da raiz pode ser link simbólico ou junction (ReparsePoint).
 */
async function inspectAuthorizedRoot(rootNorm: string): Promise<{ ok: true; realRoot: string } | { ok: false; inspection: LocalEvidenceInspection }> {
  const parsed = parse(rootNorm);
  const prefixRoot = parsed.root;
  if (!prefixRoot) return { ok: false, inspection: { state: 'denied', reason: 'path-not-authorized', error: tr('Raiz autorizada inválida.') } };
  const rest = rootNorm.slice(prefixRoot.length).split(/[\\/]+/).filter(Boolean);
  const components = [prefixRoot, ...rest];
  let current = '';
  for (const component of components) {
    current = current ? join(current, component) : component;
    let info: BigIntStats;
    try {
      info = await lstat(current, { bigint: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (isAccessDenied(error)) return { ok: false, inspection: { state: 'denied', reason: 'access-denied', error: evidenceErrorText(error) } };
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        return { ok: false, inspection: { state: 'denied', reason: 'path-not-authorized', error: tr('A raiz autorizada não existe ou não está acessível.') } };
      }
      return { ok: false, inspection: { state: 'error', reason: 'error', error: evidenceErrorText(error) } };
    }
    if (info.isSymbolicLink()) {
      return { ok: false, inspection: { state: 'denied', reason: 'path-not-authorized', error: tr('Links simbólicos e junctions não são permitidos em evidências.') } };
    }
  }
  let realRoot: string;
  try {
    realRoot = await realpath(rootNorm);
    const rootInfo = await stat(realRoot);
    if (!rootInfo.isDirectory()) return { ok: false, inspection: { state: 'denied', reason: 'path-not-authorized', error: tr('A raiz autorizada não é um diretório.') } };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (isAccessDenied(error)) return { ok: false, inspection: { state: 'denied', reason: 'access-denied', error: evidenceErrorText(error) } };
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { ok: false, inspection: { state: 'denied', reason: 'path-not-authorized', error: tr('A raiz autorizada não existe ou não está acessível.') } };
    }
    return { ok: false, inspection: { state: 'error', reason: 'error', error: evidenceErrorText(error) } };
  }
  return { ok: true, realRoot };
}

/**
 * Inspeciona um arquivo local validando a raiz real e cada componente do caminho real:
 * bloqueia UNC, links simbólicos, junctions e redirecionamentos para fora da raiz.
 */
export async function inspectLocalEvidenceFile(path: string, root: string | undefined): Promise<LocalEvidenceInspection> {
  const rootNorm = root ? normalizeRoot(root) : undefined;
  if (!rootNorm) return { state: 'denied', reason: 'path-not-authorized', error: tr('Raiz autorizada inválida.') };
  const raw = cleanPathInput(path);
  if (!raw || raw.length > 1_000 || /[\u0000-\u001f\u007f]/.test(raw)) {
    return { state: 'error', reason: 'error', error: tr('Caminho de evidência inválido.') };
  }
  if (isUncPath(raw)) return { state: 'denied', reason: 'path-not-authorized', error: tr('Caminhos UNC não são permitidos para evidências.') };
  let target: string;
  try {
    if (!isAbsolute(raw)) return { state: 'denied', reason: 'path-not-authorized', error: tr('Caminho de evidência precisa ser absoluto.') };
    target = resolve(raw);
  } catch {
    return { state: 'error', reason: 'error', error: tr('Caminho de evidência inválido.') };
  }
  const components = relativeComponents(rootNorm, target);
  if (!components) return { state: 'denied', reason: 'path-not-authorized', error: tr('Caminho fora dos diretórios autorizados desta automação.') };

  const rootCheck = await inspectAuthorizedRoot(rootNorm);
  if (!rootCheck.ok) return rootCheck.inspection;
  const rootReal = rootCheck.realRoot;

  let current = rootReal;
  let lastInfo: BigIntStats | undefined;
  for (const component of components) {
    current = join(current, component);
    let info: BigIntStats;
    try {
      info = await lstat(current, { bigint: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { state: 'missing', reason: 'missing', exists: false };
      if (isAccessDenied(error)) return { state: 'denied', reason: 'access-denied', error: evidenceErrorText(error) };
      return { state: 'error', reason: 'error', error: evidenceErrorText(error) };
    }
    if (info.isSymbolicLink()) {
      return { state: 'denied', reason: 'path-not-authorized', error: tr('Links simbólicos e junctions não são permitidos em evidências.') };
    }
    let realCurrent: string;
    try {
      realCurrent = await realpath(current);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { state: 'missing', reason: 'missing', exists: false };
      if (isAccessDenied(error)) return { state: 'denied', reason: 'access-denied', error: evidenceErrorText(error) };
      return { state: 'error', reason: 'error', error: evidenceErrorText(error) };
    }
    if (!isLexicallyInside(rootReal, realCurrent)) {
      return { state: 'denied', reason: 'path-not-authorized', error: tr('O caminho real sai do diretório autorizado.') };
    }
    lastInfo = info;
  }
  if (!lastInfo) return { state: 'missing', reason: 'missing', exists: false };
  if (!lastInfo.isFile()) return { state: 'not-file', reason: 'not-file', exists: true };
  const identity = identityFromBigStat(lastInfo);
  return {
    state: 'ok',
    reason: 'ok',
    exists: true,
    sizeBytes: Math.max(0, identity.sizeBytes),
    modifiedAt: identity.modifiedAt,
    identity,
  };
}

type JobMarkerReadResult =
  | { jobCycle: AutomationJobCycleEvidence }
  | { failure: { state: 'missing' | 'denied' | 'error'; reason: AutomationEvidenceReason; error?: string } };

export interface StatLocalEvidenceOptions {
  /** Ponto de injeção para testes de corrida entre a validação do caminho e a abertura. */
  beforeMarkerOpen?: (path: string) => Promise<void> | void;
  /** Ponto de injeção para testes de corrida depois da abertura e antes da releitura do caminho. */
  afterMarkerOpen?: (path: string) => Promise<void> | void;
}

function markerFailureFromError(error: unknown): JobMarkerReadResult {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === 'ENOENT' || code === 'ENOTDIR') {
    return { failure: { state: 'missing', reason: 'missing' } };
  }
  if (isAccessDenied(error)) {
    return { failure: { state: 'denied', reason: 'access-denied', error: evidenceErrorText(error) } };
  }
  return { failure: { state: 'error', reason: 'error', error: evidenceErrorText(error) } };
}

function markerFailureFromInspection(inspection: LocalEvidenceInspection): JobMarkerReadResult {
  if (inspection.state === 'missing') return { failure: { state: 'missing', reason: 'missing' } };
  if (inspection.state === 'denied') {
    return {
      failure: {
        state: 'denied',
        reason: inspection.reason ?? 'access-denied',
        ...(inspection.error ? { error: inspection.error } : {}),
      },
    };
  }
  return {
    failure: {
      state: 'error',
      reason: inspection.reason ?? 'error',
      ...(inspection.error ? { error: inspection.error } : {}),
    },
  };
}

/**
 * Lê o marcador da rotina somente depois da validação de raiz/caminho, com limite rígido de bytes.
 * A identidade do arquivo aberto (dev/ino/tamanho/mtime) é comparada com a validação anterior
 * e o caminho é revalidado depois da abertura, antes de qualquer leitura de conteúdo.
 */
async function readJobCycleMarker(
  path: string,
  root: string | undefined,
  inspection: LocalEvidenceInspection,
  options: StatLocalEvidenceOptions,
): Promise<JobMarkerReadResult> {
  if ((inspection.sizeBytes ?? 0) > JOB_CYCLE_MARKER_MAX_BYTES) {
    return { jobCycle: { outcome: 'invalid', reason: 'too-large' } };
  }
  const expected = inspection.identity;
  if (!expected) {
    return { failure: { state: 'error', reason: 'error', error: tr('Identidade do arquivo validado indisponível.') } };
  }
  await options.beforeMarkerOpen?.(path);
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, 'r');
  } catch (error) {
    return markerFailureFromError(error);
  }
  let text: string;
  try {
    let openedStat: BigIntStats;
    try {
      openedStat = await handle.stat({ bigint: true });
    } catch (error) {
      return markerFailureFromError(error);
    }
    if (!openedStat.isFile()) {
      return {
        failure: {
          state: 'denied',
          reason: 'path-not-authorized',
          error: tr('O arquivo aberto não é um arquivo regular.'),
        },
      };
    }
    const openedIdentity = identityFromBigStat(openedStat);
    if (!sameFileIdentity(expected, openedIdentity)) {
      return {
        failure: {
          state: 'denied',
          reason: 'path-not-authorized',
          error: tr('O arquivo aberto não corresponde ao caminho validado.'),
        },
      };
    }
    if (openedIdentity.sizeBytes > JOB_CYCLE_MARKER_MAX_BYTES) {
      return { jobCycle: { outcome: 'invalid', reason: 'too-large' } };
    }
    await options.afterMarkerOpen?.(path);
    const postInspection = await inspectLocalEvidenceFile(path, root);
    if (postInspection.state !== 'ok') return markerFailureFromInspection(postInspection);
    if (
      !postInspection.identity
      || !sameFileIdentity(expected, postInspection.identity)
      || !sameFileIdentity(openedIdentity, postInspection.identity)
    ) {
      return {
        failure: {
          state: 'denied',
          reason: 'path-not-authorized',
          error: tr('O caminho do marcador mudou durante a leitura.'),
        },
      };
    }
    const buffer = Buffer.alloc(JOB_CYCLE_MARKER_MAX_BYTES + 1);
    const { bytesRead } = await handle.read(buffer, 0, JOB_CYCLE_MARKER_MAX_BYTES + 1, 0);
    if (bytesRead > JOB_CYCLE_MARKER_MAX_BYTES) {
      return { jobCycle: { outcome: 'invalid', reason: 'too-large' } };
    }
    text = buffer.subarray(0, bytesRead).toString('utf8');
  } catch (error) {
    return markerFailureFromError(error);
  } finally {
    await handle.close();
  }
  const parsed = parseJobCycleMarkerText(text);
  if (!parsed.ok) return { jobCycle: { outcome: 'invalid', reason: parsed.reason } };
  return { jobCycle: { outcome: parsed.outcome, marker: parsed.marker } };
}

/**
 * Lê metadados locais (stat). Para o arquivo operacional ULTIMO_CICLO.json, valida também
 * o conteúdo JSON estrito, sempre depois das proteções de raiz/caminho acima.
 */
export async function statLocalEvidence(
  requests: readonly { criterionId: string; path: string; root?: string }[],
  options: StatLocalEvidenceOptions = {},
): Promise<AutomationEvidenceStat[]> {
  return Promise.all(requests.map(async (request): Promise<AutomationEvidenceStat> => {
    const inspection = await inspectLocalEvidenceFile(request.path, request.root);
    const base: AutomationEvidenceStat = {
      criterionId: request.criterionId,
      path: request.path,
      state: inspection.state,
      ...(inspection.reason ? { reason: inspection.reason } : {}),
      ...(inspection.exists !== undefined ? { exists: inspection.exists } : {}),
      ...(inspection.sizeBytes !== undefined ? { sizeBytes: inspection.sizeBytes } : {}),
      ...(inspection.modifiedAt !== undefined ? { modifiedAt: inspection.modifiedAt } : {}),
      ...(inspection.error ? { error: inspection.error } : {}),
    };
    if (inspection.state !== 'ok' || !isJobCycleMarkerPath(request.path)) return base;
    const marker = await readJobCycleMarker(request.path, request.root, inspection, options);
    if ('failure' in marker) {
      const failure = marker.failure;
      return {
        ...base,
        state: failure.state,
        reason: failure.reason,
        ...(failure.state === 'missing' ? { exists: false } : { exists: true }),
        ...(failure.error ? { error: failure.error } : {}),
      };
    }
    return { ...base, jobCycle: marker.jobCycle };
  }));
}
