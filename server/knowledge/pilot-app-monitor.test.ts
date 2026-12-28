// Validação isolada do piloto APP_MONITOR/SRV.
// Usa o JSON de escopo real das 8 notas, mas todo o conteúdo é sintético em diretório temporário.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { parseScopeConfig } from './scope';
import { KnowledgeStore } from './store';

const cleanups: Array<() => void> = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

const SCOPE_FILE = fileURLToPath(new URL('../../docs/pilotos/FX-KNOWLEDGE-04-ESCOPO-APP_MONITOR.json', import.meta.url));
const HAS_PILOT_DOCS = existsSync(SCOPE_FILE);

const NOTES: Array<{ path: string; title: string; body: string; query: string }> = [
  {
    path: 'Empresa Modelo/SRV/Docs/APP_MONITOR/docs/04_CLASSIFICACAO_DE_EVENTOS.md',
    title: '04 — Classificação de Eventos',
    body: 'Classificação de eventos do APP_Monitor: entrada, saída e alerta crítico. Authorization: Bearer token-super-secreto-123. senha: senha-super-secreta-456.',
    query: 'classificação de eventos',
  },
  {
    path: 'Empresa Modelo/SRV/Docs/APP_MONITOR/docs/05_POLITICA_DE_ALERTAS.md',
    title: '05 — Política de Alertas',
    body: 'Política de alertas: níveis informação, atenção e crítico; escalonamento e silenciamento de alertas.',
    query: 'política de alertas',
  },
  {
    path: 'Empresa Modelo/SRV/Docs/APP_MONITOR/docs/08_ROADMAP.md',
    title: '08 — Roadmap',
    body: 'Roadmap do APP_Monitor: fases de implantação, integrações e capacidades homologadas.',
    query: 'roadmap',
  },
  {
    path: 'Empresa Modelo/SRV/Docs/APP_MONITOR/docs/ARQUITETURA_DISTRIBUIDA.md',
    title: 'Arquitetura Distribuída',
    body: 'Arquitetura distribuída: camadas de coleta, central operacional e fluxo de eventos.',
    query: 'arquitetura distribuída',
  },
  {
    path: 'Empresa Modelo/SRV/Docs/APP_MONITOR/docs/CATALOGO_ALERTAS.md',
    title: 'Catálogo Oficial de Alertas',
    body: 'Catálogo de alertas: mapeamento de evento para nível de alerta e severidade.',
    query: 'catálogo de alertas',
  },
  {
    path: 'Empresa Modelo/SRV/Docs/APP_MONITOR/instalacao/CHECKLIST_PRE_REQUISITOS.md',
    title: 'Checklist de Pré-Requisitos',
    body: 'Checklist de pré-requisitos de instalação do APP_Monitor.',
    query: 'checklist de pré-requisitos',
  },
  {
    path: 'Empresa Modelo/SRV/Docs/APP_MONITOR/instalacao/PLANO_DE_ROLLBACK.md',
    title: 'Plano de Rollback da Instalação',
    body: 'Plano de rollback da instalação e restauração do serviço.',
    query: 'plano de rollback',
  },
  {
    path: 'Empresa Modelo/SRV/Docs/APP_MONITOR/instalacao/README_INSTALACAO.md',
    title: 'Instalação do APP Monitor',
    body: 'Guia de instalação do APP_Monitor e etapas de validação.',
    query: 'guia de instalação do app monitor',
  },
];

function write(root: string, rel: string, content: string): string {
  const full = join(root, ...rel.split('/'));
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
  return full;
}

function fixture() {
  const tmp = tempDir('fx-knowledge-pilot-');
  cleanups.push(tmp.cleanup);
  const root = join(tmp.dir, 'vault');
  mkdirSync(root, { recursive: true });
  const rawScope = JSON.parse(readFileSync(SCOPE_FILE, 'utf8')) as Record<string, unknown>;
  const scopeConfig = parseScopeConfig(rawScope);
  for (const rule of scopeConfig.scopes) rule.allowedDestinations = ['codex:codex:test'];
  const allowedPaths = scopeConfig.scopes.map((scope) => scope.path);
  for (const note of NOTES) {
    write(root, note.path, `# ${note.title}\n${note.body}`);
  }
  // Iscas sintéticas: irmã fora da allowlist, caminho negado, restrita, outro projeto e arquivo sensível.
  write(root, 'Empresa Modelo/SRV/Docs/APP_MONITOR/docs/NAO_AUTORIZADA.md', '# Não autorizada\ntermoiscaunico');
  write(root, 'Empresa Modelo/SRV/Docs/APP_MONITOR/docs/POLITICA_EMAIL.md', '# Política de e-mail\ntermonegadounico');
  write(root, 'Empresa Modelo/SRV/Docs/APP_MONITOR/docs/restrita/segredo.md', '---\nsensibilidade: restrito\n---\n# Restrita\ntermorestritounico');
  write(root, 'Outro/nota.md', '# Outro projeto\ntermooutroprojetounico');
  const store = new KnowledgeStore({ enabled: true, root, scopeConfig });
  return { root, store, allowedPaths };
}

