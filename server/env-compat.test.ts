import { describe, expect, it } from 'vitest';
import { applyLegacyEnv } from './env-compat';

describe('applyLegacyEnv', () => {
  it('copia HABBLAUD_* para FX_* quando o nome novo ainda não existe', () => {
    const env: NodeJS.ProcessEnv = { HABBLAUD_PORT: '4748', HABBLAUD_PTY: '1' };
    applyLegacyEnv(env);
    expect(env.FX_PORT).toBe('4748');
    expect(env.FX_PTY).toBe('1');
  });

  it('não sobrescreve FX_* já definido', () => {
    const env: NodeJS.ProcessEnv = { HABBLAUD_PORT: '4748', FX_PORT: '5000' };
    applyLegacyEnv(env);
    expect(env.FX_PORT).toBe('5000');
  });

  it('ignora o que não é do prefixo antigo', () => {
    const env: NodeJS.ProcessEnv = { PATH: '/bin', HABBLAUD_: 'vazio' };
    applyLegacyEnv(env);
    expect(env.FX_).toBe('vazio');
    expect(env.FX_PATH).toBeUndefined();
  });
});
