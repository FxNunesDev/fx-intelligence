// Escopo autorizado do conhecimento: allowlist de prefixos, negações e validação de caminhos.
// Regras: só caminhos relativos dentro da raiz; nada de '..', absolutos, UNC, symlinks ou pastas restritas.
import { readFileSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';

export type ScopeErrorReason = 'scopes_missing' | 'scopes_invalid';

export class ScopeConfigError extends Error {
  constructor(
    readonly reason: ScopeErrorReason,
    message?: string,
  ) {
    super(message ?? reason);
    this.name = 'ScopeConfigError';
  }
}

export interface KnowledgeScopeRule {
  /** Prefixo relativo ao cofre, normalizado com '/'; '.' representa a raiz inteira. */
  path: string;
  project?: string;
  computer?: string;
  aliases: string[];
  /** Só true quando o escopo autoriza explicitamente injetar notas no prompt dos diretores. */
  allowPromptInjection: boolean;
  allowedDestinations: string[];
}

export interface LoadedScopeConfig {
  scopes: KnowledgeScopeRule[];
  deniedPaths: string[];
  deniedSegments: string[];
  maxFileBytes: number;
  maxResults: number;
}

export interface KnowledgeScopeInput {
  scopes: Array<{ path: string; project?: string; computer?: string; aliases?: string[]; allowPromptInjection?: boolean; allowedDestinations?: string[] }>;
  deniedPaths?: string[];
  deniedSegments?: string[];
  maxFileBytes?: number;
  maxResults?: number;
}

export const DEFAULT_MAX_FILE_BYTES = 512 * 1024;
export const DEFAULT_MAX_RESULTS = 10;
const MIN_FILE_BYTES = 1024;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_RESULTS = 50;

/** Pastas/arquivos ocultos e metadados que nunca entram no índice. */
export const DEFAULT_DENIED_SEGMENTS = ['.git', '.obsidian', '_state', '_system', '_templates', 'node_modules'];
/** Massas de teste/históricas conhecidas do cofre; podem ser ampliadas no arquivo de escopo. */
export const DEFAULT_DENIED_PATHS = ['Privado'];

/** Normaliza um caminho relativo de escopo; rejeita absolutos, UNC, '..' e NUL. */
export function normalizeRelPath(value: string): string {
  const raw = value.trim().replace(/\\/g, '/');
  if (!raw) return '.';
  if (raw.includes('\0')) throw new ScopeConfigError('scopes_invalid', 'caractere inválido no escopo');
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) {
    throw new ScopeConfigError('scopes_invalid', 'caminho de escopo precisa ser relativo');
  }
  const parts: string[] = [];
  for (const part of raw.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') throw new ScopeConfigError('scopes_invalid', 'caminho de escopo não pode subir de pasta');
    parts.push(part);
  }
  return parts.length ? parts.join('/') : '.';
}

function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim().slice(0, max);
  return text || undefined;
}

function cleanList(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new ScopeConfigError('scopes_invalid', 'lista inválida no escopo');
  return value.map((item) => {
    if (typeof item !== 'string') throw new ScopeConfigError('scopes_invalid', 'item inválido no escopo');
    return item.trim();
  }).filter(Boolean);
}

function boundedInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : Number.NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/** Valida o objeto JSON de escopo (já parseado) e aplica os padrões de negação. */
export function parseScopeConfig(raw: unknown): LoadedScopeConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ScopeConfigError('scopes_invalid', 'escopo inválido');
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.scopes) || obj.scopes.length === 0) throw new ScopeConfigError('scopes_missing', 'nenhum escopo autorizado');
  const scopes: KnowledgeScopeRule[] = obj.scopes.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new ScopeConfigError('scopes_invalid', 'regra de escopo inválida');
    const rule = item as Record<string, unknown>;
    if (typeof rule.path !== 'string') throw new ScopeConfigError('scopes_invalid', 'regra sem caminho');
    if (rule.allowPromptInjection !== undefined && typeof rule.allowPromptInjection !== 'boolean') {
      throw new ScopeConfigError('scopes_invalid', 'allowPromptInjection precisa ser booleano');
    }
    const aliases = cleanList(rule.aliases) ?? [];
    const project = cleanText(rule.project, 200);
    const computer = cleanText(rule.computer, 120);
    return {
      path: normalizeRelPath(rule.path),
      ...(project ? { project } : {}),
      ...(computer ? { computer } : {}),
      aliases,
      allowedDestinations: (cleanList(rule.allowedDestinations) ?? []).filter(d => /^[a-z0-9_.-]+:[a-z0-9_.-]+:[a-z0-9_.:/-]+$/i.test(d)).map(d => d.toLowerCase()),
      // Desligado por padrão: só injeta no prompt com autorização explícita no escopo.
      allowPromptInjection: rule.allowPromptInjection === true,
    };
  });
  const extraDenied = cleanList(obj.deniedPaths) ?? [];
  const extraSegments = cleanList(obj.deniedSegments) ?? [];
  const deniedPaths = [...new Set([...DEFAULT_DENIED_PATHS, ...extraDenied].map((item) => normalizeRelPath(item).toLowerCase()))];
  const deniedSegments = [...new Set([...DEFAULT_DENIED_SEGMENTS, ...extraSegments].map((item) => item.toLowerCase()))];
  return {
    scopes,
    deniedPaths,
    deniedSegments,
    maxFileBytes: boundedInt(obj.maxFileBytes, DEFAULT_MAX_FILE_BYTES, MIN_FILE_BYTES, MAX_FILE_BYTES),
    maxResults: boundedInt(obj.maxResults, DEFAULT_MAX_RESULTS, 1, MAX_RESULTS),
  };
}

