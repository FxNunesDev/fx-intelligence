// Resolvedor único do binário Codex usado pelo painel: catálogo, exec, abertura de janela, fila (codex queue)
// e app-server. No Windows, prioriza o aplicativo instalado (processo em execução/Appx/registro) e os CLIs em
// %LOCALAPPDATA%\OpenAI\Codex\bin, pontua pela versão e exige o codex-code-mode-host.exe ao lado do executável.
import { execFileSync } from 'node:child_process';
import { accessSync, constants, existsSync, readdirSync, statSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join } from 'node:path';

export const CODEX_BIN_NAME = process.platform === 'win32' ? 'codex.exe' : 'codex';
export const CODEX_HOST_NAME = process.platform === 'win32' ? 'codex-code-mode-host.exe' : 'codex-code-mode-host';

export interface CodexBinProbe {
  platform?: NodeJS.Platform;
  isExecutable?: (path: string) => boolean;
  versionText?: (path: string) => string | undefined;
  exists?: (path: string) => boolean;
  hasHost?: (path: string) => boolean;
  readDir?: (path: string) => string[];
  /** Candidatos adicionais (testes ou integrações); somam-se aos caminhos padrão. */
  appBinaries?: string[];
}

export function canExecute(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Texto de `codex --version`; undefined em falha/inexistente. */
export function codexVersionText(bin: string, platform: NodeJS.Platform = process.platform): string | undefined {
  if (platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(bin)) return undefined;
  try {
    const out = execFileSync(bin, ['--version'], {
      encoding: 'utf8',
      timeout: 4_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return String(out).split(/\r?\n/).map((line) => line.trim()).find(Boolean);
  } catch {
    return undefined;
  }
}

/** Pontuação comparável de versão (`0.180.0-alpha` > `0.171.0`); -1 = texto inválido. */
export function codexVersionScore(text: string | undefined): number {
  const match = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.\-]+))?/.exec(text ?? '');
  if (!match) return -1;
  const score = Number(match[1]) * 1_000_000 + Number(match[2]) * 1_000 + Number(match[3]);
  return score + (match[4] ? 0 : 0.5);
}

let appCache: { at: number; bins: string[] } | undefined;

/** Caminho do Codex do app/ChatGPT no Windows, sem listar Program Files\WindowsApps (acesso negado). */
export function windowsCodexAppBins(): string[] {
  if (process.platform !== 'win32') return [];
  if (appCache && Date.now() - appCache.at < 60_000) return appCache.bins;
  const script = [
    "$ErrorActionPreference='SilentlyContinue'",
    '$paths=@()',
    "try { $paths += @(Get-CimInstance Win32_Process | Where-Object { $_.Name -eq 'codex.exe' } | ForEach-Object { $_.ExecutablePath }) } catch {}",
    "try { $paths += @(Get-AppxPackage -Name 'OpenAI.Codex' | ForEach-Object { if ($_.InstallLocation) { Join-Path $_.InstallLocation 'app\\resources\\codex.exe' } }) } catch {}",
    "try { $paths += @(Get-ChildItem 'HKCU:\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\Repository\\Packages' -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -like 'OpenAI.Codex_*' } | ForEach-Object { $root=(Get-ItemProperty -LiteralPath $_.PSPath).PackageRootFolder; if ($root) { Join-Path $root 'app\\resources\\codex.exe' } }) } catch {}",
    '$paths | Where-Object { $_ } | Select-Object -Unique',
  ].join('; ');
  let bins: string[] = [];
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
      timeout: 6_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    bins = String(out).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  } catch {
    bins = [];
  }
  appCache = { at: Date.now(), bins };
  return bins;
}

function readDirSafe(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function existsFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/**
 * Binário do Codex: FX_CODEX_BIN (se for executável) ou o melhor candidato instalado.
 * No Windows, candidatos automáticos sem codex-code-mode-host.exe são descartados; a versão mais nova vence.
 */
export function findCodexBin(env: NodeJS.ProcessEnv, isExecutable: (p: string) => boolean = canExecute, probe: CodexBinProbe = {}): string | undefined {
  const explicit = env.FX_CODEX_BIN?.trim();
  if (explicit) return isExecutable(explicit) ? explicit : undefined;

  const platform = probe.platform ?? process.platform;
  const isExec = probe.isExecutable ?? isExecutable;
  const exists = probe.exists ?? existsFile;
  const versionText = probe.versionText ?? ((path: string) => codexVersionText(path, platform));
  const readDir = probe.readDir ?? readDirSafe;
  const home = env.HOME?.trim() || env.USERPROFILE?.trim();
  const candidates: string[] = [];
  const add = (path: string | undefined | null): void => {
    if (path && !candidates.includes(path)) candidates.push(path);
  };

  if (platform === 'win32') {
    const appBins = probe.appBinaries ?? (env === process.env ? windowsCodexAppBins() : []);
    for (const bin of appBins) add(bin);
    const localAppData = env.LOCALAPPDATA?.trim() || (home ? join(home, 'AppData', 'Local') : '');
    if (localAppData) {
      const binRoot = join(localAppData, 'OpenAI', 'Codex', 'bin');
      add(join(binRoot, CODEX_BIN_NAME));
      for (const name of readDir(binRoot).sort().reverse()) add(join(binRoot, name, CODEX_BIN_NAME));
    }
  }
  if (home) {
    add(join(home, '.codex', '.sandbox-bin', CODEX_BIN_NAME));
    add(join(home, '.codex', 'plugins', '.plugin-appserver', CODEX_BIN_NAME));
  }
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir || !isAbsolute(dir)) continue;
    add(join(dir, CODEX_BIN_NAME));
  }

  const executable = candidates.filter((path) => isExec(path));
  const hasHost = probe.hasHost ?? ((path: string) => platform !== 'win32' || exists(join(dirname(path), CODEX_HOST_NAME)));
  const pool = platform === 'win32' ? executable.filter((path) => hasHost(path)) : executable;
  if (!pool.length) return undefined;

  let best: string | undefined;
  let bestScore = -1;
  for (const path of pool) {
    const text = versionText(path);
    let score = codexVersionScore(text);
    if (score < 0) continue;
    if (!/[\\/]\.sandbox-bin[\\/]/i.test(path)) score += 0.2;
    if (!/\.(cmd|bat|ps1)$/i.test(path)) score += 0.1;
    if (score > bestScore) {
      best = path;
      bestScore = score;
    }
  }
  // Binários falsos dos testes podem não responder a --version; preserva o primeiro candidato válido.
  return best ?? pool[0];
}
