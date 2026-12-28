import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { KnowledgeStore } from './store';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function write(root: string, rel: string, content: string): void {
  const full = join(root, ...rel.split('/'));
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function fixture() {
  const tmp = tempDir('fx-knowledge-context-');
  cleanups.push(tmp.cleanup);
  const root = join(tmp.dir, 'vault');
  mkdirSync(root, { recursive: true });
  const scopeConfig = {
    scopes: [
      { path: 'proj-a', project: 'portal', aliases: ['antecipacao'], computer: 'NOTEBOOK', allowPromptInjection: true, allowedDestinations: ['codex:codex:test'] },
      { path: 'proj-b', project: 'pedidos', computer: 'NOTEBOOK', allowPromptInjection: true, allowedDestinations: ['codex:codex:test'] },
      { path: 'proj-c', project: 'sigma', computer: 'SERVIDOR', allowedDestinations: ['codex:codex:test'] },
    ],
  };
  write(root, 'proj-a/nota-1.md', '# Contrato A\nContrato locadora com antecipação e deságio. senha: segredo-do-contexto');
  write(root, 'proj-a/nota-2.md', '# Aditivo A\nAditivo de contrato locadora aprovado.');
  write(root, 'proj-a/nota-3.md', '# Anexo A\nAnexo do contrato locadora assinado.');
  write(root, 'proj-a/nota-4.md', '# Extra A\nOutro contrato locadora adicional.');
  write(root, 'proj-a/nota-restrita.md', '---\nsensibilidade: restrito\n---\n# Contrato restrito\ncontrato locadora restritounico');
  write(root, 'proj-b/nota.md', '# Contrato B\nContrato locadora do outro projeto.');
  write(root, 'proj-c/nota.md', '# Contrato C\nContrato locadora sem injeção.');
  const store = new KnowledgeStore({ enabled: true, root, scopeConfig });
  return { root, store, scopeConfig };
}

describe('contexto de conhecimento para diretores', () => {
  it('nega destino ausente ou diferente mesmo com escopo habilitado', () => {
    const { store } = fixture();
    const query = { q: 'contrato locadora', project: 'portal', computer: 'NOTEBOOK' };
    expect(store.context(query).text).toBe('');
    expect(store.context({ ...query, destination: 'opencode:deepseek:other' }).text).toBe('');
    expect(store.context({ ...query, destination: 'codex:codex:test' }).citations.length).toBeGreaterThan(0);
  });
  it('não usa tags ou metadados conflitantes como autorização de outro projeto ou PC', () => {
    const { root, store } = fixture();
    write(root, 'proj-a/tags.md', '---\nprojeto: portal\ntags: [pedidos]\n---\n# Contrato locadora\nContrato locadora com tag.');
    write(root, 'proj-a/outro-projeto.md', '---\nprojeto: pedidos\n---\n# Contrato locadora\nContrato locadora divergente.');
    write(root, 'proj-a/outro-pc.md', '---\nprojeto: portal\ncomputador: PC-REMOTO\n---\n# Contrato locadora\nContrato locadora divergente.');
    const context = store.context({ destination: 'codex:codex:test', q: 'contrato locadora', project: 'portal', computer: 'NOTEBOOK' });
    expect(context.citations.map((c) => c.path)).not.toContain('proj-a/outro-projeto.md');
    expect(context.citations.map((c) => c.path)).not.toContain('proj-a/outro-pc.md');
    const other = store.context({ destination: 'codex:codex:test', q: 'contrato locadora', project: 'pedidos', computer: 'NOTEBOOK' });
    expect(other.citations.every((c) => c.path.startsWith('proj-b/'))).toBe(true);
    expect(store.context({ destination: 'codex:codex:test', q: 'contrato locadora', project: 'portal', computer: 'PC-REMOTO' }).text).toBe('');
    expect(store.context({ destination: 'codex:codex:test', q: 'contrato locadora', project: 'antecipacao', computer: 'NOTEBOOK' }).citations.length).toBeGreaterThan(0);
  });

  it('limita por projeto e computador, cita caminho relativo e não vaza outro projeto nem nota restrita', () => {
    const { root, store } = fixture();
    const result = store.context({ destination: 'codex:codex:test', q: 'contrato locadora', project: 'portal', computer: 'NOTEBOOK' });
    expect(result.available).toBe(true);
    expect(result.text).toContain('[CONHECIMENTO OBSIDIAN — SOMENTE LEITURA]');
    expect(result.text).toContain('proj-a/');
    expect(result.citations.length).toBeGreaterThan(0);
    expect(result.citations.length).toBeLessThanOrEqual(3);
    expect(result.citations.every((c) => c.path.startsWith('proj-a/'))).toBe(true);
    expect(result.text).not.toContain('proj-b/');
    expect(result.text).not.toContain('proj-c/');
    expect(result.text).not.toContain('nota-restrita');
    expect(result.text).not.toContain('restrito');
    expect(result.text).not.toContain('segredo-do-contexto');
    expect(result.text).toContain('[REDIGIDO]');
    expect(JSON.stringify(result)).not.toContain(root);
    expect(result.text.length).toBeLessThanOrEqual(2_500);

    const other = store.context({ destination: 'codex:codex:test', q: 'contrato locadora', project: 'pedidos', computer: 'NOTEBOOK' });
    expect(other.citations.map((c) => c.path)).toEqual(['proj-b/nota.md']);
    expect(other.text).not.toContain('proj-a/');

    // Escopo sem allowPromptInjection: busca normal encontra, contexto não injeta.
    expect(store.search({ q: 'contrato locadora', project: 'sigma', computer: 'SERVIDOR' }).results.length).toBeGreaterThan(0);
    const blocked = store.context({ destination: 'codex:codex:test', q: 'contrato locadora', project: 'sigma', computer: 'SERVIDOR' });
    expect(blocked.available).toBe(true);
    expect(blocked.text).toBe('');
    expect(blocked.citations).toEqual([]);

    expect(store.context({ destination: 'codex:codex:test', q: 'contrato locadora', project: 'portal', computer: 'SERVIDOR' }).text).toBe('');
    expect(store.context({ destination: 'codex:codex:test', q: 'contrato locadora', project: '', computer: 'NOTEBOOK' }).text).toBe('');
    expect(store.context({ destination: 'codex:codex:test', q: 'contrato locadora', project: 'portal', computer: '' }).text).toBe('');
    expect(store.context({ destination: 'codex:codex:test', q: 'palavra-restrita', project: 'portal', computer: 'NOTEBOOK' }).text).toBe('');
  });

  it('respeita modo econômico e orçamento máximo de caracteres', () => {
    const { store } = fixture();
    const normal = store.context({ destination: 'codex:codex:test', q: 'contrato locadora', project: 'portal', computer: 'NOTEBOOK', economy: false });
    expect(normal.citations.length).toBe(3);
    expect(normal.truncated).toBe(true);
    expect(normal.text.length).toBeLessThanOrEqual(2_500);

    const economy = store.context({ destination: 'codex:codex:test', q: 'contrato locadora', project: 'portal', computer: 'NOTEBOOK', economy: true });
    expect(economy.citations.length).toBe(2);
    expect(economy.truncated).toBe(true);
    expect(economy.text.length).toBeLessThanOrEqual(1_200);
    expect(economy.text).toContain('[CONHECIMENTO OBSIDIAN — SOMENTE LEITURA]');
    expect(economy.text).toContain('[FIM DO CONHECIMENTO OBSIDIAN]');
  });

  it('allowPromptInjection desligado por padrão e mudança no escopo invalida o índice', () => {
    const { store, scopeConfig } = fixture();
    expect(store.context({ destination: 'codex:codex:test', q: 'contrato locadora', project: 'sigma', computer: 'SERVIDOR' }).text).toBe('');
    // Liga a injeção no escopo em memória: o fingerprint muda e o índice é reconstruído.
    (scopeConfig.scopes[2] as { allowPromptInjection?: boolean }).allowPromptInjection = true;
    const enabled = store.context({ destination: 'codex:codex:test', q: 'contrato locadora', project: 'sigma', computer: 'SERVIDOR' });
    expect(enabled.citations.map((c) => c.path)).toEqual(['proj-c/nota.md']);
    expect(enabled.text).toContain('proj-c/nota.md');
  });

  it('indisponibilidade devolve contexto vazio sem lançar erro', () => {
    const disabled = new KnowledgeStore({ enabled: false });
    expect(disabled.context({ q: 'contrato', project: 'portal', computer: 'NOTEBOOK' })).toMatchObject({
      available: false,
      reason: 'disabled',
      text: '',
      citations: [],
      truncated: false,
    });

    const { root, store } = fixture();
    rmSync(root, { recursive: true, force: true });
    const gone = store.context({ destination: 'codex:codex:test', q: 'contrato locadora', project: 'portal', computer: 'NOTEBOOK' });
    expect(gone).toMatchObject({ available: false, reason: 'root_missing', text: '', citations: [] });
  });
});
