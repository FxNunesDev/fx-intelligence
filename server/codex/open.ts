// Abre o Codex CLI numa janela própria, na pasta do projeto, para o notebook central.
// O painel continua observando a sessão pelo CodexSource e entrega mensagens com `codex queue`.
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tr } from '../../shared/i18n';
import { CODEX_HOST_NAME } from './bin';

export interface CodexOpenResult { ok: boolean; error?: string }
export interface CodexOpenOptions { model?: string; effort?: string }

const EFFORT_RE = /^(minimal|low|medium|high|xhigh|max|ultra)$/i;

/** Abre uma janela interativa do Codex no diretório, usando o binário já localizado. */
export function openCodexWindow(bin: string, directory: string, options: CodexOpenOptions = {}): CodexOpenResult {
  try {
    if (!statSync(directory).isDirectory()) return { ok: false, error: tr('a pasta do projeto não existe') };
  } catch {
    return { ok: false, error: tr('a pasta do projeto não existe') };
  }
  if (process.platform !== 'win32') return { ok: false, error: tr('abrir o Codex numa janela só está implementado no Windows') };
  if (!existsSync(bin)) return { ok: false, error: tr('binário do Codex não encontrado') };
  // Builds sem o host do Code Mode falham ao executar comandos; o resolvedor já exige este arquivo.
  if (!existsSync(join(dirname(bin), CODEX_HOST_NAME))) {
    return { ok: false, error: tr('Codex incompatível: falta codex-code-mode-host.exe ao lado do executável') };
  }
  // cmd /c start cria uma janela nova mesmo quando o servidor roda sem console. O PowerShell fica aberto (-NoExit)
  // e o cwd do processo é a pasta do projeto. Só a janela do PowerShell é visível (é a intenção do botão):
  // o cmd intermediário roda oculto para não piscar uma segunda tela.
  // O comando vai em -EncodedCommand (UTF-16LE/base64) para não depender de aspas do cmd.
  const quoted = bin.replace(/'/g, "''");
  const parts = [`& '${quoted}'`];
  const model = (options.model ?? '').trim();
  if (model && !/^(codex|auto)$/i.test(model)) parts.push(`-m '${model.replace(/'/g, "''")}'`);
  const effort = (options.effort ?? '').trim();
  if (effort && EFFORT_RE.test(effort)) parts.push(`-c 'model_reasoning_effort="${effort.toLowerCase()}"'`);
  const script = parts.join(' ');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const command = `start "" powershell.exe -NoExit -EncodedCommand ${encoded}`;
  try {
    const child = spawn('cmd.exe', ['/d', '/s', '/c', command], { cwd: directory, detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => undefined);
    child.unref();
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : tr('não foi possível abrir o Codex') };
  }
}
