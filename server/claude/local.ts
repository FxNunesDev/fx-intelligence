// Executor local de Claude Code no notebook: um turno com sessão persistida (--resume) e saída JSON.
// Usa o CLI já detectado pelo painel. Não usa --bare: o login por assinatura (OAuth) só é lido no modo normal.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isPromptDocument, parsePromptImages, type PromptImage } from '../../shared/prompt-images';
import { promptWithAttachments, safeFileName } from '../spawn/attachments';
import { claudeLaunch } from '../claude-bin';
import { tr } from '../../shared/i18n';

export interface ClaudeModelChoice {
  id: string;
  name: string;
  defaultEffort?: string;
  efforts: string[];
}

export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** Aliases de modelo aceitos pelo Claude Code (os mesmos documentados em `claude --help`). */
export function claudeModels(): ClaudeModelChoice[] {
  return [
    { id: 'sonnet', name: 'Sonnet', defaultEffort: 'medium', efforts: [...CLAUDE_EFFORTS] },
    { id: 'opus', name: 'Opus', defaultEffort: 'medium', efforts: [...CLAUDE_EFFORTS] },
    { id: 'fable', name: 'Fable', defaultEffort: 'medium', efforts: [...CLAUDE_EFFORTS] },
  ];
}

export interface ClaudePromptInput {
  /** Sessão existente para continuar (`--resume`). Ausente = nova sessão. */
  threadId?: string;
  /** Id novo de sessão (UUID) para uma conversa nova; gerado quando ausente. */
  sessionId?: string;
  directory: string;
  prompt: string;
  model?: string;
  effort?: string;
  mode?: 'plan' | 'build';
  files?: PromptImage[];
  /** Prazo real do processo Claude (o filho é encerrado ao expirar). */
  timeoutMs?: number;
  /** AbortSignal para cancelamento/timeout (mata o processo filho). */
  signal?: AbortSignal;
  /** Chamado com o id de sessão usado em cada tentativa, antes de iniciar o processo. */
  onSessionId?: (sessionId: string) => void;
}

export interface ClaudePromptResult {
  answer: string;
  threadId?: string;
  costUSD?: number;
  tokensIn?: number;
  tokensOut?: number;
}

export interface ClaudeRunResult {
  stdout: string;
  stderr: string;
  code: number;
}

export type ClaudeRunner = (
  bin: string,
  args: string[],
  input: string,
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
) => Promise<ClaudeRunResult>;

/** Argumentos de um turno do Claude Code em modo print com saída JSON. */
export function claudePromptArgs(input: {
  threadId?: string;
  sessionId?: string;
  model?: string;
  effort?: string;
  mode?: 'plan' | 'build';
}): string[] {
  const args = ['-p', '--output-format', 'json', '--permission-mode', input.mode === 'build' ? 'acceptEdits' : 'plan'];
  if (input.threadId) args.push('--resume', input.threadId);
  else if (input.sessionId) args.push('--session-id', input.sessionId);
  if (input.model) args.push('--model', input.model);
  if (input.effort && input.effort !== 'default') args.push('--effort', input.effort);
  return args;
}

function parseJsonResult(stdout: string): Record<string, unknown> | undefined {
  const text = stdout.trim();
  if (!text) return undefined;
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.startsWith('{'));
  const candidates = [text, ...lines.reverse()];
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const row = parsed as Record<string, unknown>;
      if (row.type === 'result' || typeof row.result === 'string' || typeof row.session_id === 'string') return row;
    } catch {
      // tenta a próxima linha
    }
  }
  return undefined;
}

/** Interpreta a saída de um turno: resposta, sessão, custo/tokens ou erro com a mensagem do Claude. */
export function parseClaudePromptResult(result: ClaudeRunResult): ClaudePromptResult {
  const json = parseJsonResult(result.stdout);
  if (result.code !== 0 || json?.is_error === true) {
    const fromJson = typeof json?.result === 'string' ? json.result.trim() : '';
    const fromStderr = result.stderr.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
    const subtype = typeof json?.subtype === 'string' && json.subtype ? json.subtype : '';
    const detail = (fromJson || fromStderr || subtype || tr('Claude falhou.')).slice(0, 500);
    if (/Failed to authenticate|OAuth session expired|could not be refreshed|not logged in|Please run \/login/i.test(detail)) {
      throw new Error(tr('Login do Claude Code expirou ou foi invalidado neste computador. Rode "claude auth login" neste PC — cada computador precisa do próprio login (não copie .credentials.json entre PCs). Detalhe: {0}', [detail]).slice(0, 700));
    }
    throw new Error(detail);
  }
  if (!json) throw new Error(tr('Claude não retornou JSON válido.'));
  const answer = typeof json.result === 'string' ? json.result.trim() : '';
  if (!answer) throw new Error(tr('Claude terminou sem texto de resposta.'));
  const threadId = typeof json.session_id === 'string' && json.session_id.trim() ? json.session_id.trim() : undefined;
  const costUSD = typeof json.total_cost_usd === 'number' && Number.isFinite(json.total_cost_usd) ? json.total_cost_usd : undefined;
  const usage = json.usage && typeof json.usage === 'object' ? json.usage as Record<string, unknown> : {};
  const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  const tokensIn = num(usage.input_tokens) + num(usage.cache_read_input_tokens) + num(usage.cache_creation_input_tokens);
  const tokensOut = num(usage.output_tokens);
  return {
    answer,
    ...(threadId ? { threadId } : {}),
    ...(costUSD !== undefined ? { costUSD } : {}),
    ...(tokensIn ? { tokensIn } : {}),
    ...(tokensOut ? { tokensOut } : {}),
  };
}

