// Guarda anti-janelas de console no Windows.
//
// Todo processo de console filho do FX (Node, PowerShell, git, tasklist, claude,
// codex, tailscale...) precisa nascer oculto:
// - Node:  spawn/execFile/execSync/spawnSync com `windowsHide: true`;
// - .ps1:  `Start-Process -WindowStyle Hidden` e, em ProcessStartInfo, `CreateNoWindow = $true`;
// - tarefas agendadas do FX: ação com `-WindowStyle Hidden`.
//
// Este verificador roda no `npm test` (server/test/windows-hide.test.ts) e antes do
// `build:server`. Se uma atualização futura esquecer a opção, build e testes falham
// aqui, com arquivo:linha e a correção sugerida. Exceções legítimas ficam na
// ALLOWLIST abaixo, com o motivo — se o trecho mudar, a exceção deixa de casar e o
// verificador volta a gritar.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Trechos que podem abrir janela de propósito (ou onde a opção não se aplica). */
export const ALLOWLIST = [
  {
    file: 'app/scripts/docker-up.ts',
    snippet: "spawnSync('docker', ['compose'",
    reason: 'CLI interativo: `docker compose` com stdio inherit de propósito',
  },
  {
    file: 'app/scripts/remote-setup.ts',
    snippet: 'launchctl',
    reason: 'somente macOS: windowsHide é ignorado fora do Windows',
  },
  {
    file: 'app/scripts/remote-setup.ts',
    snippet: 'systemctl',
    reason: 'somente Linux: windowsHide é ignorado fora do Windows',
  },
  {
    file: 'scripts/reforcar-worker.bat',
    snippet: 'powershell',
    reason: 'ferramenta manual de administrador (interativa, com pausa)',
  },
];

const SKIP_DIRS = new Set(['node_modules', 'dist', 'data', '.git']);
const SPAWN_FNS = new Set(['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync']);

/** Caminho relativo à raiz do FX, com barras normais (a allowlist usa sempre assim). */
function relOf(root, file) {
  return relative(root, file).split(sep).join('/');
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function isTestFile(file) {
  const base = file.split(sep).pop() ?? '';
  return /\.test\.[cm]?[jt]sx?$/.test(base) || file.split(sep).includes('test');
}

/** Apaga comentários preservando linhas/colunas (troca por espaços), sem tocar em strings. */
function stripComments(src) {
  let out = '';
  let i = 0;
  let state = 'code'; // code | single | double | template | line | block
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1] ?? '';
    if (state === 'code') {
      if (c === '/' && n === '/') { out += '  '; i += 2; state = 'line'; continue; }
      if (c === '/' && n === '*') { out += '  '; i += 2; state = 'block'; continue; }
      if (c === "'") state = 'single';
      else if (c === '"') state = 'double';
      else if (c === '`') state = 'template';
      out += c; i += 1; continue;
    }
    if (state === 'line') {
      out += c === '\n' ? '\n' : ' ';
      if (c === '\n') state = 'code';
      i += 1; continue;
    }
    if (state === 'block') {
      if (c === '*' && n === '/') { out += '  '; i += 2; state = 'code'; continue; }
      out += c === '\n' ? '\n' : ' '; i += 1; continue;
    }
    // dentro de string/template: copia, respeitando escape
    out += c;
    if (c === '\\') { out += n; i += 2; continue; }
    if ((state === 'single' && c === "'") || (state === 'double' && c === '"') || (state === 'template' && c === '`')) state = 'code';
    i += 1;
  }
  return out;
}

/** Índice do `)` que fecha o `(` em `openIdx` (respeita strings); -1 se não fechar. */
function matchingParen(src, openIdx) {
  let depth = 0;
  let state = 'code';
  for (let i = openIdx; i < src.length; i += 1) {
    const c = src[i];
    if (state !== 'code') {
      if (c === '\\') { i += 1; continue; }
      if ((state === 'single' && c === "'") || (state === 'double' && c === '"') || (state === 'template' && c === '`')) state = 'code';
      continue;
    }
    if (c === "'") state = 'single';
    else if (c === '"') state = 'double';
    else if (c === '`') state = 'template';
    else if (c === '(') depth += 1;
    else if (c === ')') { depth -= 1; if (depth === 0) return i; }
  }
  return -1;
}

function lineOf(src, idx) {
  let line = 1;
  for (let i = 0; i < idx; i += 1) if (src[i] === '\n') line += 1;
  return line;
}

