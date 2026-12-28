// Guarda anti-janelas de console: nenhum spawn/exec de produção pode nascer visível
// no Windows. O verificador (scripts/check-windows-hide.mjs) também roda antes do
// build:server; aqui ele é exercitado na árvore real e em fixtures ruins.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CHECKER = fileURLToPath(new URL('../../scripts/check-windows-hide.mjs', import.meta.url));
const FX_ROOT = dirname(dirname(dirname(CHECKER)));

function runChecker(root: string): { code: number; out: string } {
  try {
    const out = execFileSync(process.execPath, [CHECKER, '--root', root], { encoding: 'utf8', windowsHide: true });
    return { code: 0, out: String(out) };
  } catch (error) {
    const e = error as { status?: number; stdout?: unknown; stderr?: unknown };
    return { code: e.status ?? 1, out: `${String(e.stdout ?? '')}${String(e.stderr ?? '')}` };
  }
}

function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'fx-check-janelas-'));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(root, ...rel.split('/'));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  return root;
}

describe('check-windows-hide (janelas de console no Windows)', () => {
  it('a árvore real do FX está sem spawn visível fora da allowlist', () => {
    const { code, out } = runChecker(FX_ROOT);
    expect(out, out).toContain('check:janelas OK');
    expect(code).toBe(0);
  });

  it('reprova spawn sem windowsHide:true e aponta arquivo e correção', () => {
    const root = fixture({
      'app/server/bad.ts': "import { spawn } from 'node:child_process';\nexport const r = spawn('git', ['status'], { encoding: 'utf8' });\n",
    });
    try {
      const { code, out } = runChecker(root);
      expect(code).toBe(1);
      expect(out).toContain('app/server/bad.ts:2');
      expect(out).toContain('windowsHide: true');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('aprova spawn com windowsHide:true e reprova Start-Process sem Hidden', () => {
    const good = fixture({
      'app/server/good.ts': "import { execFileSync } from 'node:child_process';\nexport const r = execFileSync('git', ['status'], { windowsHide: true });\n",
      'scripts/ok.ps1': "Start-Process notepad.exe -WindowStyle Hidden\n",
    });
    try {
      expect(runChecker(good).code).toBe(0);
    } finally {
      rmSync(good, { recursive: true, force: true });
    }
    const bad = fixture({ 'scripts/bad.ps1': 'Start-Process notepad.exe\n' });
    try {
      const { code, out } = runChecker(bad);
      expect(code).toBe(1);
      expect(out).toContain('scripts/bad.ps1:1');
      expect(out).toContain('-WindowStyle Hidden');
    } finally {
      rmSync(bad, { recursive: true, force: true });
    }
  });
});