describe.skipIf(!HAS_PILOT_DOCS)('piloto APP_MONITOR/SRV com as 8 notas autorizadas', () => {
  it('indexa somente as 8 notas da allowlist real e preserva o cofre', () => {
    const { root, store, allowedPaths } = fixture();
    expect(allowedPaths).toHaveLength(8);
    const status = store.status();
    expect(status).toMatchObject({ enabled: true, available: true, rootOk: true, notesIndexed: 8 });
    expect(status.scopes).toEqual(allowedPaths);

    const files = NOTES.map((note) => join(root, ...note.path.split('/')));
    const hashesBefore = files.map((file) => createHash('sha256').update(readFileSync(file)).digest('hex'));
    store.search({ q: 'política de alertas', project: 'app_monitor', computer: 'SERVIDOR' });
    store.context({ destination: 'codex:codex:test', q: 'política de alertas', project: 'APP_MONITOR', computer: 'SERVIDOR', economy: true });
    const hashesAfter = files.map((file) => createHash('sha256').update(readFileSync(file)).digest('hex'));
    expect(hashesAfter).toEqual(hashesBefore);
  });

  it('busca por projeto/computador com relevância e limite, sem caminho absoluto', () => {
    const { root, store, allowedPaths } = fixture();
    for (const note of NOTES) {
      const result = store.search({ q: note.query, project: 'app_monitor', computer: 'SERVIDOR', limit: 5 });
      expect(result.available).toBe(true);
      expect(result.results.length).toBeGreaterThanOrEqual(1);
      expect(result.results[0].path).toBe(note.path);
      expect(allowedPaths).toContain(result.results[0].path);
      expect(result.results.every((hit) => allowedPaths.includes(hit.path))).toBe(true);
      expect(JSON.stringify(result)).not.toContain(root);
    }
    const limited = store.search({ q: 'alerta eventos instalação', project: 'APP_MONITOR', computer: 'SERVIDOR', limit: 2 });
    expect(limited.results.length).toBeLessThanOrEqual(2);
    expect(limited.truncated).toBe(true);

    expect(store.search({ q: 'política de alertas', computer: 'NOTEBOOK' }).results).toEqual([]);
    expect(store.search({ q: 'política de alertas', project: 'OUTRO', computer: 'SERVIDOR' }).results).toEqual([]);
    for (const term of ['termoiscaunico', 'termonegadounico', 'termorestritounico', 'termooutroprojetounico']) {
      expect(store.search({ q: term, project: 'APP_MONITOR', computer: 'SERVIDOR' }).results).toEqual([]);
    }
  });

  it('contexto cita apenas notas autorizadas, redige segredos e respeita os limites normal/econômico', () => {
    const { root, store, allowedPaths } = fixture();
    const normal = store.context({ destination: 'codex:codex:test', q: 'política de alertas arquitetura distribuída catálogo', project: 'APP_MONITOR', computer: 'SERVIDOR' });
    expect(normal.available).toBe(true);
    expect(normal.citations.length).toBeGreaterThan(0);
    expect(normal.citations.length).toBeLessThanOrEqual(3);
    expect(normal.text.length).toBeLessThanOrEqual(2_500);
    expect(normal.citations.every((citation) => allowedPaths.includes(citation.path))).toBe(true);
    for (const citation of normal.citations) expect(normal.text).toContain(citation.path);
    expect(JSON.stringify(normal)).not.toContain(root);

    const economy = store.context({ destination: 'codex:codex:test', q: 'política de alertas arquitetura distribuída catálogo', project: 'app_monitor', computer: 'SERVIDOR', economy: true });
    expect(economy.available).toBe(true);
    expect(economy.citations.length).toBeGreaterThan(0);
    expect(economy.citations.length).toBeLessThanOrEqual(2);
    expect(economy.text.length).toBeLessThanOrEqual(1_200);

    const redacted = store.search({ q: 'classificação de eventos', project: 'APP_MONITOR', computer: 'SERVIDOR' });
    expect(redacted.results[0].path).toContain('04_CLASSIFICACAO_DE_EVENTOS.md');
    expect(JSON.stringify(redacted)).not.toContain('token-super-secreto-123');
    expect(JSON.stringify(redacted)).not.toContain('senha-super-secreta-456');
    expect(redacted.results[0].snippet).toContain('[REDIGIDO]');
    const redactedContext = store.context({ destination: 'codex:codex:test', q: 'classificação de eventos', project: 'APP_MONITOR', computer: 'SERVIDOR' });
    expect(JSON.stringify(redactedContext)).not.toContain('token-super-secreto-123');
    expect(JSON.stringify(redactedContext)).not.toContain('senha-super-secreta-456');

    for (const term of ['termoiscaunico', 'termonegadounico', 'termorestritounico', 'termooutroprojetounico']) {
      const isolated = store.context({ destination: 'codex:codex:test', q: term, project: 'APP_MONITOR', computer: 'SERVIDOR' });
      expect(isolated.text).toBe('');
      expect(isolated.citations).toEqual([]);
    }
    expect(store.context({ destination: 'codex:codex:test', q: 'política de alertas', project: 'APP_MONITOR', computer: 'NOTEBOOK' }).text).toBe('');
    expect(store.context({ destination: 'codex:codex:test', q: 'política de alertas', project: 'OUTRO', computer: 'SERVIDOR' }).text).toBe('');
  });

  it('ORION (SRV, econômico) recebe apenas o projeto identificado e nunca escopo não autorizado', () => {
    const { store } = fixture();
    const orion = store.context({ destination: 'codex:codex:test', q: 'No APP_MONITOR, explique a política de alertas', project: 'APP_MONITOR', computer: 'SERVIDOR', economy: true });
    expect(orion.available).toBe(true);
    expect(orion.text).toContain('05_POLITICA_DE_ALERTAS.md');
    expect(orion.citations.every((citation) => citation.project === 'APP_MONITOR' && citation.computer === 'SERVIDOR')).toBe(true);
    expect(orion.text.length).toBeLessThanOrEqual(1_200);
    expect(store.context({ destination: 'codex:codex:test', q: 'No APP_MONITOR, explique a política de alertas', project: 'sigma_reverse', computer: 'SERVIDOR', economy: true }).text).toBe('');
  });
});
