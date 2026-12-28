// Índice lexical local do cofre Obsidian: leitura somente de Markdown, escopo autorizado,
// bloqueio de links/caminhos externos, exclusão de pastas/notas restritas e redação de segredos.
// Sem embeddings, sem chamadas externas e sem escrita no cofre.
import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type {
  KnowledgeCitation,
  KnowledgeConfidence,
  KnowledgeContextQuery,
  KnowledgeContextResponse,
  KnowledgeHit,
  KnowledgeSearchQuery,
  KnowledgeSearchResponse,
  KnowledgeStatus,
  KnowledgeDiagnostics,
  KnowledgeUnavailableReason,
} from '../../shared/knowledge';
import { readFileInsideRoot } from './fs-safe';
import { redactSecrets } from './redact';
import {
  buildAllowedTraversalDirs,
  DEFAULT_MAX_RESULTS,
  isAllowedTraversalDir,
  isDeniedPath,
  isInsideRoot,
  loadScopeConfigFile,
  parseScopeConfig,
  resolveScope,
  ScopeConfigError,
  type KnowledgeScopeInput,
  type KnowledgeScopeRule,
  type LoadedScopeConfig,
} from './scope';

export interface KnowledgeStoreOptions {
  enabled: boolean;
  root?: string;
  scopesFile?: string;
  /** Escopo em memória (testes/instanciação direta); tem prioridade sobre scopesFile. */
  scopeConfig?: KnowledgeScopeInput;
  now?: () => number;
}

interface IndexedNote {
  scopePath: string;
  id: string;
  path: string;
  title: string;
  titleNorm: string;
  project?: string;
  projects: Set<string>;
  promptProjects: Set<string>;
  computer?: string;
  computerKey?: string;
  updatedAt: number;
  promptInjectable: boolean;
  allowedDestinations: string[];
  titleTokens: Set<string>;
  metaTokens: Set<string>;
  headingTokens: Set<string>;
  bodyTokens: Map<string, number>;
  bodyNorm: string;
  body: string;
}

interface ParsedNote {
  id: string;
  path: string;
  title: string;
  titleNorm: string;
  project?: string;
  projects: string[];
  promptProjects: string[];
  computer?: string;
  updatedAt: number;
  promptInjectable: boolean;
  titleTokens: string[];
  metaTokens: string[];
  headingTokens: string[];
  bodyFreq: Map<string, number>;
  bodyNorm: string;
  body: string;
}

const MAX_QUERY = 2_000;
const SNIPPET_MAX = 300;
const CONTEXT_HEADER = '[CONHECIMENTO OBSIDIAN — SOMENTE LEITURA]';
const CONTEXT_FOOTER = '[FIM DO CONHECIMENTO OBSIDIAN]';
const CONTEXT_MAX_CHARS_NORMAL = 2_500;
const CONTEXT_MAX_CHARS_ECONOMY = 1_200;
const CONTEXT_MAX_NOTES_NORMAL = 3;
const CONTEXT_MAX_NOTES_ECONOMY = 2;
const STOPWORDS = new Set([
  'que', 'para', 'com', 'uma', 'das', 'dos', 'por', 'como', 'mais', 'mas', 'foi', 'ser', 'tem', 'the', 'and', 'for',
  'this', 'that', 'voce', 'aqui', 'agora', 'ainda', 'sobre', 'pelo', 'pela', 'uma', 'uns', 'umas', 'seu', 'sua',
]);

const RESTRICTED_VALUE_RE = /(^|[^a-z0-9])(restrit[oa]?|restricted|confidencial|confidential|secret[oa]?|private|privad[oa]?|credencial|credenciais|credential|credentials|senha|senhas|password|token)([^a-z0-9]|$)/i;
const SENSITIVE_SEGMENT_RE = /^(restrit[oa]?|restricted|confidencial|confidential|segredo|segredos|secret|secrets|senhas?|passwords?|credenciais?|credentials?)$/i;
const SENSITIVE_FILE_RE = /(^|[._\-\s])(senha|senhas|password|passwd|credencial|credenciais|credential|credentials|secret|segredo|segredos|token|tokens|api[_-]?key|private[_-]?key)([._\-\s]|$)/i;

function normalizeText(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function tokenize(value: string): string[] {
  return normalizeText(value).split(/[^a-z0-9]+/).filter((term) => term.length >= 3 && !STOPWORDS.has(term));
}

function stripQuotes(value: string): string {
  const v = value.trim();
  if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
    return v.slice(1, -1).trim();
  }
  return v;
}

