import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { codexVersionScore, findCodexBin } from './bin';

describe('resolvedor único do binário Codex', () => {
  it.runIf(process.platform === 'win32')('prioriza a versão mais nova e exige codex-code-mode-host.exe no Windows', () => {
    const tmp = tempDir();
    try {
      const local = join(tmp.dir, 'Local');
      const home = join(tmp.dir, 'home');
      const app = join(tmp.dir, 'WindowsApps', 'OpenAI.Codex', 'app', 'resources', 'codex.exe');
      const hashOld = join(local, 'OpenAI', 'Codex', 'bin', 'old', 'codex.exe');
      const hashNew = join(local, 'OpenAI', 'Codex', 'bin', 'new', 'codex.exe');
      const sandbox = join(home, '.codex', '.sandbox-bin', 'codex.exe');
      const plugin = join(home, '.codex', 'plugins', '.plugin-appserver', 'codex.exe');
      for (const path of [app, hashOld, hashNew, sandbox, plugin]) mkdirSync(join(path, '..'), { recursive: true });
      const files = new Set([app, hashOld, hashNew, sandbox, plugin]);
      const versions = new Map([
        [app, 'codex-cli 0.180.0-alpha.5.1'],
        [hashOld, 'codex-cli 0.130.0-alpha.5'],
        [hashNew, 'codex-cli 0.167.0-alpha.3.2'],
        [sandbox, 'codex-cli 0.171.0-alpha.13.2'],
        [plugin, 'codex-cli 0.166.0-alpha.5.1'],
      ]);
      const hosts = new Set([
        join(app, '..', 'codex-code-mode-host.exe'),
        join(hashNew, '..', 'codex-code-mode-host.exe'),
        join(plugin, '..', 'codex-code-mode-host.exe'),
      ]);
      const binRoot = join(local, 'OpenAI', 'Codex', 'bin');
      const env = { LOCALAPPDATA: local, USERPROFILE: home, PATH: 'C:\\nao-existe' };
      expect(findCodexBin(env, (path) => files.has(path), {
        platform: 'win32',
        appBinaries: [app],
        readDir: (dir) => dir === binRoot ? ['old', 'new'] : [],
        exists: (path) => hosts.has(path),
        versionText: (path) => versions.get(path),
      })).toBe(app);
      // Sem o app/0.180, o hash 0.167 com host ganha do plugin 0.166 e do sandbox 0.171 sem host.
      expect(findCodexBin(env, (path) => files.has(path), {
        platform: 'win32',
        appBinaries: [],
        readDir: (dir) => dir === binRoot ? ['old', 'new'] : [],
        exists: (path) => hosts.has(path),
        versionText: (path) => versions.get(path),
      })).toBe(hashNew);
    } finally {
      tmp.cleanup();
    }
  });

  it('descarta candidato automático sem codex-code-mode-host.exe', () => {
    const tmp = tempDir();
    try {
      const home = join(tmp.dir, 'home');
      const sandbox = join(home, '.codex', '.sandbox-bin', 'codex.exe');
      mkdirSync(join(sandbox, '..'), { recursive: true });
      writeFileSync(sandbox, '');
      const env = { USERPROFILE: home, PATH: '' };
      expect(findCodexBin(env, (path) => path === sandbox, {
        platform: 'win32',
        appBinaries: [],
        readDir: () => [],
        exists: () => false,
        versionText: () => 'codex-cli 0.171.0-alpha.13.2',
      })).toBeUndefined();
    } finally {
      tmp.cleanup();
    }
  });

  it('FX_CODEX_BIN explícito continua tendo prioridade quando é executável', () => {
    const tmp = tempDir();
    try {
      const explicit = join(tmp.dir, 'meu-codex.exe');
      writeFileSync(explicit, '');
      expect(findCodexBin({ FX_CODEX_BIN: explicit, PATH: '' }, (path) => path === explicit)).toBe(explicit);
      expect(findCodexBin({ FX_CODEX_BIN: join(tmp.dir, 'nada.exe'), PATH: tmp.dir }, (path) => path === explicit)).toBeUndefined();
    } finally {
      tmp.cleanup();
    }
  });

  it('pontua versões sem confundir pré-lançamento com versão final', () => {
    expect(codexVersionScore('codex-cli 0.180.0-alpha.5.1')).toBeGreaterThan(codexVersionScore('codex-cli 0.171.0-alpha.13.2'));
    expect(codexVersionScore('codex-cli 0.180.0')).toBeGreaterThan(codexVersionScore('codex-cli 0.180.0-alpha.1'));
    expect(codexVersionScore('sem versão')).toBe(-1);
  });
});
