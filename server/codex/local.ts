// Executor local de Codex no master: catálogo real e um turno no mesmo thread.
// Usa o binário já detectado pelo painel; nada sai para a nuvem além do próprio Codex.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { parsePromptImages, type PromptImage } from '../../shared/prompt-images';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isPromptDocument } from '../../shared/prompt-images';
import { safeFileName, promptWithAttachments } from '../spawn/attachments';
import { createLockProber } from '../sources/codex/locks';
import { readLocks } from '../sources/codex/files';

export interface CodexModelChoice { id: string; name: string; defaultEffort?: string; efforts: string[] }
export interface CodexPromptInput {
  threadId?: string;
  directory: string;
  prompt: string;
  model?: string;
  effort?: string;
  mode?: 'plan' | 'build';
  files?: PromptImage[];
  /** Prazo real do processo Codex (o filho é encerrado ao expirar). */
  timeoutMs?: number;
  /** AbortSignal para cancelamento/timeout do especialista (mata o processo filho). */
  signal?: AbortSignal;
  /** Chamado assim que o thread_id/session_id aparece no stdout do Codex. */
  onThreadId?: (threadId: string) => void;
}

/** O motivo real vem no evento final do stdout; o stderr mistura avisos (WARNING) que não são a causa. */
export function codexFailureReason(stdout: string, stderr: string): string {
  let reason = '';
  for (const line of stdout.split(/\r?\n/)) {
    if (!/"(turn\.failed|error)"/.test(line)) continue;
    try {
      const event = JSON.parse(line) as { type?: string; message?: string; error?: { message?: string } };
      if (event.type === 'turn.failed') reason = event.error?.message || reason;
      else if (event.type === 'error') reason = event.message || reason;
    } catch { /* linha parcial */ }
  }
  const lines = stderr.split(/\r?\n/).filter((line) => line.trim());
  return reason.trim() || lines.find((line) => !/^\s*WARNING:/.test(line)) || lines[0] || stdout.slice(0, 500) || 'Codex falhou.';
}

function quote(value: string): string {
  return /[\s"]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}

function run(bin: string, args: string[], input: string | undefined, cwd: string | undefined, timeoutMs: number, signal?: AbortSignal, onStdout?: (chunk: string) => void): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Codex interrompido.'));
      return;
    }
    const isCmd = /\.(cmd|bat)$/i.test(bin);
    const env = { ...process.env };
    // O CLI autônomo do painel não é o processo empacotado da janela do Codex.
    if (process.platform === 'win32' && args[0] === 'exec') delete env.CODEX_WINDOWS_REGISTERED_CORE;
    const child = isCmd
      ? spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${bin}" ${args.map(quote).join(' ')}`], { cwd, windowsHide: true })
      : spawn(bin, args, { cwd, windowsHide: true, env });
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
      finish(() => reject(new Error('Codex interrompido.')));
    };
    const timer = setTimeout(() => {
      kill();
      finish(() => reject(new Error('Codex não respondeu no prazo.')));
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (data) => { const chunk = data.toString(); stdout += chunk; onStdout?.(chunk); });
    child.stderr.on('data', (data) => { stderr += data.toString(); });
    child.on('error', (error) => finish(() => reject(error)));
    child.on('close', (code) => finish(() => resolve({ stdout, stderr, code: code ?? 1 })));
    if (input !== undefined) { child.stdin.write(input); child.stdin.end(); } else child.stdin.end();
  });
}