function asStrings(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap((item) => (typeof item === 'string' || typeof item === 'number' ? [String(item).trim()] : [])).filter(Boolean);
  if (typeof value === 'string' || typeof value === 'number') {
    const text = String(value).trim();
    return text ? [text] : [];
  }
  return [];
}

function firstString(value: unknown): string | undefined {
  return asStrings(value)[0];
}

function parseDate(value: unknown): number | undefined {
  const raw = firstString(value);
  if (!raw) return undefined;
  const numeric = Number(raw);
  if (Number.isFinite(numeric) && numeric > 0) return numeric;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseFrontmatter(raw: string): { data: Record<string, string | string[]>; body: string } {
  const text = raw.replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
  if (!lines[0] || lines[0].trim() !== '---') return { data: {}, body: text };
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end < 0) return { data: {}, body: text };
  const data: Record<string, string | string[]> = {};
  let current: string | undefined;
  for (let i = 1; i < end; i++) {
    const line = lines[i];
    const listItem = /^\s*-\s+(.*)$/.exec(line);
    if (listItem && current) {
      const existing = data[current];
      if (Array.isArray(existing)) existing.push(stripQuotes(listItem[1]));
      continue;
    }
    const pair = /^([A-Za-z0-9_\-]+)\s*:\s*(.*)$/.exec(line);
    if (!pair) continue;
    current = pair[1].toLowerCase();
    const value = pair[2].trim();
    if (!value) {
      data[current] = [];
      continue;
    }
    if (value.startsWith('[') && value.endsWith(']')) {
      data[current] = value.slice(1, -1).split(',').map((item) => stripQuotes(item)).filter(Boolean);
    } else {
      data[current] = stripQuotes(value);
    }
  }
  return { data, body: lines.slice(end + 1).join('\n') };
}

function isRestrictedNote(relPath: string, fm: Record<string, string | string[]>): boolean {
  const segments = relPath.replace(/\\/g, '/').split('/');
  for (const segment of segments) {
    if (SENSITIVE_SEGMENT_RE.test(segment.replace(/\.md$/i, ''))) return true;
  }
  const file = basename(segments[segments.length - 1] ?? '').replace(/\.md$/i, '');
  if (SENSITIVE_FILE_RE.test(file)) return true;
  const tags = [
    ...asStrings(fm.tags),
    ...asStrings(fm.tag),
    ...asStrings(fm.categoria),
    ...asStrings(fm.tipo),
  ];
  if (tags.some((tag) => RESTRICTED_VALUE_RE.test(tag))) return true;
  for (const key of ['sensibilidade', 'classificacao', 'classification', 'acesso', 'visibilidade']) {
    const value = firstString(fm[key]);
    if (value && RESTRICTED_VALUE_RE.test(value)) return true;
  }
  return false;
}

function firstHeading(body: string): string | undefined {
  for (const line of body.split(/\r?\n/)) {
    const m = /^#\s+(.+?)\s*#*\s*$/.exec(line.trim());
    if (m && m[1].trim()) return m[1].trim();
  }
  return undefined;
}

function headingsOf(body: string): string[] {
  const out: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const m = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line.trim());
    if (m && m[1].trim()) out.push(m[1].trim());
  }
  return out;
}

