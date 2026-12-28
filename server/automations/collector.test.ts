import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { collectLocalAutomations } from './collector';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fakeScript(body: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'fx-collector-'));
  roots.push(root);
  const file = join(root, 'fake-collector.ps1');
  await writeFile(file, `\uFEFF${body}\n`, 'utf8');
  return file;
}

describe('coletor local (contrato JSON)', () => {
  it.skipIf(process.platform !== 'win32')('AUT-C01: preserva complete/failedTasks/mode devolvidos pelo PowerShell', async () => {
    const script = await fakeScript(`Write-Output '{"ok":true,"mode":"full","complete":false,"truncated":false,"failedCount":1,"failedTasks":[{"taskName":"B","taskPath":"\\\\FX\\\\","error":"Acesso negado"}],"tasks":[{"taskName":"A","taskPath":"\\\\FX\\\\"}]}'`);
    const result = await collectLocalAutomations({ scriptPath: script, powershell: 'powershell.exe', timeoutMs: 10_000 });
    expect(result).toMatchObject({
      ok: true,
      mode: 'full',
      complete: false,
      truncated: false,
      failedCount: 1,
      tasks: [{ taskName: 'A', taskPath: '\\FX\\' }],
    });
    expect(result.failedTasks?.[0]).toMatchObject({ taskName: 'B', error: 'Acesso negado' });
  }, 30_000);

  it.skipIf(process.platform !== 'win32')('AUT-C02: acesso negado vira ok=false com accessDenied', async () => {
    const script = await fakeScript(`Write-Output '{"ok":false,"error":"Acesso negado","accessDenied":true}'`);
    const result = await collectLocalAutomations({ scriptPath: script, powershell: 'powershell.exe', timeoutMs: 10_000 });
    expect(result).toMatchObject({ ok: false, error: 'Acesso negado', accessDenied: true });
  }, 30_000);
});
