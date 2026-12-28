// Configuração da fonte do OpenCode (parseOpenCodeConfig): ligada só com a URL, senha por arquivo ou variável.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseOpenCodeConfig } from './config';

let dirs: string[] = [];
afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

function passwordFile(content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'fx-intelligence-oc-'));
  dirs.push(dir);
  const file = join(dir, 'server-password');
  writeFileSync(file, content);
  return file;
}

describe('parseOpenCodeConfig', () => {
  it('fica desligada sem FX_OPENCODE_URL (e sem aviso)', () => {
    expect(parseOpenCodeConfig({})).toEqual({});
    expect(parseOpenCodeConfig({ FX_OPENCODE_URL: '   ' })).toEqual({});
  });

  it('liga com o servidor OpenCode local de service.json quando não há URL explícita', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fx-intelligence-oc-state-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'opencode'), { recursive: true });
    writeFileSync(join(dir, 'opencode', 'service.json'), JSON.stringify({ url: 'http://127.0.0.1:28894', password: 'local' }));
    expect(parseOpenCodeConfig({ XDG_STATE_HOME: dir })).toEqual({ config: { url: 'http://127.0.0.1:28894', password: 'local' } });
  });

  it('liga com a origem da URL, sem barra no fim', () => {
    expect(parseOpenCodeConfig({ FX_OPENCODE_URL: 'http://127.0.0.1:4096/' })).toEqual({ config: { url: 'http://127.0.0.1:4096' } });
  });

  it('lê a senha do arquivo (sem espaços nas pontas)', () => {
    const file = passwordFile('segredo-de-teste\n');
    const r = parseOpenCodeConfig({ FX_OPENCODE_URL: 'http://127.0.0.1:4096', FX_OPENCODE_PASSWORD_FILE: file });
    expect(r).toEqual({ config: { url: 'http://127.0.0.1:4096', password: 'segredo-de-teste' } });
  });

  it('usa a variável quando não há arquivo, e o arquivo tem prioridade sobre ela', () => {
    const base = { FX_OPENCODE_URL: 'http://127.0.0.1:4096' };
    expect(parseOpenCodeConfig({ ...base, FX_OPENCODE_PASSWORD: ' pela-variavel ' })).toEqual({ config: { url: 'http://127.0.0.1:4096', password: 'pela-variavel' } });
    const file = passwordFile('pelo-arquivo');
    expect(parseOpenCodeConfig({ ...base, FX_OPENCODE_PASSWORD: 'pela-variavel', FX_OPENCODE_PASSWORD_FILE: file }).config?.password).toBe('pelo-arquivo');
  });

  it('sem senha (servidor sem basic auth) a configuração não tem password', () => {
    expect(parseOpenCodeConfig({ FX_OPENCODE_URL: 'http://127.0.0.1:4096', FX_OPENCODE_PASSWORD: '  ' })).toEqual({ config: { url: 'http://127.0.0.1:4096' } });
  });

  it('arquivo de senha ilegível desliga a fonte, com aviso que não mostra a senha', () => {
    const r = parseOpenCodeConfig({ FX_OPENCODE_URL: 'http://127.0.0.1:4096', FX_OPENCODE_PASSWORD_FILE: join(tmpdir(), 'fx-intelligence-nao-existe', 'senha') });
    expect(r.config).toBeUndefined();
    expect(r.warning).toContain('FX_OPENCODE_PASSWORD_FILE');
  });

  it('recusa URL que não é só a origem (ou não é http)', () => {
    for (const url of ['não é url', 'ftp://127.0.0.1:4096', 'http://127.0.0.1:4096/api', 'http://127.0.0.1:4096?x=1', 'http://user:pw@127.0.0.1:4096']) {
      const r = parseOpenCodeConfig({ FX_OPENCODE_URL: url });
      expect(r.config, url).toBeUndefined();
      expect(r.warning, url).toContain('FX_OPENCODE_URL recusada');
    }
  });
});