function missingSession(message: string): boolean {
  return /no conversation found|conversation .*not found|session .*not found|session_id .*not found/i.test(message);
}

const defaultRun: ClaudeRunner = (bin, args, input, cwd, timeoutMs, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error(tr('Claude interrompido.')));
      return;
    }
    const launch = claudeLaunch(bin, args);
    const child = spawn(launch.file, launch.args, {
      cwd,
      env: process.env,
      windowsHide: true,
      windowsVerbatimArguments: launch.verbatim,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      fn();
    };
    const kill = () => {
      try { if (!child.killed) child.kill(); } catch { /* processo já encerrado */ }
    };
    const onAbort = () => {
      kill();
      finish(() => reject(new Error(tr('Claude interrompido.'))));
    };
    const timer = setTimeout(() => {
      kill();
      finish(() => reject(new Error(tr('Claude não respondeu no prazo.'))));
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (data: Buffer) => { stdout += data.toString('utf8'); });
    child.stderr.on('data', (data: Buffer) => { stderr += data.toString('utf8'); });
    child.on('error', (error) => finish(() => reject(error)));
    child.on('close', (code) => finish(() => resolve({ stdout, stderr, code: code ?? 1 })));
    child.stdin.end(input);
  });

/** Um turno do Claude Code no diretório informado; retoma a sessão quando `threadId` é enviado. */
export async function claudePrompt(
  bin: string,
  input: ClaudePromptInput,
  deps: { run?: ClaudeRunner; newId?: () => string } = {},
): Promise<ClaudePromptResult> {
  const run = deps.run ?? defaultRun;
  const newId = deps.newId ?? randomUUID;
  const dir = mkdtempSync(join(tmpdir(), 'fx-claude-local-'));
  try {
    const files = parsePromptImages(input.files);
    if (!files) throw new Error('Imagem ignorada: muito grande ou formato não suportado.');
    const documents: string[] = [];
    const imagePaths = files.flatMap((file, index) => {
      if (isPromptDocument(file.uri)) {
        const path = join(dir, `${index}-${safeFileName(file.name || 'arquivo')}`);
        writeFileSync(path, Buffer.from(file.uri.slice(file.uri.indexOf(',') + 1), 'base64'));
        documents.push(path);
        return [];
      }
      const match = /^data:image\/(png|jpeg|webp|gif);base64,(.+)$/i.exec(file.uri)!;
      const path = join(dir, `image-${index}.${match[1].toLowerCase()}`);
      writeFileSync(path, Buffer.from(match[2], 'base64'));
      return [path];
    });
    const prompt = promptWithAttachments(input.prompt, documents);
    const timeoutMs = input.timeoutMs ?? 180_000;
    const attempt = async (threadId?: string, sessionId?: string): Promise<ClaudePromptResult> => {
      const args = claudePromptArgs({
        ...(threadId ? { threadId } : {}),
        ...(sessionId ? { sessionId } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.effort ? { effort: input.effort } : {}),
        ...(input.mode ? { mode: input.mode } : {}),
      });
      input.onSessionId?.(threadId ?? sessionId ?? '');
      const raw = await run(bin, args, prompt, input.directory, timeoutMs, input.signal);
      return parseClaudePromptResult(raw);
    };
    try {
      if (input.threadId) return await attempt(input.threadId);
      const sessionId = input.sessionId ?? newId();
      const result = await attempt(undefined, sessionId);
      return { ...result, threadId: result.threadId ?? sessionId };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Sessão antiga apagada/ausente: começa uma nova com o mesmo pedido e devolve o id novo.
      if (input.threadId && missingSession(message) && !input.signal?.aborted) {
        const sessionId = newId();
        const result = await attempt(undefined, sessionId);
        return { ...result, threadId: result.threadId ?? sessionId };
      }
      throw error;
    }
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* temporário */ }
  }
}
