// Coletor local do Agendador de Tarefas do Windows (NOTEBOOK).
// Somente leitura: executa o script PowerShell oculto e interpreta o JSON devolvido.
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { tr } from '../../shared/i18n';
import type { AutomationCollectorPayload } from '../../shared/automations';

export interface LocalAutomationCollectorOptions {
  statusOnly?: boolean;
  timeoutMs?: number;
  scriptPath?: string;
  powershell?: string;
  cwd?: string;
}

function cleanError(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 300);
}

function isAccessDenied(message: string): boolean {
  return /access|denied|negad|unauthorized|0x80070005|privil/i.test(message);
}

/** Lê as tarefas agendadas do Windows neste computador. Nunca modifica nenhuma tarefa. */
export function collectLocalAutomations(opts: LocalAutomationCollectorOptions = {}): Promise<AutomationCollectorPayload> {
  const powershell = opts.powershell ?? 'powershell.exe';
  if (!opts.powershell && process.platform !== 'win32') {
    return Promise.resolve({ ok: false, error: tr('Coletor do Agendador de Tarefas disponível somente no Windows.') });
  }
  const script = opts.scriptPath ?? join(opts.cwd ?? process.cwd(), 'workers', 'windows', 'collect-scheduled-tasks.ps1');
  const args = ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', script];
  if (opts.statusOnly) args.push('-StatusOnly');
  const timeout = Math.max(1_000, opts.timeoutMs ?? 25_000);
  return new Promise((resolve) => {
    execFile(
      powershell,
      args,
      { windowsHide: true, timeout, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
      (error, stdout, stderr) => {
        const out = (stdout ?? '').replace(/^\uFEFF/, '').trim();
        if (error) {
          const killed = (error as NodeJS.ErrnoException & { killed?: boolean }).killed;
          const message = killed
            ? tr('Tempo esgotado ao consultar o Agendador de Tarefas.')
            : cleanError(error.message || stderr || tr('Falha ao consultar o Agendador de Tarefas.'));
          resolve({ ok: false, error: message, ...(isAccessDenied(message) ? { accessDenied: true } : {}) });
          return;
        }
        if (!out) {
          resolve({ ok: false, error: tr('O coletor do Agendador não retornou dados.') });
          return;
        }
        try {
          const parsed = JSON.parse(out) as AutomationCollectorPayload;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            resolve({ ok: false, error: tr('Resposta inválida do coletor do Agendador.') });
            return;
          }
          if (parsed.ok === false) {
            const message = cleanError(parsed.error || tr('Falha ao consultar o Agendador de Tarefas.'));
            resolve({ ok: false, error: message, ...(parsed.accessDenied === true || isAccessDenied(message) ? { accessDenied: true } : {}) });
            return;
          }
          resolve({
            ...parsed,
            ok: true,
            tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
            ...(Array.isArray(parsed.failedTasks) ? { failedTasks: parsed.failedTasks } : {}),
            ...(typeof parsed.failedCount === 'number' && Number.isFinite(parsed.failedCount) ? { failedCount: Math.max(0, Math.trunc(parsed.failedCount)) } : {}),
            ...(typeof parsed.complete === 'boolean' ? { complete: parsed.complete } : {}),
            ...(parsed.mode === 'full' || parsed.mode === 'status' ? { mode: parsed.mode } : {}),
            ...(typeof parsed.collectedAt === 'number' && Number.isFinite(parsed.collectedAt) ? { collectedAt: Math.trunc(parsed.collectedAt) } : { collectedAt: Date.now() }),
          });
        } catch {
          resolve({ ok: false, error: tr('Não foi possível interpretar a resposta do Agendador de Tarefas.') });
        }
      },
    );
  });
}
