import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preparePromptDocuments } from './prompt-documents';

describe('documentos de conversa', () => {
  const roots: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  it('grava documentos com nomes seguros e mantém imagens para o motor', () => {
    const root = mkdtempSync(join(tmpdir(), 'fx-doc-test-'));
    roots.push(root);
    vi.stubEnv('FX_ATTACHMENTS_DIR', root);
    const image = { uri: 'data:image/png;base64,YWJj', name: 'tela.png' };
    const result = preparePromptDocuments('Analise', [
      image, { uri: 'data:application/pdf;base64,YWJj', name: '../relatorio.pdf' },
      { uri: 'data:text/csv;base64,ZG9pcw==', name: 'dados.csv' },
    ]);
    expect(result.images).toEqual([image]);
    const paths = result.text.split('\n').filter(line => line.startsWith('- ')).map(line => line.slice(2));
    expect(paths).toHaveLength(2);
    expect(paths[0].startsWith(root)).toBe(true);
    expect(readFileSync(paths[0], 'utf8')).toBe('abc');
    expect(readFileSync(paths[1], 'utf8')).toBe('dois');
  });
});
