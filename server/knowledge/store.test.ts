import { existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { tempDir } from '../test/fixtures';
import { parseKnowledgeConfig } from './config';
import { redactSecrets } from './redact';
import { buildAllowedTraversalDirs, isAllowedTraversalDir, parseScopeConfig } from './scope';
import { KnowledgeStore, type KnowledgeStoreOptions } from './store';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
  vi.restoreAllMocks();
});

function write(root: string, rel: string, content: string): void {
  const full = join(root, ...rel.split('/'));
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

const SCOPE = {
  scopes: [
    { path: 'projeto-a', project: 'portal_gestor', aliases: ['antecipacao', 'portal'] },
    { path: 'projeto-b', project: 'pedidos_gestor', computer: 'NOTEBOOK' },
    { path: 'SRV', project: 'sigma_reverse', computer: 'SERVIDOR', aliases: ['sigma'] },
    { path: 'Desktop', project: 'locadora_email_reader', computer: 'PC-REMOTO' },
  ],
  deniedPaths: ['projeto-a/restrito'],
  maxResults: 4,
};

function makeVault(): { base: string; root: string; outside: string } {
  const tmp = tempDir('fx-knowledge-');
  cleanups.push(tmp.cleanup);
  const root = join(tmp.dir, 'vault');
  const outside = join(tmp.dir, 'fora');
  mkdirSync(root, { recursive: true });
  mkdirSync(outside, { recursive: true });
  write(root, 'projeto-a/contrato.md', [
    '---',
    'projeto: portal',
    'area: financeiro',
    'tags: [contrato, locadora]',
    'atualizado: 2026-12-18',
    '---',
    '# Contrato de antecipação Locadora',
    'O contrato de antecipação tem cálculo de deságio.',
    'senha: super-segredo-123',
    'token=abc123secretvalue',
    'Authorization: Bearer abcdef123456',
    'Chave sk-1234567890abcdef',
    'CPF 123.456.789-01',
  ].join('\n'));
  write(root, 'projeto-a/resumo.md', '# Resumo financeiro\nConteúdo limpo sobre conciliação e contrato.');
  write(root, 'projeto-b/nota.md', '---\nprojeto: pedidos_gestor\ncomputador: NOTEBOOK\n---\n# Conciliação Gestor\nContrato de conciliação semanal.');
  write(root, 'SRV/nota-srv.md', '---\nprojeto: sigma_reverse\ncomputador: SERVIDOR\n---\n# Faturamento Sigma\nRelatório de faturamento do servidor.');
  write(root, 'Desktop/nota-desktop.md', '---\nprojeto: locadora_email_reader\n---\n# Leitura de e-mails Locadora\nResumo da automação de e-mails.');
  // Pastas restritas/ocultas e arquivo fora do escopo: nunca devem entrar no índice.
  write(root, '.obsidian/config.md', '# Configuração secreta\nsegredo-oculto');
  write(root, '_system/sistema.md', '# Sistema\nsegredo-sistema');
  write(root, '_templates/modelo.md', '# Modelo\nsegredo-template');
  write(root, 'projeto-a/restrito/interno.md', '# Interno\nsegredo-restrito');
  write(root, 'fora/nota.md', '# Fora do escopo\nsegredo-fora-escopo');
  write(root, 'projeto-a/arquivo.txt', 'texto fora do índice segredo-txt');
  write(root, 'projeto-a/sensivel.md', '---\nsensibilidade: restrito\n---\n# Nota restrita\npalavra-restrita');
  write(root, 'projeto-a/credenciais.md', '# Credenciais\ncredencial-sensivel');
  // Link para fora da raiz (arquivo ou pasta) deve ser ignorado.
  const linkTarget = join(outside, 'externo.md');
  writeFileSync(linkTarget, '# Link externo\nconteudo-link-externo-unico', 'utf8');
  try {
    symlinkSync(linkTarget, join(root, 'projeto-a', 'link-externo.md'));
  } catch {
    try {
      symlinkSync(outside, join(root, 'projeto-a', 'link-pasta'), 'junction');
    } catch {
      // Sistema sem permissão para criar link/junction: o teste de caminho externo segue via escopo.
    }
  }
  return { base: tmp.dir, root, outside };
}

function storeFor(root: string, overrides: Partial<KnowledgeStoreOptions> = {}): KnowledgeStore {
  return new KnowledgeStore({
    enabled: true,
    root,
    scopeConfig: SCOPE,
    now: () => 1_700_000_000_000,
    ...overrides,
  });
}

describe('conhecimento Obsidian local', () => {
  it('configuração fica desligada por padrão e liga só com as variáveis explícitas', () => {
    expect(parseKnowledgeConfig({})).toEqual({ enabled: false });
    expect(parseKnowledgeConfig({ FX_KNOWLEDGE_ENABLED: 'true', FX_KNOWLEDGE_ROOT: 'C:\\cofre', FX_KNOWLEDGE_SCOPES_FILE: 'C:\\escopo.json' })).toMatchObject({
      enabled: true,
      root: expect.stringContaining('C:\\cofre'),
      scopesFile: expect.stringContaining('C:\\escopo.json'),
    });
    expect(parseKnowledgeConfig({ FX_KNOWLEDGE_ENABLED: '0', FX_KNOWLEDGE_ROOT: 'C:\\cofre' })).toMatchObject({ enabled: false });
  });

  it('desligado: status e busca não expõem nem indexam nada', () => {
    const { root } = makeVault();
    const store = new KnowledgeStore({ enabled: false, root, scopeConfig: SCOPE });
    expect(store.status()).toMatchObject({ enabled: false, available: false, notesIndexed: 0, reason: 'disabled' });
    expect(store.search({ q: 'contrato' })).toMatchObject({ available: false, reason: 'disabled', results: [], total: 0, truncated: false });
  });

  it('indisponível: raiz ausente, escopo ausente, escopo inválido e raiz removida não derrubam a busca', () => {
    const missingScopes = new KnowledgeStore({ enabled: true, root: makeVault().root });
    expect(missingScopes.status()).toMatchObject({ available: false, reason: 'scopes_missing' });

    const missingRoot = new KnowledgeStore({ enabled: true, root: join(tempDir().dir, 'nao-existe'), scopeConfig: SCOPE });
    expect(missingRoot.status()).toMatchObject({ available: false, reason: 'root_missing' });
    expect(missingRoot.search({ q: 'contrato' })).toMatchObject({ available: false, reason: 'root_missing', results: [] });

    const invalidScopes = new KnowledgeStore({ enabled: true, root: makeVault().root, scopeConfig: { scopes: [{ path: '../fora' }] } });
    expect(invalidScopes.status()).toMatchObject({ available: false, reason: 'scopes_invalid' });

    const tmp = tempDir('fx-knowledge-off-');
    cleanups.push(tmp.cleanup);
    const invalidFile = join(tmp.dir, 'escopo.json');
    writeFileSync(invalidFile, '{ invalido', 'utf8');
    const invalidFileStore = new KnowledgeStore({ enabled: true, root: makeVault().root, scopesFile: invalidFile });
    expect(invalidFileStore.status()).toMatchObject({ available: false, reason: 'scopes_invalid' });

    const { root } = makeVault();
    const store = storeFor(root);
    expect(store.search({ q: 'contrato' }).available).toBe(true);
    rmSync(root, { recursive: true, force: true });
    expect(store.status()).toMatchObject({ available: false, reason: 'root_missing', notesIndexed: 0 });
    expect(store.search({ q: 'contrato' })).toMatchObject({ available: false, reason: 'root_missing', results: [] });
  });

  it('indexa apenas Markdown autorizado e ignora pastas restritas, arquivos sensíveis, não-Markdown e links externos', () => {
    const { root } = makeVault();
    const store = storeFor(root);
    const status = store.status();
    expect(status).toMatchObject({ enabled: true, available: true, rootOk: true, notesIndexed: 5 });
    expect(status.scopes).toEqual(['projeto-a', 'projeto-b', 'SRV', 'Desktop']);
    expect(status.reason).toBeUndefined();

    for (const query of ['segredo-oculto', 'segredo-sistema', 'segredo-template', 'segredo-restrito', 'segredo-fora-escopo', 'segredo-txt', 'palavra-restrita', 'credencial-sensivel', 'conteudo-link-externo-unico']) {
      expect(store.search({ q: query }).results, query).toEqual([]);
    }
  });

  it('busca lexical por projeto e computador, com caminho relativo e snippet redigido', () => {
    const { base, root } = makeVault();
    const store = storeFor(root);
    const hit = store.search({ q: 'antecipação contrato' });
    expect(hit.available).toBe(true);
    expect(hit.results.length).toBeGreaterThan(0);
    expect(hit.results[0]).toMatchObject({ path: 'projeto-a/contrato.md', project: 'portal', confidence: 'high' });
    const payload = JSON.stringify(hit);
    expect(payload).not.toContain(base);
    expect(payload).not.toContain(root);
    expect(payload).not.toContain('super-segredo-123');
    expect(payload).not.toContain('abc123secretvalue');
    expect(payload).not.toContain('abcdef123456');
    expect(payload).not.toContain('sk-1234567890abcdef');
    expect(payload).not.toContain('123.456.789-01');
    expect(hit.results[0].snippet).toContain('[REDIGIDO]');

    expect(store.search({ q: 'contrato', project: 'antecipacao' }).results.some((r) => r.path === 'projeto-a/contrato.md')).toBe(true);
    expect(store.search({ q: 'faturamento', project: 'sigma', computer: 'SERVIDOR' }).results.map((r) => r.path)).toEqual(['SRV/nota-srv.md']);
    expect(store.search({ q: 'conciliação', project: 'pedidos_gestor', computer: 'NOTEBOOK' }).results.map((r) => r.path)).toEqual(['projeto-b/nota.md']);
    expect(store.search({ q: 'faturamento', computer: 'NOTEBOOK' }).results).toEqual([]);
    expect(store.search({ q: 'faturamento', project: 'projeto-inexistente' }).results).toEqual([]);
    expect(store.search({ q: '' }).results).toEqual([]);
  });

  it('aplica limite de resultados e marca truncamento', () => {
    const tmp = tempDir('fx-knowledge-limite-');
    cleanups.push(tmp.cleanup);
    const root = join(tmp.dir, 'vault');
    for (let i = 1; i <= 7; i++) write(root, `projeto/nota-${i}.md`, `# Nota ${i}\ntermo-limite repetido no corpo`);
    const store = new KnowledgeStore({
      enabled: true,
      root,
      scopeConfig: { scopes: [{ path: 'projeto', project: 'projeto' }], maxResults: 3 },
    });
    const two = store.search({ q: 'termo-limite', limit: 2 });
    expect(two.results).toHaveLength(2);
    expect(two.truncated).toBe(true);
    expect(two.total).toBe(7);
    const capped = store.search({ q: 'termo-limite', limit: 999 });
    expect(capped.results).toHaveLength(3);
    expect(capped.truncated).toBe(true);
  });

  it('não modifica arquivos do cofre e detecta alteração por mtime', () => {
    const { root } = makeVault();
    const store = storeFor(root);
    const file = join(root, 'projeto-b', 'nota.md');
    const before = { text: readFileSync(file, 'utf8'), mtime: statSync(file).mtimeMs };
    store.status();
    store.search({ q: 'conciliação' });
    expect(readFileSync(file, 'utf8')).toBe(before.text);
    expect(statSync(file).mtimeMs).toBe(before.mtime);
    expect(existsSync(join(root, 'indice.json'))).toBe(false);

    writeFileSync(file, '---\nprojeto: pedidos_gestor\ncomputador: NOTEBOOK\n---\n# Conciliação Gestor\nNovo termo atualizado único.', 'utf8');
    expect(store.search({ q: 'atualizado único' }).results.some((r) => r.path === 'projeto-b/nota.md')).toBe(true);
  });

  it('valida escopo e redação sem sair da raiz', () => {
    const parsed = parseScopeConfig({ scopes: [{ path: 'Empresa Modelo\\SRV\\' }] });
    expect(parsed.scopes[0].path).toBe('Empresa Modelo/SRV');
    expect(() => parseScopeConfig({ scopes: [{ path: '../fora' }] })).toThrow();
    expect(() => parseScopeConfig({ scopes: [{ path: 'C:\\Windows' }] })).toThrow();
    expect(() => parseScopeConfig({ scopes: [{ path: '\\\\servidor\\share' }] })).toThrow();
    expect(() => parseScopeConfig({ scopes: [{ path: 'projeto/../../fora' }] })).toThrow();
    expect(() => parseScopeConfig({ scopes: [{ path: 'projeto/\0fora' }] })).toThrow();
    expect(redactSecrets('senha: supersecreta Authorization: Bearer abcdefghijkl')).not.toContain('supersecreta');
    expect(redactSecrets('sk-1234567890abcdef')).toBe('[REDIGIDO]');
  });

  it('limita a navegação a ancestrais e prefixos autorizados, permitindo subpastas', () => {
    const cfg = parseScopeConfig({
      scopes: [
        { path: 'Empresa Modelo/SRV' },
        { path: 'projeto-a/sub' },
      ],
    });
    const allowed = buildAllowedTraversalDirs(cfg.scopes);
    expect(allowed.unrestricted).toBe(false);
    expect(allowed.prefixes).toEqual(['empresa modelo/srv', 'projeto-a/sub']);
    expect(allowed.ancestors).toEqual(new Set(['empresa modelo', 'projeto-a']));
    expect(isAllowedTraversalDir('', allowed)).toBe(true);
    expect(isAllowedTraversalDir('empresa modelo', allowed)).toBe(true);
    expect(isAllowedTraversalDir('empresa modelo/srv', allowed)).toBe(true);
    expect(isAllowedTraversalDir('empresa modelo/srv/sub/deep', allowed)).toBe(true);
    expect(isAllowedTraversalDir('empresa modelo/desktop', allowed)).toBe(false);
    expect(isAllowedTraversalDir('projeto-a', allowed)).toBe(true);
    expect(isAllowedTraversalDir('projeto-a/sub', allowed)).toBe(true);
    expect(isAllowedTraversalDir('projeto-a/outro', allowed)).toBe(false);
    const all = parseScopeConfig({ scopes: [{ path: '.' }] });
    expect(buildAllowedTraversalDirs(all.scopes).unrestricted).toBe(true);
    expect(isAllowedTraversalDir('qualquer/sub', buildAllowedTraversalDirs(all.scopes))).toBe(true);
  });

  it('indexa subpastas legítimas e ignora links para áreas negadas dentro do próprio cofre', () => {
    const tmp = tempDir('fx-knowledge-subpastas-');
    cleanups.push(tmp.cleanup);
    const root = join(tmp.dir, 'vault');
    write(root, 'projeto/nota.md', '# Nota raiz\nraizunica');
    write(root, 'projeto/sub/legitima.md', '# Subpasta legítima\nlegitimounico');
    write(root, 'projeto/sub/deep/outra.md', '# Subpasta profunda\nprofundaunica');
    write(root, 'projeto/negado/segredo.md', '# Área negada\ntermo-area-negada');
    write(root, '_system/sistema.md', '# Sistema\ntermo-sistema-negado');
    write(root, 'fora/nota.md', '# Fora do escopo\ntermo-fora');
    // Link/junction dentro da subpasta autorizada apontando para uma área negada do próprio cofre.
    symlinkSync(join(root, 'projeto', 'negado'), join(root, 'projeto', 'sub', 'link-negado'), process.platform === 'win32' ? 'junction' : 'dir');
    symlinkSync(join(root, '_system'), join(root, 'projeto', 'link-sistema'), process.platform === 'win32' ? 'junction' : 'dir');

    const store = new KnowledgeStore({
      enabled: true,
      root,
      scopeConfig: { scopes: [{ path: 'projeto', project: 'projeto' }], deniedPaths: ['projeto/negado'] },
    });
    expect(store.status()).toMatchObject({ available: true, notesIndexed: 3 });
    expect(store.search({ q: 'legitimounico' }).results.map((r) => r.path)).toEqual(['projeto/sub/legitima.md']);
    expect(store.search({ q: 'profundaunica' }).results.map((r) => r.path)).toEqual(['projeto/sub/deep/outra.md']);
    for (const forbidden of ['termo-area-negada', 'termo-sistema-negado', 'termo-fora']) {
      expect(store.search({ q: forbidden }).results, forbidden).toEqual([]);
    }
  });

  it('ignora junction dentro do escopo apontando para fora sem indexar o destino', () => {
    const tmp = tempDir('fx-knowledge-junction-');
    cleanups.push(tmp.cleanup);
    const root = join(tmp.dir, 'vault');
    const outside = join(tmp.dir, 'fora');
    write(root, 'projeto/nota.md', '# Nota permitida\ntermo permitido');
    write(outside, 'externo.md', '# Fora\ntermo-junction-externo');
    symlinkSync(outside, join(root, 'projeto', 'atalho'), process.platform === 'win32' ? 'junction' : 'dir');
    const store = new KnowledgeStore({
      enabled: true,
      root,
      scopeConfig: { scopes: [{ path: 'projeto', project: 'projeto' }] },
    });
    expect(store.status()).toMatchObject({ available: true, notesIndexed: 1 });
    expect(store.search({ q: 'termo-junction-externo' }).results).toEqual([]);
    expect(store.search({ q: 'termo permitido' }).results.map((r) => r.path)).toEqual(['projeto/nota.md']);
  });

  it('mudanças no escopo (inclusive metadados e allowlist) invalidam o índice em memória', () => {
    const { root } = makeVault();
    const tmp = tempDir('fx-knowledge-escopo-');
    cleanups.push(tmp.cleanup);
    const scopeFile = join(tmp.dir, 'escopo.json');
    const setScope = (scopes: unknown[]) => writeFileSync(scopeFile, JSON.stringify({ scopes, maxResults: 4 }), 'utf8');
    setScope([{ path: 'projeto-a', project: 'antigo', aliases: ['alfa'] }]);
    let now = 1_000;
    const store = new KnowledgeStore({ enabled: true, root, scopesFile: scopeFile, now: () => now });
    expect(store.status()).toMatchObject({ available: true, notesIndexed: 2, lastIndexAt: 1_000 });
    expect(store.search({ q: 'contrato', project: 'alfa' }).results.length).toBeGreaterThan(0);

    // Mesmos arquivos/mtimes, mas o metadado do escopo mudou: precisa reconstruir o índice.
    now = 1_500;
    setScope([{ path: 'projeto-a', project: 'novo', aliases: ['beta'] }]);
    expect(store.status()).toMatchObject({ available: true, notesIndexed: 2, lastIndexAt: 1_500 });
    expect(store.search({ q: 'contrato', project: 'alfa' }).results).toEqual([]);
    expect(store.search({ q: 'contrato', project: 'beta' }).results.length).toBeGreaterThan(0);

    // Allowlist mudou para outro diretório: notas antigas saem e as novas entram.
    now = 2_000;
    setScope([{ path: 'projeto-b', project: 'pedidos_gestor', computer: 'NOTEBOOK' }]);
    expect(store.status()).toMatchObject({ available: true, notesIndexed: 1, lastIndexAt: 2_000 });
    expect(store.search({ q: 'contrato', project: 'beta' }).results).toEqual([]);
    expect(store.search({ q: 'conciliação', project: 'pedidos_gestor' }).results.map((r) => r.path)).toEqual(['projeto-b/nota.md']);

    // Escopo inválido derruba o índice; restaurar volta a indexar.
    writeFileSync(scopeFile, '{ invalido', 'utf8');
    expect(store.status()).toMatchObject({ available: false, reason: 'scopes_invalid', notesIndexed: 0 });
    now = 2_500;
    setScope([{ path: 'projeto-b', project: 'pedidos_gestor', computer: 'NOTEBOOK' }]);
    expect(store.status()).toMatchObject({ available: true, notesIndexed: 1, lastIndexAt: 2_500 });
  });
});