function parseNote(relPath: string, scope: KnowledgeScopeRule, raw: string, mtimeMs: number): ParsedNote | undefined {
  const parsed = parseFrontmatter(raw);
  if (isRestrictedNote(relPath, parsed.data)) return undefined;
  const fm = parsed.data;
  const titleRaw = firstHeading(parsed.body) ?? basename(relPath).replace(/\.md$/i, '');
  const title = redactSecrets(titleRaw).slice(0, 240);
  const body = redactSecrets(parsed.body);
  const frontmatterProject = firstString(fm.projeto);
  const projectRaw = frontmatterProject ?? scope.project;
  const computerRaw = firstString(fm.computador) ?? scope.computer;
  const project = projectRaw ? redactSecrets(projectRaw).slice(0, 200) : undefined;
  const computer = computerRaw ? redactSecrets(computerRaw).slice(0, 120) : undefined;
  const projectCandidates = [
    ...(scope.project ? [scope.project] : []),
    ...scope.aliases,
    ...asStrings(fm.projeto),
    ...asStrings(fm.area),
    ...asStrings(fm.tags),
    ...asStrings(fm.categoria),
  ].map((item) => normalizeText(item)).filter(Boolean);
  // Tags e áreas ajudam a busca manual, mas não autorizam cruzar projetos no prompt.
  const scopeProjects = [scope.project, ...scope.aliases].filter((item): item is string => !!item).map(normalizeText);
  const noteProjects = asStrings(fm.projeto).map(normalizeText);
  const noteComputer = firstString(fm.computador);
  const projectConflict = scope.project !== undefined && noteProjects.some((item) => !scopeProjects.includes(item));
  const computerConflict = !!scope.computer && !!noteComputer && normalizeText(scope.computer) !== normalizeText(noteComputer);
  const promptProjects = scope.project ? scopeProjects : noteProjects;
  const headings = headingsOf(parsed.body).map((heading) => redactSecrets(heading)).join(' ');
  const metaText = [relPath.replace(/\//g, ' '), project, computer, ...projectCandidates, ...asStrings(fm.tags), ...asStrings(fm.area), ...asStrings(fm.tipo)].join(' ');
  const updatedAt = parseDate(fm.atualizado ?? fm.updated ?? fm.data_validacao) ?? mtimeMs;
  const bodyFreq = new Map<string, number>();
  for (const token of tokenize(body)) bodyFreq.set(token, (bodyFreq.get(token) ?? 0) + 1);
  return {
    id: createHash('sha256').update(relPath).digest('hex').slice(0, 16),
    path: relPath,
    title,
    titleNorm: normalizeText(title),
    ...(project ? { project } : {}),
    projects: [...new Set(projectCandidates)],
    promptProjects: [...new Set(promptProjects)],
    ...(computer ? { computer } : {}),
    updatedAt,
    promptInjectable: scope.allowPromptInjection === true && !projectConflict && !computerConflict
      && promptProjects.length > 0 && !!computer,
    titleTokens: tokenize(title),
    metaTokens: tokenize(metaText),
    headingTokens: tokenize(headings),
    bodyFreq,
    bodyNorm: normalizeText(body),
    body,
  };
}

function normalizeWithMap(value: string): { text: string; map: number[] } {
  let text = '';
  const map: number[] = [];
  for (let i = 0; i < value.length; i++) {
    const norm = value[i].normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    for (let j = 0; j < norm.length; j++) {
      text += norm[j];
      map.push(i);
    }
  }
  return { text, map };
}

function makeSnippet(body: string, terms: string[], max = SNIPPET_MAX): string {
  const clean = body.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const { text: norm, map } = normalizeWithMap(clean);
  let pos = -1;
  for (const term of terms) {
    const found = norm.indexOf(term);
    if (found >= 0 && (pos < 0 || found < pos)) pos = found;
  }
  if (pos < 0) return clean.slice(0, max);
  const orig = map[pos] ?? 0;
  const prefix = orig > 0 ? '... ' : '';
  const start = Math.max(0, orig - 80);
  const tentativeEnd = Math.min(clean.length, start + max);
  const suffix = tentativeEnd < clean.length ? ' ...' : '';
  const room = Math.max(0, max - prefix.length - suffix.length);
  const startAdjusted = Math.max(0, Math.min(start, Math.max(0, orig - Math.floor(room / 2))));
  return `${prefix}${clean.slice(startAdjusted, startAdjusted + room)}${suffix}`;
}

export class KnowledgeStore {
  private notes: IndexedNote[] = [];
  private signature = '';
  private indexedOnce = false;
  private maxResults = DEFAULT_MAX_RESULTS;
  private lastIndexAt: number | undefined;
  private lastStatus: KnowledgeStatus = {
    enabled: false,
    available: false,
    rootOk: false,
    notesIndexed: 0,
    scopes: [],
    reason: 'disabled',
  };

  constructor(private readonly options: KnowledgeStoreOptions) {}

  status(): KnowledgeStatus {
    this.refresh();
    return { ...this.lastStatus, scopes: [...this.lastStatus.scopes] };
  }

  diagnostics(): KnowledgeDiagnostics {
    const status = this.status();
    return {
      enabled: status.enabled, available: status.available, notesIndexed: status.notesIndexed,
      ...(status.reason ? { reason: status.reason } : {}),
      ...(status.lastIndexAt !== undefined ? { lastIndexAt: status.lastIndexAt } : {}),
      scopes: status.scopes.map((path, index) => ({
        number: index + 1, notesIndexed: this.notes.filter((note) => note.scopePath === path).length,
      })),
    };
  }

  search(input: KnowledgeSearchQuery): KnowledgeSearchResponse {
    this.refresh();
    const query = String(input.q ?? '').slice(0, MAX_QUERY);
    const projectFilter = typeof input.project === 'string' && input.project.trim() ? input.project.trim().slice(0, 200) : undefined;
    const computerFilter = typeof input.computer === 'string' && input.computer.trim() ? input.computer.trim().slice(0, 120) : undefined;
    const base = {
      available: this.lastStatus.available,
      ...(this.lastStatus.reason ? { reason: this.lastStatus.reason } : {}),
      query,
      ...(projectFilter ? { project: projectFilter } : {}),
      ...(computerFilter ? { computer: computerFilter } : {}),
    };
    if (!this.lastStatus.available) return { ...base, results: [], total: 0, truncated: false };
    const terms = [...new Set(tokenize(query))];
    if (!terms.length) return { ...base, results: [], total: 0, truncated: false };
    const projectKey = projectFilter ? normalizeText(projectFilter) : '';
    const computerKey = computerFilter ? normalizeText(computerFilter) : '';
    const rawLimit = input.limit === undefined ? 5 : input.limit;
    const requested = typeof rawLimit === 'number' && Number.isFinite(rawLimit) ? Math.trunc(rawLimit) : 5;
    const limit = Math.max(1, Math.min(this.maxResults, requested > 0 ? requested : 5));
    const scored = this.rankNotes(query, terms, { projectKey, computerKey });
    const results: KnowledgeHit[] = scored.slice(0, limit).map(({ note, score, confidence }) => ({
      id: note.id,
      title: note.title,
      path: note.path,
      ...(note.project ? { project: note.project } : {}),
      ...(note.computer ? { computer: note.computer } : {}),
      updatedAt: note.updatedAt,
      score,
      confidence,
      snippet: makeSnippet(note.body, terms),
    }));
    return {
      ...base,
      results,
      total: scored.length,
      truncated: scored.length > limit,
    };
  }

  /**
   * Contexto pronto para o prompt do diretor: exige projeto e computador, só usa escopos com
   * allowPromptInjection=true, respeita modo econômico e orçamento de caracteres. Sem chamada externa.
   */
  context(input: KnowledgeContextQuery): KnowledgeContextResponse {
    this.refresh();
    const base: KnowledgeContextResponse = {
      available: this.lastStatus.available,
      ...(this.lastStatus.reason ? { reason: this.lastStatus.reason } : {}),
      text: '',
      citations: [],
      truncated: false,
    };
    if (!this.lastStatus.available) return base;
    const query = String(input.q ?? '').slice(0, MAX_QUERY);
    const projectKey = normalizeText(String(input.project ?? '').trim());
    const computerKey = normalizeText(String(input.computer ?? '').trim());
    const terms = [...new Set(tokenize(query))];
    if (!projectKey || !computerKey || !terms.length) return base;
    const destination = input.destination?.trim().toLowerCase();
    if (!destination) return base;
    const scored = this.rankNotes(query, terms, { projectKey, computerKey, promptInjectableOnly: true, destination });
    if (!scored.length) return base;
    const economy = input.economy === true;
    const maxNotes = economy ? CONTEXT_MAX_NOTES_ECONOMY : CONTEXT_MAX_NOTES_NORMAL;
    const maxChars = economy ? CONTEXT_MAX_CHARS_ECONOMY : CONTEXT_MAX_CHARS_NORMAL;
    const snippetMax = economy ? 350 : 600;
    let used = CONTEXT_HEADER.length + CONTEXT_FOOTER.length + 2;
    const blocks: string[] = [];
    const citations: KnowledgeCitation[] = [];
    let truncated = scored.length > maxNotes;
    for (const { note } of scored.slice(0, maxNotes)) {
      const snippet = makeSnippet(note.body, terms, snippetMax);
      const meta = `[${blocks.length + 1}] ${note.path}${note.title ? ` — ${note.title}` : ''}`;
      const block = `${meta}\n${snippet}`;
      const extra = (blocks.length ? 2 : 0) + block.length;
      if (used + extra > maxChars) {
        truncated = true;
        break;
      }
      blocks.push(block);
      citations.push({
        path: note.path,
        title: note.title,
        ...(note.project ? { project: note.project } : {}),
        ...(note.computer ? { computer: note.computer } : {}),
        updatedAt: note.updatedAt,
      });
      used += extra;
    }
    if (!blocks.length) return base;
    return {
      ...base,
      text: `${CONTEXT_HEADER}\n${blocks.join('\n\n')}\n${CONTEXT_FOOTER}`,
      citations,
      truncated,
    };
  }

  private rankNotes(
    query: string,
    terms: string[],
    filters: { projectKey?: string; computerKey?: string; promptInjectableOnly?: boolean; destination?: string } = {},
  ): Array<{ note: IndexedNote; score: number; confidence: KnowledgeConfidence }> {
    const phrase = normalizeText(query).trim();
    const scored: Array<{ note: IndexedNote; score: number; confidence: KnowledgeConfidence }> = [];
    for (const note of this.notes) {
      if (filters.promptInjectableOnly && !note.promptInjectable) continue;
      if (filters.promptInjectableOnly && !note.allowedDestinations.includes(filters.destination ?? '')) continue;
      if (filters.promptInjectableOnly && filters.projectKey && !note.promptProjects.has(filters.projectKey)) continue;
      if (filters.projectKey && !note.projects.has(filters.projectKey)) continue;
      if (filters.computerKey && (!note.computer || normalizeText(note.computer) !== filters.computerKey)) continue;
      let score = 0;
      let matched = 0;
      for (const term of terms) {
        let hit = false;
        if (note.titleTokens.has(term)) {
          score += 4;
          hit = true;
        }
        if (note.metaTokens.has(term)) {
          score += 3;
          hit = true;
        }
        if (note.headingTokens.has(term)) {
          score += 2;
          hit = true;
        }
        const freq = note.bodyTokens.get(term) ?? 0;
        if (freq > 0) {
          score += Math.min(freq, 3);
          hit = true;
        }
        if (hit) matched += 1;
      }
      if (phrase.length >= 3) {
        if (note.titleNorm.includes(phrase)) {
          score += 4;
          matched = Math.max(matched, 2);
        } else if (note.bodyNorm.includes(phrase)) {
          score += 2;
          matched = Math.max(matched, 2);
        }
      }
      const confidence: KnowledgeConfidence = score >= 6 && matched >= 2 ? 'high' : score >= 3 ? 'medium' : 'none';
      if (confidence === 'none') continue;
      scored.push({ note, score, confidence });
    }
    scored.sort((a, b) =>
      b.score - a.score ||
      b.note.updatedAt - a.note.updatedAt ||
      a.note.path.localeCompare(b.note.path));
    return scored;
  }

  private setUnavailable(reason: KnowledgeUnavailableReason, scopes: string[] = []): void {
    this.notes = [];
    this.signature = '';
    this.indexedOnce = false;
    this.lastIndexAt = undefined;
    this.maxResults = DEFAULT_MAX_RESULTS;
    this.lastStatus = { enabled: this.options.enabled, available: false, rootOk: false, notesIndexed: 0, scopes, reason };
  }

  private readScopes(): LoadedScopeConfig {
    if (this.options.scopeConfig) return parseScopeConfig(this.options.scopeConfig);
    if (!this.options.scopesFile) throw new ScopeConfigError('scopes_missing');
    return loadScopeConfigFile(this.options.scopesFile);
  }

  private refresh(): void {
    if (!this.options.enabled) {
      this.setUnavailable('disabled');
      return;
    }
    let config: LoadedScopeConfig;
    try {
      config = this.readScopes();
    } catch (err) {
      const reason: KnowledgeUnavailableReason = err instanceof ScopeConfigError ? err.reason : 'scopes_invalid';
      this.setUnavailable(reason);
      return;
    }
    const scopePaths = config.scopes.map((scope) => scope.path);
    this.maxResults = config.maxResults;
    const rootRaw = this.options.root;
    if (!rootRaw) {
      this.setUnavailable('root_missing', scopePaths);
      return;
    }
    const rootResolved = resolve(rootRaw);
    let rootReal: string;
    try {
      if (!statSync(rootResolved).isDirectory()) throw new Error('not a directory');
      rootReal = realpathSync(rootResolved);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      this.setUnavailable(code === 'ENOENT' || code === 'ENOTDIR' ? 'root_missing' : 'root_unreadable', scopePaths);
      return;
    }
    const files: Array<{ rel: string; full: string; mtimeMs: number; size: number; scope: KnowledgeScopeRule }> = [];
    const allowedDirs = buildAllowedTraversalDirs(config.scopes);
    const realPathAuthorized = (realPath: string, expected: KnowledgeScopeRule): boolean => {
      const rel = relative(rootReal, realPath);
      if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
      const realRel = rel.replace(/\\/g, '/');
      if (!realRel.toLowerCase().endsWith('.md')) return false;
      if (isDeniedPath(realRel, config)) return false;
      const realScope = resolveScope(realRel, config.scopes);
      return !!realScope && realScope.path.toLowerCase() === expected.path.toLowerCase();
    };
    const walk = (dir: string, relDir: string): void => {
      const entries = readdirSync(dir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
        if (isDeniedPath(rel, config)) continue;
        const full = join(dir, entry.name);
        let st;
        try {
          st = lstatSync(full);
        } catch {
          continue;
        }
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          // Ancestrais necessários e qualquer subpasta de um prefixo autorizado; irmãs fora do escopo ficam de fora.
          if (isAllowedTraversalDir(rel, allowedDirs)) walk(full, rel);
          continue;
        }
        if (!st.isFile()) continue;
        if (!entry.name.toLowerCase().endsWith('.md')) continue;
        const scope = resolveScope(rel, config.scopes);
        if (!scope) continue;
        if (st.size > config.maxFileBytes) continue;
        let real: string;
        try {
          real = realpathSync(full);
        } catch {
          continue;
        }
        if (!isInsideRoot(rootReal, real) || !realPathAuthorized(real, scope)) continue;
        files.push({ rel, full, mtimeMs: st.mtimeMs, size: st.size, scope });
      }
    };
    try {
      walk(rootReal, '');
    } catch {
      this.setUnavailable('root_unreadable', scopePaths);
      return;
    }
    // O fingerprint inclui o escopo inteiro: mudar allowlist/aliases/projeto/PC/negações invalida o índice
    // mesmo quando o conjunto de arquivos e seus mtimes não mudou.
    const scopeFingerprint = JSON.stringify({
      scopes: config.scopes,
      deniedPaths: config.deniedPaths,
      deniedSegments: config.deniedSegments,
      maxFileBytes: config.maxFileBytes,
    });
    const signature = `${scopeFingerprint}\n${files.map((file) => `${file.rel}:${file.mtimeMs}:${file.size}`).join('\n')}`;
    if (!this.indexedOnce || signature !== this.signature) {
      const notes: IndexedNote[] = [];
      for (const file of files) {
        try {
          // Abre uma única vez, sem seguir link/junction; valida o destino real contra o escopo
          // específico do arquivo (incluindo negações) antes e depois do open.
          const raw = readFileInsideRoot(file.full, rootReal, {
            validateRealPath: (realPath) => realPathAuthorized(realPath, file.scope),
          });
          if (raw === undefined) continue;
          const parsed = parseNote(file.rel, file.scope, raw, file.mtimeMs);
          if (!parsed) continue;
          notes.push({
            scopePath: file.scope.path,
            id: parsed.id,
            path: parsed.path,
            title: parsed.title,
            titleNorm: parsed.titleNorm,
            ...(parsed.project ? { project: parsed.project } : {}),
            projects: new Set(parsed.projects),
            promptProjects: new Set(parsed.promptProjects),
            ...(parsed.computer ? { computer: parsed.computer } : {}),
            updatedAt: parsed.updatedAt,
            promptInjectable: parsed.promptInjectable,
            allowedDestinations: file.scope.allowedDestinations,
            titleTokens: new Set(parsed.titleTokens),
            metaTokens: new Set(parsed.metaTokens),
            headingTokens: new Set(parsed.headingTokens),
            bodyTokens: parsed.bodyFreq,
            bodyNorm: parsed.bodyNorm,
            body: parsed.body,
          });
        } catch {
          // Arquivo ilegível ou removido no meio da indexação: segue sem derrubar os demais.
        }
      }
      this.notes = notes;
      this.signature = signature;
      this.indexedOnce = true;
      this.lastIndexAt = (this.options.now ?? Date.now)();
    }
    this.lastStatus = {
      enabled: true,
      available: true,
      rootOk: true,
      notesIndexed: this.notes.length,
      ...(this.lastIndexAt !== undefined ? { lastIndexAt: this.lastIndexAt } : {}),
      scopes: scopePaths,
    };
  }
}
