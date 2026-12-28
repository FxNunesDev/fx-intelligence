import { describe, expect, it } from 'vitest';
import { diagnoseProviderError, providerErrorStatus, providerErrorText } from './provider-errors';

describe('diagnóstico de erros do provedor', () => {
  it('distingue 401, 402, 403, 404, 429 e 503 com título e mensagem claros', () => {
    const expected: Record<number, string> = {
      401: '401',
      402: '402',
      403: '403',
      404: '404',
      429: '429',
      503: '503',
    };
    for (const [status, code] of Object.entries(expected)) {
      const diagnosis = diagnoseProviderError({ status: Number(status) });
      expect(diagnosis.status).toBe(Number(status));
      expect(diagnosis.title).toContain(code);
      expect(diagnosis.message.length).toBeGreaterThan(20);
      expect(diagnosis.text).toContain(code);
    }
  });

  it('429 e 503 são retentáveis; 401/402/403/404 não', () => {
    expect(diagnoseProviderError({ status: 429 }).retryable).toBe(true);
    expect(diagnoseProviderError({ status: 503 }).retryable).toBe(true);
    for (const status of [401, 402, 403, 404]) expect(diagnoseProviderError({ status }).retryable).toBe(false);
  });

  it('não promete troca automática para pago e inclui tempo de espera quando informado', () => {
    const text = diagnoseProviderError({ status: 429, retryAfterMs: 120_000 }).text;
    expect(text).toMatch(/nenhuma troca para modelo pago/i);
    expect(text).toContain('2 min');
  });

  it('extrai status do tipo/mensagem quando o campo numérico falta', () => {
    expect(providerErrorStatus({ type: 'provider.free-limit', message: 'free limit' })).toBe(429);
    expect(providerErrorStatus({ message: 'HTTP 503 service unavailable' })).toBe(503);
    expect(providerErrorStatus({ message: 'Unauthorized: invalid api key' })).toBe(401);
    expect(providerErrorStatus({ message: 'insufficient credits' })).toBe(402);
    expect(providerErrorStatus({ message: 'permission denied' })).toBe(403);
    expect(providerErrorStatus({ message: 'model not found' })).toBe(404);
  });

  it('sem status reconhecido preserva a mensagem original', () => {
    const diagnosis = diagnoseProviderError({ type: 'x', message: 'falha desconhecida' });
    expect(diagnosis.kind).toBe('unknown');
    expect(providerErrorText({ type: 'x', message: 'falha desconhecida' })).toContain('falha desconhecida');
  });
});