export async function codexModels(bin: string): Promise<CodexModelChoice[]> {
  const result = await run(bin, ['debug', 'models'], undefined, undefined, 30_000);
  if (result.code !== 0) throw new Error((result.stderr.split(/\r?\n/).find((line) => line.trim()) ?? 'Codex não retornou o catálogo.').trim());
  const parsed = JSON.parse(result.stdout) as { models?: Array<{ slug?: unknown; display_name?: unknown; default_reasoning_level?: unknown; supported_reasoning_levels?: Array<{ effort?: unknown }>; visibility?: unknown }> };
  return (parsed.models ?? []).flatMap((model) => {
    if (model.visibility !== 'list' || typeof model.slug !== 'string') return [];
    const efforts = (model.supported_reasoning_levels ?? []).flatMap((level) => typeof level.effort === 'string' && level.effort ? [level.effort] : []);
    return [{
      id: model.slug,
      name: typeof model.display_name === 'string' ? model.display_name : model.slug,
      ...(typeof model.default_reasoning_level === 'string' ? { defaultEffort: model.default_reasoning_level } : {}),
      efforts,
    }];
  });
}

/** Thread carregado por outro processo Codex: lock `thread-writer-locks/<thread>.lock` seguro (held). */
export function codexThreadLockHeld(homes: readonly string[], threadId: string): boolean {
  const id = threadId.trim().toLowerCase();
  if (!id) return false;
  const dirs = homes.length ? homes : [process.env.CODEX_HOME?.trim() || join(process.env.USERPROFILE || process.env.HOME || tmpdir(), '.codex')];
  const prober = createLockProber({ platform: process.platform, inDocker: false });
  return dirs.some((home) => readLocks(home, prober)?.get(id)?.state === 'held');
}

export async function codexPrompt(bin: string, input: CodexPromptInput): Promise<{ answer: string; threadId?: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'fx-codex-local-'));
  const last = join(dir, 'last.txt');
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
    const args = ['exec'];
    args.push('-c', 'features.multi_agent=false', '-c', 'features.multi_agent_v2=false');
    if (process.platform === 'win32') {
      // O resolvedor (server/codex/bin.ts) já escolheu um binário com codex-code-mode-host.exe;
      // não trocar por outro build mais antigo durante o exec.
      args.push('-c', 'windows.sandbox="unelevated"');
    }
    if (input.mode === 'plan') args.push('-s', 'read-only');
    // Executar roda como o usuário, sem sandbox nem pedido/revisão de aprovação (que falha ao esgotar a cota).
    else args.push('--dangerously-bypass-approvals-and-sandbox');
    if (input.threadId) {
      args.push('resume', input.threadId);
    }
    if (input.model) args.push('-m', input.model);
    if (input.effort) args.push('-c', `model_reasoning_effort="${input.effort}"`);
    args.push('--json', '--skip-git-repo-check', '--ignore-user-config', '--output-last-message', last);
    for (const path of imagePaths) args.push('--image', path);
    args.push('-');
    let probe = '';
    let notifiedThread = false;
    const onStdout = (chunk: string): void => {
      if (notifiedThread) return;
      probe = (probe + chunk).slice(-8_192);
      const match = /"thread_id"\s*:\s*"([^"]+)"/.exec(probe) ?? /"session_id"\s*:\s*"([^"]+)"/.exec(probe);
      if (match) {
        notifiedThread = true;
        input.onThreadId?.(match[1]);
      }
    };
    const result = await run(bin, args, promptWithAttachments(input.prompt, documents), input.directory, input.timeoutMs ?? 10 * 60_000, input.signal, input.onThreadId ? onStdout : undefined);
    let answer = '';
    try { answer = readFileSync(last, 'utf8').trim(); } catch { /* sem arquivo */ }
    if (result.code !== 0) {
      const why = codexFailureReason(result.stdout, result.stderr);
      if (/(?:active writer|already has an active|thread-writer-locks|EBUSY)/i.test(why)) {
        throw new Error('A sessão Codex está aberta em outro processo. Envie pela fila do Codex ou feche a sessão antes de usar exec resume.');
      }
      throw new Error(why.trim());
    }
    const match = /"thread_id"\s*:\s*"([^"]+)"/.exec(result.stdout) ?? /"session_id"\s*:\s*"([^"]+)"/.exec(result.stdout);
    return { answer, ...(match ? { threadId: match[1] } : {}) };
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* temporário */ }
  }
}
