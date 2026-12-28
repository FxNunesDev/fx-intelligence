import { mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../test/fixtures';
import { readFileInsideRoot } from './fs-safe';

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length) cleanups.pop()!();
});

function write(base: string, rel: string, content: string): string {
  const full = join(base, ...rel.split('/'));
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
  return full;
}

function fixture() {
  const tmp = tempDir('fx-knowledge-safe-');
  cleanups.push(tmp.cleanup);
  const root = join(tmp.dir, 'vault');
  const outside = join(tmp.dir, 'fora');
  mkdirSync(root, { recursive: true });
  mkdirSync(outside, { recursive: true });
  return { root, rootReal: realpathSync(root), outside };
}

describe('leitura protegida contra links e troca de caminho', () => {
  it('lê arquivo regular dentro da raiz real', () => {
    const { root, rootReal } = fixture();
    const file = write(root, 'projeto/nota.md', '# Nota\nconteúdo seguro');
    expect(readFileInsideRoot(file, rootReal)).toBe('# Nota\nconteúdo seguro');
  });

  it('recusa arquivo fora da raiz e link/junction para fora', () => {
    const { root, rootReal, outside } = fixture();
    const outsideFile = write(outside, 'externo.md', 'segredo externo');
    expect(readFileInsideRoot(outsideFile, rootReal)).toBeUndefined();

    const linkDir = join(root, 'projeto', 'link-fora');
    mkdirSync(dirname(linkDir), { recursive: true });
    symlinkSync(outside, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    expect(readFileInsideRoot(join(linkDir, 'externo.md'), rootReal)).toBeUndefined();
  });

  it('recusa troca do diretório por junction para fora entre a validação e a abertura', () => {
    const { root, rootReal, outside } = fixture();
    write(root, 'projeto/sub/nota.md', 'conteúdo seguro original');
    write(outside, 'nota.md', 'segredo externo durante a leitura');
    const parent = join(root, 'projeto', 'sub');
    const target = join(parent, 'nota.md');

    const text = readFileInsideRoot(target, rootReal, {
      beforeOpen: () => {
        rmSync(parent, { recursive: true, force: true });
        symlinkSync(outside, parent, process.platform === 'win32' ? 'junction' : 'dir');
      },
    });

    expect(text).toBeUndefined();
  });

  it('recusa arquivo removido ou substituído entre a validação e a abertura', () => {
    const { root, rootReal } = fixture();
    const first = write(root, 'projeto/a.md', 'original');
    expect(readFileInsideRoot(first, rootReal, { beforeOpen: (path) => rmSync(path) })).toBeUndefined();

    const second = write(root, 'projeto/b.md', 'original pequeno');
    const replaced = readFileInsideRoot(second, rootReal, {
      beforeOpen: (path) => writeFileSync(path, 'outro conteúdo bem maior', 'utf8'),
    });
    expect(replaced).toBeUndefined();
  });

  it('valida o destino real contra o escopo específico, inclusive negações dentro do cofre', () => {
    const { root, rootReal } = fixture();
    const permitido = write(root, 'projeto/sub/nota.md', 'conteúdo permitido');
    const negado = write(root, 'projeto/restrito/nota.md', 'conteúdo negado');
    const outroEscopo = write(root, 'outro/nota.md', 'conteúdo de outro escopo');
    const allow = (realPath: string): boolean => {
      const rel = relative(rootReal, realPath).replace(/\\/g, '/');
      return rel.startsWith('projeto/') && !rel.startsWith('projeto/restrito/');
    };
    expect(readFileInsideRoot(permitido, rootReal, { validateRealPath: allow })).toBe('conteúdo permitido');
    expect(readFileInsideRoot(negado, rootReal, { validateRealPath: allow })).toBeUndefined();
    expect(readFileInsideRoot(outroEscopo, rootReal, { validateRealPath: allow })).toBeUndefined();
  });

  it('recusa redirecionamento para área negada dentro do próprio cofre durante a leitura', () => {
    const { root, rootReal } = fixture();
    write(root, 'projeto/sub/nota.md', 'conteúdo permitido');
    write(root, 'projeto/restrito/nota.md', 'segredo em área negada');
    const allow = (realPath: string): boolean => {
      const rel = relative(rootReal, realPath).replace(/\\/g, '/');
      return rel.startsWith('projeto/') && !rel.startsWith('projeto/restrito/');
    };
    const parent = join(root, 'projeto', 'sub');
    const target = join(parent, 'nota.md');
    const text = readFileInsideRoot(target, rootReal, {
      validateRealPath: allow,
      beforeOpen: () => {
        rmSync(parent, { recursive: true, force: true });
        symlinkSync(join(root, 'projeto', 'restrito'), parent, process.platform === 'win32' ? 'junction' : 'dir');
      },
    });
    expect(text).toBeUndefined();
  });
});
