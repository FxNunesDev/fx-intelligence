// Capturas do README com dados fictícios: a página roda no modo demonstração (?mock=1) e toda chamada a /api é
// respondida aqui, então nada do computador de quem executa aparece nas imagens.
// Uso: npm run dev:client   e, em outro terminal,   node scripts/fx-shots.mjs [--url http://localhost:5173] [--channel msedge]
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const base = arg('url', 'http://localhost:5173');
const out = arg('out', 'docs/screenshots');
const channel = arg('channel', undefined);

const now = Date.now();
const min = 60_000;
const hour = 60 * min;

const workers = [
  { id: 'srv', nodeId: 'demo-srv', name: 'SERVIDOR', address: '100.64.0.10', os: 'Windows', version: '1.1.112', opencode: '2.x', status: 'online', lastSeen: now, currentTasks: [], models: [], sessions: [] },
  { id: 'pc2', nodeId: 'demo-pc2', name: 'PC-ESCRITORIO', address: '100.64.0.11', os: 'Windows', version: '1.1.112', opencode: '2.x', status: 'online', lastSeen: now, currentTasks: [], models: [], sessions: [] },
];

const director = (id, pcName, name, thread, delegations) => ({
  id, pc: id, pcName, name, engine: 'codex', modelID: 'gpt-5.5-codex', effort: 'medium', mode: 'plan', directory: 'C:\\Projetos',
  ref: { kind: 'local-codex', threadId: `demo-${id}`, directory: 'C:\\Projetos' }, thread, delegations, economy: true,
  autonomy: 'confirm', unread: 0, createdAt: now - 48 * hour, updatedAt: now - 2 * min,
});
const delegation = (id, targetName, projectName, status, instruction, summary) => ({
  id, targetKey: id, targetKind: 'local-codex', targetName, project: `C:\\Projetos\\${projectName}`, projectName, instruction,
  complexity: 'simple', status, auto: false, round: 1, chainId: id, createdAt: now - 20 * min, startedAt: now - 19 * min,
  ...(summary ? { finishedAt: now - 6 * min, summary, result: summary } : {}),
});
const directors = [
  director('local', 'NOTEBOOK', 'Atlas', [
    { role: 'ceo', text: 'O relatório diário está saindo com datas trocadas. Quem pode ver isso?', at: now - 22 * min },
    { role: 'director', text: 'O projeto data-pipeline é do Luan. Vou pedir a correção com teste e volto com o resultado.', at: now - 21 * min },
    { role: 'agent', author: 'Luan', kind: 'return', text: 'Datas normalizadas para ISO 8601 em ingest.py. 42 testes passaram. Sem mudança no formato do arquivo final.', at: now - 6 * min },
    { role: 'director', text: 'Resolvido: a causa era o formato regional na leitura. Correção testada; falta só a sua aprovação para publicar.', at: now - 5 * min },
  ], [
    delegation('d1', 'Luan', 'data-pipeline', 'done', 'Corrigir a leitura de datas e cobrir com teste.', 'Datas normalizadas; 42 testes passaram.'),
  ]),
  director('srv', 'SERVIDOR', 'Orion', [], []),
];

const automation = (id, computerId, computerName, taskName, projectName, technicalStatus, businessStatus, ago, next, extra = {}) => ({
  id, computerId, computerName, taskName, taskPath: '\\Demo\\', projectName, enabled: technicalStatus !== 'disabled', state: 'Ready',
  lastRunAt: now - ago * min, nextRunAt: now + next * min, lastResultCode: technicalStatus === 'error' ? 1 : 0, collectedAt: now - min,
  online: true, stale: false, source: 'windows-scheduler', technicalStatus, businessStatus, relevance: 'relevant', classification: 'auto',
  frequency: 'Diária', triggerSummary: 'Todos os dias', criteriaCount: businessStatus === 'unknown' ? 0 : 1, ...extra,
});
const tasks = [
  automation('a1', 'local', 'NOTEBOOK', 'Relatorio diario', 'data-pipeline', 'ok', 'verified-ok', 35, 1405),
  automation('a2', 'local', 'NOTEBOOK', 'Backup do catalogo', 'catalogo-api', 'ok', 'evidence-expired', 90, 1350, { businessReason: 'too-old' }),
  automation('a3', 'srv', 'SERVIDOR', 'Sincronizar estoque', 'loja-virtual', 'error', 'verified-failed', 12, 48, { businessReason: 'missing' }),
  automation('a4', 'srv', 'SERVIDOR', 'Publicar indices', 'busca', 'scheduled', 'unknown', 240, 20),
];
const computer = (id, name, kind, taskCount) => ({ id, name, kind, online: true, stale: false, lastSeen: now, lastCollectedAt: now - min, collectorAvailable: true, version: '1.1.112', taskCount, candidateCount: 0 });
const automations = {
  generatedAt: now, updatedAt: now - min, staleAfterMs: 15 * min, refresh: { running: false, lastFullAt: now - min },
  computers: [computer('local', 'NOTEBOOK', 'local', 2), computer('srv', 'SERVIDOR', 'worker', 2)], tasks,
  summary: { total: 4, running: 0, scheduled: 1, error: 1, disabled: 0, neverRun: 0, unknown: 0, computersTotal: 2, computersOnline: 2, stale: 0, businessVerified: 1, businessFailed: 1, businessUnknown: 1, businessExpired: 1 },
  attention: [
    { kind: 'task-error', severity: 'error', computerId: 'srv', computerName: 'SERVIDOR', taskId: 'a3', taskName: 'Sincronizar estoque', resultCode: 1 },
    { kind: 'business-expired', severity: 'warning', computerId: 'local', computerName: 'NOTEBOOK', taskId: 'a2', taskName: 'Backup do catalogo', evidenceReason: 'too-old' },
  ],
  hiddenCandidates: 0,
};

const answers = [
  [/^\/api\/directors$/, { directors, queues: {} }],
  [/^\/api\/fx-workers$/, { workers }],
  [/^\/api\/fx-workers\/[^/]+\/tasks$/, { tasks: [] }],
  [/^\/api\/project-docs$/, { docs: [] }],
  [/^\/api\/automations$/, automations],
];

mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ headless: true, ...(channel ? { channel } : {}) });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
page.on('pageerror', (error) => console.error('[pageerror]', error.message));
await page.addInitScript(() => localStorage.setItem('fx-intelligence:locale', 'pt-BR'));
// Só o caminho /api/ da origem: os módulos do Vite também podem ter "api" no nome.
await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
  const path = new URL(route.request().url()).pathname;
  const hit = answers.find(([re]) => re.test(path));
  return route.fulfill({ status: hit ? 200 : 503, contentType: 'application/json', body: JSON.stringify(hit ? hit[1] : { ok: false }) });
});
await page.goto(`${base}/?mock=1&speed=3&seed=7&hora=14:30`, { waitUntil: 'load' });
await page.waitForTimeout(9000);

const click = (name) => page.getByRole('button', { name }).first().click({ timeout: 5000 });
const shot = async (file) => {
  await page.waitForTimeout(900);
  await page.screenshot({ path: `${out}/${file}.png` });
  console.log('salvo:', `${out}/${file}.png`);
};
await shot('fx-diretoria');
await click('Fechar Diretoria').catch(() => {});
await shot('fx-escritorio');
await page.locator('button', { hasText: /automações/i }).first().click({ timeout: 5000 });
await shot('fx-automacoes');
await browser.close();