/** Nomes locais que são spawn/exec de verdade (importados de child_process) neste arquivo. */
function childProcessAliases(src) {
  const fns = new Map(); // nome local -> nome original
  const namespaces = new Set();
  const fromModule = /from\s+['"](?:node:)?child_process['"]/;
  const requireModule = /require\(\s*['"](?:node:)?child_process['"]\s*\)/;
  if (!fromModule.test(src) && !requireModule.test(src)) return { fns, namespaces };
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"](?:node:)?child_process['"]/g)) {
    for (const part of m[1].split(',')) {
      const bits = part.trim().split(/\s+as\s+/);
      const orig = (bits[0] ?? '').trim();
      const local = (bits[1] ?? orig).trim();
      if (SPAWN_FNS.has(orig) && local) fns.set(local, orig);
    }
  }
  for (const m of src.matchAll(/import\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s+from\s*['"](?:node:)?child_process['"]/g)) namespaces.add(m[1]);
  for (const m of src.matchAll(/import\s+([A-Za-z_$][\w$]*)\s+from\s*['"](?:node:)?child_process['"]/g)) namespaces.add(m[1]);
  for (const m of src.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\(\s*['"](?:node:)?child_process['"]\s*\)/g)) {
    for (const part of m[1].split(',')) {
      const bits = part.trim().split(/\s*:\s*/);
      const orig = (bits[0] ?? '').trim();
      const local = (bits[1] ?? orig).trim();
      if (SPAWN_FNS.has(orig) && local) fns.set(local, orig);
    }
  }
  for (const m of src.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*require\(\s*['"](?:node:)?child_process['"]\s*\)/g)) namespaces.add(m[1]);
  return { fns, namespaces };
}

/** Identificadores de objeto de opções que já nascem com windowsHide: true neste arquivo. */
function hiddenOptionIdents(src) {
  const idents = new Set();
  for (const m of src.matchAll(/(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*\{/g)) {
    const open = src.indexOf('{', m.index);
    let depth = 0;
    let end = -1;
    for (let i = open; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') { depth -= 1; if (depth === 0) { end = i; break; } }
    }
    if (end > 0 && /windowsHide\s*:\s*true/.test(src.slice(open, end + 1))) idents.add(m[1]);
  }
  return idents;
}

function checkJsFile(root, file, text, violations) {
  if (!text.includes('child_process')) return;
  const clean = stripComments(text);
  const { fns, namespaces } = childProcessAliases(clean);
  if (fns.size === 0 && namespaces.size === 0) return;
  const hiddenIdents = hiddenOptionIdents(clean);
  const callRe = /(?<![\w$.])(?:([A-Za-z_$][\w$]*)\.)?([A-Za-z_$][\w$]*)\s*\(/g;
  for (const m of clean.matchAll(callRe)) {
    const [, ns, name] = m;
    const isDirect = !ns && fns.has(name);
    const isNamespaced = ns && namespaces.has(ns) && SPAWN_FNS.has(name);
    if (!isDirect && !isNamespaced) continue;
    const openIdx = clean.indexOf('(', m.index);
    const closeIdx = matchingParen(clean, openIdx);
    if (closeIdx < 0) continue;
    const callText = clean.slice(m.index, closeIdx + 1);
    if (/windowsHide\s*:\s*false/.test(callText)) {
      violations.push({ file: relOf(root, file), line: lineOf(clean, m.index), kind: 'spawn visível', text: callText.replace(/\s+/g, ' ').slice(0, 160), hint: 'Janela visível de propósito? Se for mesmo necessário, registre a exceção na ALLOWLIST de scripts/check-windows-hide.mjs.' });
      continue;
    }
    if (/windowsHide\s*:\s*true/.test(callText)) continue;
    const usesHiddenOpts = [...hiddenIdents].some((id) => new RegExp(`\\b${id.replace(/[.*+?^${'{}'}()|[\]\\]/g, '\\$&')}\\b`).test(callText));
    if (usesHiddenOpts) continue;
    violations.push({
      file: relOf(root, file),
      line: lineOf(clean, m.index),
      kind: 'spawn sem windowsHide:true',
      text: callText.replace(/\s+/g, ' ').slice(0, 160),
      hint: "adicione `windowsHide: true` às opções (ou a uma exceção justificada na ALLOWLIST)",
    });
  }
}

/** Linhas lógicas do PowerShell (linha terminada em backtick continua na próxima). */
function logicalPsLines(text) {
  const physical = text.split(/\r?\n/);
  const out = [];
  let buf = '';
  let start = 1;
  physical.forEach((line, idx) => {
    if (buf === '') start = idx + 1;
    const cont = /`\s*$/.test(line);
    buf += (buf ? ' ' : '') + line.replace(/`\s*$/, '').trim();
    if (!cont) { out.push({ line: start, text: buf }); buf = ''; }
  });
  if (buf) out.push({ line: start, text: buf });
  return out;
}

function checkPsFile(root, file, text, violations) {
  const rel = relOf(root, file);
  for (const { line, text: stmt } of logicalPsLines(text)) {
    const push = (kind, hint) => violations.push({ file: rel, line, kind, text: stmt.replace(/\s+/g, ' ').slice(0, 160), hint });
    if (/Start-Process\b/i.test(stmt) && !/-WindowStyle\s+Hidden/i.test(stmt)) {
      push('Start-Process sem -WindowStyle Hidden', 'adicione `-WindowStyle Hidden`');
    }
    if (/New-ScheduledTaskAction\b/i.test(stmt) && /powershell/i.test(stmt) && !/-WindowStyle\s+Hidden/i.test(stmt)) {
      push('tarefa agendada sem -WindowStyle Hidden', 'inclua `-WindowStyle Hidden` na Argument da ação');
    }
  }
  const physical = text.split(/\r?\n/);
  physical.forEach((lineText, idx) => {
    const m = lineText.match(/\$([A-Za-z_]\w*)\s*=\s*\[Diagnostics\.ProcessStartInfo\]::new/i)
      ?? lineText.match(/\$([A-Za-z_]\w*)\.StartInfo\s*=\s*\[Diagnostics\.ProcessStartInfo\]::new/i);
    if (!m) return;
    const window = physical.slice(idx + 1, idx + 11).join('\n');
    if (new RegExp(`\\$${m[1]}\\.(?:StartInfo\\.)?CreateNoWindow\\s*=\\s*\\$true`, 'i').test(window)) return;
    violations.push({
      file: rel,
      line: idx + 1,
      kind: 'ProcessStartInfo sem CreateNoWindow',
      text: lineText.trim().slice(0, 160),
      hint: `adicione \`$${m[1]}.CreateNoWindow = $true\` logo após criar o ProcessStartInfo`,
    });
  });
}

function checkBatFile(root, file, text, violations) {
  const rel = relOf(root, file);
  text.split(/\r?\n/).forEach((lineText, idx) => {
    if (/^\s*(@echo|rem\b|::)/i.test(lineText)) return;
    if (/\b(powershell|pwsh|cmd)(\.exe)?\b/i.test(lineText)) {
      violations.push({
        file: rel,
        line: idx + 1,
        kind: 'console em .bat',
        text: lineText.trim().slice(0, 160),
        hint: 'arquivo .bat de execução automática precisa rodar oculto (allowlist só para ferramenta manual interativa)',
      });
    }
  });
}

function checkVbsFile(root, file, text, violations) {
  const rel = relOf(root, file);
  text.split(/\r?\n/).forEach((lineText, idx) => {
    if (/\.Run\s*\(/.test(lineText) && !/,\s*0\s*[,)]/.test(lineText)) {
      violations.push({
        file: rel,
        line: idx + 1,
        kind: 'WScript Run sem janela oculta (0)',
        text: lineText.trim().slice(0, 160),
        hint: 'use shell.Run(cmd, 0, True) para lançar sem janela',
      });
    }
  });
}

/**
 * Varre a raiz do FX (que contém `app/` e `scripts/`) e devolve as violações.
 * @param {string} fxRoot
 */
export function collectViolations(fxRoot) {
  const root = resolve(fxRoot);
  const dirs = ['app/server', 'app/scripts', 'app/workers', 'app/mod', 'scripts'].map((d) => join(root, ...d.split('/')));
  const violations = [];
  let scanned = 0;
  for (const dir of dirs) {
    for (const file of walk(dir)) {
      if (isTestFile(file)) continue;
      const lower = file.toLowerCase();
      const isJs = /\.[cm]?[jt]sx?$/.test(lower);
      const isPs = lower.endsWith('.ps1');
      const isBat = /\.(bat|cmd)$/.test(lower);
      const isVbs = lower.endsWith('.vbs');
      if (!isJs && !isPs && !isBat && !isVbs) continue;
      scanned += 1;
      const text = readFileSync(file, 'utf8');
      if (isJs) checkJsFile(root, file, text, violations);
      else if (isPs) checkPsFile(root, file, text, violations);
      else if (isVbs) checkVbsFile(root, file, text, violations);
      else checkBatFile(root, file, text, violations);
    }
  }
  const kept = violations.filter((v) => !ALLOWLIST.some((a) => a.file === v.file && v.text.includes(a.snippet)));
  return { violations: kept, scanned };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const rootFlag = process.argv.indexOf('--root');
  const fxRoot = rootFlag >= 0 && process.argv[rootFlag + 1]
    ? resolve(process.argv[rootFlag + 1])
    : resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const { violations, scanned } = collectViolations(fxRoot);
  if (violations.length > 0) {
    console.error(`JANELA DE CONSOLE: ${violations.length} ponto(s) sem ocultação no Windows:`);
    for (const v of violations) {
      console.error(`  ${v.file}:${v.line} [${v.kind}] ${v.text}`);
      console.error(`    -> ${v.hint}`);
    }
    process.exit(1);
  }
  console.log(`check:janelas OK — ${scanned} arquivo(s) verificados, nenhum spawn visível fora da allowlist.`);
}
