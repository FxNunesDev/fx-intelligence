import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { FX_WORKER_VERSION } from '../../shared/fx-worker';
import { codexFailureReason } from '../codex/local';

it('o heartbeat do Worker informa a versão distribuída pelo painel', () => {
  const script = readFileSync(join(process.cwd(), 'workers/windows/fx-worker.ps1'), 'utf8');
  const heartbeat = script.match(/\$beat\s*=\s*@\{[^\r\n]*version\s*=\s*'([^']+)'/);
  expect(heartbeat?.[1]).toBe(FX_WORKER_VERSION);
});

it('o Codex do Worker executa sem sandbox/aprovação no modo Executar e read-only no Planejar', () => {
  const script = readFileSync(join(process.cwd(), 'workers/windows/fx-worker.ps1'), 'utf8');
  // Executar roda como o usuário do Worker; não depende de aprovação nem da revisão automática (que falha ao esgotar a cota).
  expect(script).toContain("if ($mode -eq 'plan') { $args += @('-s', 'read-only') }");
  expect(script).toContain("else { $args += @('--dangerously-bypass-approvals-and-sandbox') }");
  expect(script).not.toContain("'--approve-for-me'");
});

it('a falha do Codex informa o motivo do evento final, não o primeiro aviso do stderr', () => {
  const warning = 'WARNING: This thread is configured to ask a human for approval.\n';
  const stdout = '{"type":"item.completed","item":{"type":"error","message":"aviso"}}\n{"type":"turn.failed","error":{"message":"You’ve hit your usage limit."}}\n';
  expect(codexFailureReason(stdout, warning)).toBe('You’ve hit your usage limit.');
  expect(codexFailureReason('', warning + 'erro real\n')).toBe('erro real');
  expect(codexFailureReason('', warning).startsWith('WARNING')).toBe(true);
});
