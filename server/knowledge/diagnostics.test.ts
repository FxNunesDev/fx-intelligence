import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { KnowledgeStore } from './store';

describe('diagnóstico do conhecimento', () => {
  it('conta apenas notas autorizadas sem expor caminhos ou conteúdo', () => {
    const tmp = tempDir('fx-knowledge-diagnostics-');
    try {
      const root = join(tmp.dir, 'vault');
      mkdirSync(join(root, 'a'), { recursive: true });
      mkdirSync(join(root, 'b'), { recursive: true });
      writeFileSync(join(root, 'a', 'nota.md'), '# Nota\nsegredo sintetico');
      writeFileSync(join(root, 'b', 'nota.md'), '# Outra nota');
      writeFileSync(join(root, 'fora.md'), '# Fora do escopo');
      const store = new KnowledgeStore({ enabled: true, root, now: () => 1234, scopeConfig: { scopes: [{ path: 'a' }, { path: 'b' }] } });
      const result = store.diagnostics();
      expect(result).toEqual({ enabled: true, available: true, notesIndexed: 2, lastIndexAt: 1234,
        scopes: [{ number: 1, notesIndexed: 1 }, { number: 2, notesIndexed: 1 }] });
      expect(JSON.stringify(result)).not.toMatch(/segredo|nota\.md|vault|fora/);
    } finally { tmp.cleanup(); }
  });
  it('informa indisponibilidade sem acessar a raiz quando desligado', () => {
    const result = new KnowledgeStore({ enabled: false }).diagnostics();
    expect(result).toEqual({ enabled: false, available: false, notesIndexed: 0, reason: 'disabled', scopes: [] });
  });
});