export function loadScopeConfigFile(file: string): LoadedScopeConfig {
  let raw: string;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new ScopeConfigError(code === 'ENOENT' ? 'scopes_missing' : 'scopes_invalid', 'arquivo de escopo indisponível');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch {
    throw new ScopeConfigError('scopes_invalid', 'JSON de escopo inválido');
  }
  return parseScopeConfig(parsed);
}

export interface AllowedTraversalDirs {
  /** Escopo '.' autoriza toda a raiz (ainda sujeito a negações no walk). */
  unrestricted: boolean;
  /** Diretórios ancestrais necessários para alcançar cada prefixo autorizado. */
  ancestors: Set<string>;
  /** Prefixos autorizados (minúsculos); seus descendentes também são permitidos. */
  prefixes: string[];
}

/**
 * Diretórios que a varredura pode visitar: a raiz (implícita), os ancestrais necessários e
 * qualquer descendente de um prefixo autorizado. Irmãs fora do escopo continuam bloqueadas.
 */
export function buildAllowedTraversalDirs(scopes: KnowledgeScopeRule[]): AllowedTraversalDirs {
  const ancestors = new Set<string>();
  const prefixes: string[] = [];
  let unrestricted = false;
  for (const scope of scopes) {
    if (scope.path === '.') {
      unrestricted = true;
      continue;
    }
    prefixes.push(scope.path.toLowerCase());
    const parts = scope.path.split('/').filter(Boolean);
    let prefix = '';
    for (let i = 0; i < parts.length - 1; i++) {
      prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
      ancestors.add(prefix.toLowerCase());
    }
  }
  return { unrestricted, ancestors, prefixes };
}

/** Pode listar este diretório relativo? Ancestral necessário ou dentro de um prefixo autorizado. */
export function isAllowedTraversalDir(relDir: string, allowed: AllowedTraversalDirs): boolean {
  if (allowed.unrestricted) return true;
  const rel = relDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase();
  if (!rel) return true;
  if (allowed.ancestors.has(rel)) return true;
  return allowed.prefixes.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`));
}

export function resolveScope(relPath: string, scopes: KnowledgeScopeRule[]): KnowledgeScopeRule | undefined {
  const rel = relPath.replace(/\\/g, '/').toLowerCase();
  let best: KnowledgeScopeRule | undefined;
  for (const scope of scopes) {
    const prefix = scope.path.toLowerCase();
    const match = prefix === '.' || rel === prefix || rel.startsWith(`${prefix}/`);
    if (!match) continue;
    if (!best || scope.path.length > best.path.length) best = scope;
  }
  return best;
}

export function isDeniedPath(relPath: string, config: Pick<LoadedScopeConfig, 'deniedPaths' | 'deniedSegments'>): boolean {
  const rel = relPath.replace(/\\/g, '/').toLowerCase();
  const segments = rel.split('/').filter(Boolean);
  if (segments.some((segment) => segment.startsWith('.') || config.deniedSegments.includes(segment))) return true;
  return config.deniedPaths.some((denied) => denied !== '.' && (rel === denied || rel.startsWith(`${denied}/`)));
}

/** Caminho real está dentro da raiz real? (Não aceita a própria raiz.) */
export function isInsideRoot(rootReal: string, targetReal: string): boolean {
  const rel = relative(rootReal, targetReal);
  return !!rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
