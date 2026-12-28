// Executa a suíte Vitest. No Windows/Node 24, sob carga o fork pode abortar com fast-fail
// nativo 0xC0000409 (3221226505) sem relação com o teste. Quando isso acontece, reexecuta
// somente os arquivos afetados e deixa claro no log; falhas reais continuam retornando != 0.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
const vitestBin = join(root, 'node_modules', 'vitest', 'vitest.mjs');
if (!existsSync(vitestBin)) {
  console.error('[run-tests] vitest não encontrado em node_modules.');
  process.exit(1);
}

const NATIVE_CRASH = /Worker exited unexpectedly with exit code 3221226505|Worker forks emitted error/i;
const MAX_ATTEMPTS = 3;

function runVitest(extraArgs) {
  const args = [vitestBin, 'run', ...extraArgs];
  const result = spawnSync(process.execPath, args, {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  return { status: result.status ?? 1, output };
}

for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
  // Reexecuta a suíte inteira para não ocultar falhas reais junto de um crash nativo.
  const { status, output } = runVitest(attempt === 1 ? [] : ['--maxWorkers=1']);
  process.stdout.write(output);
  if (status === 0) process.exit(0);

  const nativeCrash = NATIVE_CRASH.test(output);
  if (!nativeCrash || attempt === MAX_ATTEMPTS) {
    console.error(
      nativeCrash
        ? `[run-tests] Fast-fail nativo do Node persistiu após ${attempt} tentativa(s); exit ${status}.`
        : `[run-tests] Falha real da suíte; exit ${status}.`,
    );
    process.exit(status || 1);
  }

  console.error(
    `[run-tests] Fast-fail nativo do Node (0xC0000409); ` +
    `reexecutando toda a suíte com um worker (tentativa ${attempt + 1}/${MAX_ATTEMPTS}).`,
  );
}
process.exit(1);
