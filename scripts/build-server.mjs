// Empacota o servidor (TypeScript) em um único arquivo ESM em dist/server e grava dist/build.json (commit e "cópia
// modificada", ver scripts/build-info.mjs).
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { writeBuildInfo } from './build-info.mjs';
import { collectViolations } from './check-windows-hide.mjs';

// Blindagem anti-janelas: o build nem começa se algum spawn de produção nascer visível.
const fxRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const { violations } = collectViolations(fxRoot);
if (violations.length > 0) {
  console.error(`Build abortado: ${violations.length} ponto(s) abririam janela de console no Windows:`);
  for (const v of violations) console.error(`  ${v.file}:${v.line} [${v.kind}] ${v.text}\n    -> ${v.hint}`);
  process.exit(1);
}

await build({
  entryPoints: ['server/index.ts'],
  outfile: 'dist/server/index.js',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  packages: 'external',
  sourcemap: true,
  logLevel: 'info',
});

const info = writeBuildInfo('dist/build.json');
console.log(`  dist/build.json  ${info.commit === 'unknown' ? 'unknown' : info.commit.slice(0, 12)}${info.dirty ? ' (dirty)' : ''}`);
