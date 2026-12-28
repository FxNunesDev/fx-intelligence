// Integração local do conhecimento Obsidian no prompt dos diretores:
// escolhe um único projeto a partir da mensagem/contexto do diretor, exige computador e
// busca /api/knowledge/context. Qualquer falha vira string vazia (o envio continua normal).
import type { KnowledgeCitation, KnowledgeContextResponse } from '../../../shared/knowledge';

export interface DirectorKnowledgeProjectRef {
  path: string;
  name: string;
}

export interface DirectorKnowledgeDelegationRef {
  project: string;
  projectName: string;
}

export interface PickDirectorKnowledgeProjectInput {
  message: string;
  projects: DirectorKnowledgeProjectRef[];
  delegations: DirectorKnowledgeDelegationRef[];
}

export interface DirectorKnowledgeQuery {
  q: string;
  project: string;
  computer: string;
  economy: boolean;
  destination?: string;
}

export interface DirectorKnowledgeContextResult {
  text: string;
  citations: KnowledgeCitation[];
  truncated: boolean;
  available: boolean;
  project: string;
  computer: string;
}

function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? [...text].slice(0, max).join('') : undefined;
}

function cleanRelativeCitationPath(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\\/g, '/').trim();
  if (!text || text.length > 600) return undefined;
  if (text.startsWith('/') || /^[A-Za-z]:/.test(text) || /^[\\/]{2}/.test(value.trim())) return undefined;
  const parts = text.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return undefined;
  return text;
}

function cleanCitation(raw: unknown): KnowledgeCitation | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const path = cleanRelativeCitationPath(value.path);
  if (!path) return undefined;
  const title = cleanText(value.title, 240) ?? path;
  const project = cleanText(value.project, 200);
  const computer = cleanText(value.computer, 120);
  const updatedAt = typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) && value.updatedAt > 0
    ? Math.trunc(value.updatedAt)
    : 0;
  return {
    path,
    title,
    ...(project ? { project } : {}),
    ...(computer ? { computer } : {}),
    updatedAt,
  };
}

function emptyKnowledgeResult(input: DirectorKnowledgeQuery, available = false, truncated = false): DirectorKnowledgeContextResult {
  return {
    text: '',
    citations: [],
    truncated,
    available,
    project: input.project.trim(),
    computer: input.computer.trim(),
  };
}

function normalize(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function baseName(path: string): string {
  return path.trim().split(/[\\/]+/).filter(Boolean).pop() ?? path.trim();
}

function cleanValue(value: string | undefined): string | undefined {
  const text = value?.trim();
  return text || undefined;
}

/**
 * Um projeto só entra no contexto se for identificável na mensagem ou no contexto recente do
 * diretor. Em ambiguidade sem correspondência, retorna undefined (default deny).
 */
export function pickDirectorKnowledgeProject(input: PickDirectorKnowledgeProjectInput): string | undefined {
  const candidates = new Map<string, string>();
  const add = (value: string | undefined): void => {
    const text = cleanValue(value);
    if (!text) return;
    const key = normalize(text);
    if (!key || candidates.has(key)) return;
    candidates.set(key, text);
  };
  for (const project of input.projects) {
    add(project.name);
    add(baseName(project.path));
  }
  for (const delegation of input.delegations.slice(-20)) {
    add(delegation.projectName);
    add(baseName(delegation.project));
  }

  const haystack = normalize(input.message);
  let best: { value: string; score: number; length: number } | undefined;
  if (haystack) {
    for (const [key, value] of candidates) {
      const tokens = key.split(' ').filter((token) => token.length >= 3);
      let score = 0;
      if (key.length >= 3 && haystack.includes(key)) score += key.length + 10;
      for (const token of tokens) {
        if (haystack.includes(token)) score += token.length;
      }
      if (score <= 0) continue;
      if (!best || score > best.score || (score === best.score && key.length > best.length)) {
        best = { value, score, length: key.length };
      }
    }
  }
  if (best) return best.value;

  const latest = input.delegations[input.delegations.length - 1];
  if (latest) return cleanValue(latest.projectName) ?? cleanValue(baseName(latest.project));
  if (input.projects.length === 1) {
    return cleanValue(input.projects[0].name) ?? cleanValue(baseName(input.projects[0].path));
  }
  return undefined;
}

export function knowledgeContextUrl(input: DirectorKnowledgeQuery): string {
  const params = new URLSearchParams({
    q: input.q,
    project: input.project,
    computer: input.computer,
    economy: input.economy ? '1' : '0',
  });
  if (input.destination) params.set('destination', input.destination);
  return `/api/knowledge/context?${params.toString()}`;
}

export async function fetchDirectorKnowledgeContextResult(
  input: DirectorKnowledgeQuery,
  options: {
    fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
    timeoutMs?: number;
  } = {},
): Promise<DirectorKnowledgeContextResult> {
  const q = input.q.trim();
  const project = input.project.trim();
  const computer = input.computer.trim();
  const normalized = { q, project, computer, economy: input.economy, destination: input.destination };
  if (!q || !project || !computer) return emptyKnowledgeResult(normalized);
  const timeoutMs = options.timeoutMs ?? 1_500;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
  try {
    const fetcher = options.fetchImpl ?? fetch;
    const res = await fetcher(knowledgeContextUrl(normalized), {
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) return emptyKnowledgeResult(normalized);
    const body = await res.json() as Partial<KnowledgeContextResponse>;
    if (!body || body.available === false || typeof body.text !== 'string' || !body.text.trim()) {
      return emptyKnowledgeResult(normalized, body?.available === true, body?.truncated === true);
    }
    const citations = Array.isArray(body.citations)
      ? body.citations.map(cleanCitation).filter((item): item is KnowledgeCitation => !!item).slice(0, 12)
      : [];
    return {
      text: body.text.slice(0, 4_000),
      citations,
      truncated: body.truncated === true,
      available: true,
      project,
      computer,
    };
  } catch {
    return emptyKnowledgeResult(normalized);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function fetchDirectorKnowledgeContext(
  input: DirectorKnowledgeQuery,
  options: {
    fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
    timeoutMs?: number;
  } = {},
): Promise<string> {
  return (await fetchDirectorKnowledgeContextResult(input, options)).text;
}
