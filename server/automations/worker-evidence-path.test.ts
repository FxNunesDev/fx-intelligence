import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const roots: string[] = [];

function psQuote(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('proteção de caminhos no Worker PowerShell', () => {
  it.skipIf(process.platform !== 'win32')('EVP-W01: helper do Worker bloqueia junction/UNC/relativo e aceita arquivo real dentro da raiz', async () => {
    const base = await mkdtemp(join(tmpdir(), 'fx-worker-evidence-'));
    roots.push(base);
    const root = join(base, 'autorizado');
    const outside = join(base, 'fora');
    await mkdir(root, { recursive: true });
    await mkdir(outside, { recursive: true });
    const inside = join(root, 'saida.csv');
    await writeFile(inside, 'ok', 'utf8');
    await writeFile(join(outside, 'segredo.txt'), 'fora', 'utf8');
    const junction = join(root, 'atalho');
    await symlink(outside, junction, 'junction');
    const rootAlias = join(base, 'raiz-atalho');
    await symlink(outside, rootAlias, 'junction');

    const worker = await readFile(join(process.cwd(), 'workers', 'windows', 'fx-worker.ps1'), 'utf8');
    const start = worker.indexOf('function Limit-AutomationText(');
    const end = worker.indexOf('function Convert-AutomationTask(', start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const helpers = worker.slice(start, end);
    const script = `\uFEFF${helpers}
$r = @{}
$r.inside = Resolve-AutomationEvidencePath ${psQuote(inside)} @(${psQuote(root)})
$r.missing = Resolve-AutomationEvidencePath ${psQuote(join(root, 'nao-existe.csv'))} @(${psQuote(root)})
if ($r.missing.ok) {
  try { $null = Get-Item -LiteralPath ([string]$r.missing.full) -Force -ErrorAction Stop; $r.missingState = 'ok' } catch { $r.missingState = 'missing' }
}
$r.junction = Resolve-AutomationEvidencePath ${psQuote(join(junction, 'segredo.txt'))} @(${psQuote(root)})
$r.junctionMissing = Resolve-AutomationEvidencePath ${psQuote(join(junction, 'nao-existe.txt'))} @(${psQuote(root)})
$r.unc = Resolve-AutomationEvidencePath '\\\\servidor\\compartilhamento\\saida.csv' @(${psQuote(root)})
$r.relative = Resolve-AutomationEvidencePath '..\\fora\\saida.csv' @(${psQuote(root)})
$r.rootOk = [bool](Test-AutomationSafeRoot ${psQuote(root)})
$r.rootAliasOk = [bool](Test-AutomationSafeRoot ${psQuote(rootAlias)})
$r | ConvertTo-Json -Depth 6 -Compress
`;
    const scriptFile = join(base, 'test-helpers.ps1');
    await writeFile(scriptFile, script, 'utf8');
    const { stdout } = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-File', scriptFile], { windowsHide: true, timeout: 20_000, maxBuffer: 1024 * 1024 });
    const result = JSON.parse(stdout.replace(/^\uFEFF/, '').trim()) as Record<string, Record<string, unknown> | boolean | string>;
    expect(result.rootOk).toBe(true);
    expect(result.rootAliasOk).toBe(false);
    expect(result.inside).toMatchObject({ ok: true });
    expect(result.missing).toMatchObject({ ok: true });
    expect(result.missingState).toBe('missing');
    expect(result.junction).toMatchObject({ ok: false, reason: 'path-not-authorized' });
    expect(result.junctionMissing).toMatchObject({ ok: false, reason: 'path-not-authorized' });
    expect(result.unc).toMatchObject({ ok: false, reason: 'path-not-authorized' });
    expect(result.relative).toMatchObject({ ok: false, reason: 'path-not-authorized' });
  }, 30_000);
});
