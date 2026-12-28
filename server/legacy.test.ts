import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeStateMigration, legacyEnvVars, legacyEnvWarning, linkLegacyStateDir, migrateLegacyStateDir } from './legacy';
import { tempDir } from './test/fixtures';

describe('variáveis do nome antigo', () => {
  it('lista só as CODETOWN_*, com o nome novo, em ordem', () => {
    expect(legacyEnvVars(['PATH', 'CODETOWN_PORT', 'FX_BIND', 'CODETOWN_BIND'])).toEqual([
      { from: 'CODETOWN_BIND', to: 'FX_BIND' },
      { from: 'CODETOWN_PORT', to: 'FX_PORT' },
    ]);
  });

  it('avisa só quando há alguma', () => {
    expect(legacyEnvWarning(['PATH', 'FX_PORT'])).toBeUndefined();
    expect(legacyEnvWarning(['CODETOWN_PORT'], 'no .env')).toBe(
      'variável do nome antigo ignorada no .env: CODETOWN_PORT → FX_PORT. Renomeie para valer de novo.',
    );
  });
});

describe('migrateLegacyStateDir', () => {
  let tmp: ReturnType<typeof tempDir>;
  let home: string;
  const write = (rel: string, text: string) => {
    mkdirSync(join(home, rel, '..'), { recursive: true });
    writeFileSync(join(home, rel), text);
  };
  const read = (rel: string) => readFileSync(join(home, rel), 'utf8');

  beforeEach(() => {
    tmp = tempDir('fx-intelligence-legacy-');
    home = tmp.dir;
  });
  afterEach(() => tmp.cleanup());

  it('sem a pasta antiga, não faz nada', () => {
    expect(migrateLegacyStateDir(home)).toEqual({ moved: [] });
    expect(existsSync(join(home, '.fx-intelligence'))).toBe(false);
  });

  it('sem a pasta nova, renomeia a antiga inteira', () => {
    write('.codetown/names.json', '{"a":"Marina"}');
    write('.codetown/usage/.claude.json', '{}');
    const r = migrateLegacyStateDir(home);
    expect(r).toEqual({ moved: ['.'], from: 'codetown', renamed: true });
    expect(read('.fx-intelligence/names.json')).toBe('{"a":"Marina"}');
    expect(existsSync(join(home, '.fx-intelligence/usage/.claude.json'))).toBe(true);
    expect(existsSync(join(home, '.codetown'))).toBe(false);
    expect(describeStateMigration(r)).toBe('~/.codetown (nome antigo) agora é ~/.fx-intelligence.');
  });

  it('migra também a pasta intermediária ~/.habblaud', () => {
    write('.habblaud/names.json', '{}');
    const r = migrateLegacyStateDir(home);
    expect(existsSync(join(home, '.fx-intelligence/names.json'))).toBe(true);
    expect(describeStateMigration(r)).toBe('~/.habblaud (nome antigo) agora é ~/.fx-intelligence.');
  });

  it('com a pasta nova já criada, move o que falta e, nos arquivos dos dois lados, fica o mais recente', () => {
    const at = (rel: string, minutes: number) => {
      const t = new Date(2026, 9, 8, 18, minutes);
      utimesSync(join(home, rel), t, t);
    };
    write('.codetown/names.json', 'antigo');
    write('.codetown/usage/.claude.json', 'antigo');
    write('.codetown/usage/.claude-conta2.json', 'antigo, mas mais recente');
    write('.fx-intelligence/usage/.claude.json', 'novo');
    write('.fx-intelligence/usage/.claude-conta2.json', 'novo, mas parado');
    at('.codetown/usage/.claude.json', 10);
    at('.fx-intelligence/usage/.claude.json', 20);
    at('.codetown/usage/.claude-conta2.json', 30);
    at('.fx-intelligence/usage/.claude-conta2.json', 20);
    const r = migrateLegacyStateDir(home);
    expect(r.moved.sort()).toEqual(['names.json', 'usage/.claude-conta2.json']);
    expect(read('.fx-intelligence/names.json')).toBe('antigo');
    expect(read('.fx-intelligence/usage/.claude.json')).toBe('novo');
    expect(read('.fx-intelligence/usage/.claude-conta2.json')).toBe('antigo, mas mais recente');
    // O que perdeu para um arquivo mais novo fica na pasta antiga, que então não some.
    expect(read('.codetown/usage/.claude.json')).toBe('antigo');
    expect(describeStateMigration(r)).toContain('names.json, usage/.claude-conta2.json');
  });

  it('mescla as duas pastas antigas quando a nova já existe', () => {
    write('.fx-intelligence/usage/.claude.json', '{}');
    write('.codetown/names.json', '{}');
    write('.habblaud/rooms.json', '{}');
    const r = migrateLegacyStateDir(home);
    expect(r.moved.sort()).toEqual(['names.json', 'rooms.json']);
    expect(read('.fx-intelligence/names.json')).toBe('{}');
    expect(read('.fx-intelligence/rooms.json')).toBe('{}');
  });

  it('pasta antiga sem nada que falte: some', () => {
    mkdirSync(join(home, '.codetown'));
    mkdirSync(join(home, '.fx-intelligence'));
    expect(migrateLegacyStateDir(home)).toEqual({ moved: [], from: 'codetown' });
    expect(existsSync(join(home, '.codetown'))).toBe(false);
  });

  it('deixa ~/.habblaud apontando para a pasta nova (mods antigos continuam gravando certo)', () => {
    write('.fx-intelligence/names.json', '{}');
    linkLegacyStateDir(home);
    expect(read('.habblaud/names.json')).toBe('{}');
  });

  it('não lança: devolve o erro (ex.: ~/.fx-intelligence é um arquivo)', () => {
    write('.habblaud/names.json', '{}');
    write('.fx-intelligence', 'arquivo');
    const r = migrateLegacyStateDir(home);
    expect(r).toEqual({ moved: [], from: 'habblaud', error: `${join(home, '.fx-intelligence')} existe e não é uma pasta` });
    expect(existsSync(join(home, '.habblaud/names.json'))).toBe(true);
    expect(describeStateMigration(r)).toMatch(/^não consegui levar ~\/\.habblaud para ~\/\.fx-intelligence/);
  });
});
