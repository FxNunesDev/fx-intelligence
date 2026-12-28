// Diagnóstico único de erros de provedor (OpenCode/OpenRouter/DeepSeek/Google etc.).
// Traduz 401, 402, 403, 404, 429 e 503 em mensagens claras, sem alterar credenciais nem
// autorizar troca automática para modelo pago.
import { tr } from './i18n';

export type ProviderErrorKind = 'auth' | 'credits' | 'forbidden' | 'not-found' | 'rate-limit' | 'unavailable' | 'unknown';

export interface ProviderErrorLike {
  status?: number;
  type?: string;
  message?: string;
  retryAfterMs?: number;
}

export interface ProviderErrorDiagnosis {
  status?: number;
  kind: ProviderErrorKind;
  title: string;
  message: string;
  /** Texto pronto para interface: título + mensagem (+ tempo de espera quando houver). */
  text: string;
  retryable: boolean;
  retryAfterMs?: number;
}

const KNOWN_STATUSES = new Set([401, 402, 403, 404, 429, 503]);

/** Extrai um status HTTP conhecido do erro ou do texto (ex.: "HTTP 503", "provider.free-limit"). */
export function providerErrorStatus(input: ProviderErrorLike | undefined): number | undefined {
  if (!input) return undefined;
  const direct = typeof input.status === 'number' ? input.status : undefined;
  if (direct && direct >= 400 && direct <= 599) return direct;
  const text = `${input.type ?? ''} ${input.message ?? ''}`;
  const match = /\b(401|402|403|404|429|503)\b/.exec(text);
  if (match) return Number(match[1]);
  if (/free-limit/i.test(text)) return 429;
  if (/unauthori[sz]ed|invalid.*(?:api.?key|credential|token)/i.test(text)) return 401;
  if (/insufficient.*(?:credit|balance)|payment.?required|sem cr[eé]dito/i.test(text)) return 402;
  if (/forbidden|permission.?denied/i.test(text)) return 403;
  if (/model.?not.?found|not.?found/i.test(text)) return 404;
  if (/rate.?limit|too many requests|quota/i.test(text)) return 429;
  if (/service.?unavailable|overloaded|starting|temporarily unavailable/i.test(text)) return 503;
  return undefined;
}

export function isKnownProviderStatus(status: number | undefined): status is number {
  return typeof status === 'number' && KNOWN_STATUSES.has(status);
}

/** Diagnostica o erro do provedor com mensagem objetiva e acionável (sempre via tr()). */
export function diagnoseProviderError(input: ProviderErrorLike | undefined, fallbackMessage = ''): ProviderErrorDiagnosis {
  const status = providerErrorStatus(input);
  const retryAfterMs = typeof input?.retryAfterMs === 'number' && input.retryAfterMs > 0 ? Math.trunc(input.retryAfterMs) : undefined;
  let kind: ProviderErrorKind = 'unknown';
  let title = tr('Falha do provedor');
  let message = fallbackMessage || input?.message || tr('O provedor não concluiu a solicitação. Tente novamente.');
  let retryable = false;

  if (status === 401) {
    kind = 'auth';
    title = tr('Acesso não autorizado (401)');
    message = tr('A credencial do provedor está ausente ou inválida. Verifique a conexão do provedor no OpenCode; o FX não alterou nenhuma chave.');
  } else if (status === 402) {
    kind = 'credits';
    title = tr('Créditos insuficientes (402)');
    message = tr('A conta do provedor está sem créditos para este modelo. Use um modelo gratuito ou recarregue a conta; o FX não iniciou cobrança.');
  } else if (status === 403) {
    kind = 'forbidden';
    title = tr('Acesso negado (403)');
    message = tr('O provedor recusou o acesso a este modelo. Ele pode não estar liberado para a conta ou exigir autorização explícita; nada foi trocado automaticamente.');
  } else if (status === 404) {
    kind = 'not-found';
    title = tr('Modelo ou recurso não encontrado (404)');
    message = tr('O modelo ou provedor não existe mais no catálogo. Escolha outro modelo disponível; o FX não trocou para um modelo pago.');
  } else if (status === 429) {
    kind = 'rate-limit';
    title = tr('Limite de uso atingido (429)');
    message = tr('O provedor limitou o uso deste modelo. Aguarde ou escolha outro modelo gratuito; nenhuma troca para modelo pago é feita sem sua autorização.');
    retryable = true;
  } else if (status === 503) {
    kind = 'unavailable';
    title = tr('Serviço indisponível (503)');
    message = tr('O serviço do provedor está indisponível ou iniciando (por exemplo, o OpenCode subindo). Tente novamente em instantes; nenhuma inferência paga foi iniciada.');
    retryable = true;
  } else if (status) {
    title = tr('Erro do provedor ({0})', [status]);
    retryable = status >= 500 || status === 408;
  }

  const waitText = retryAfterMs ? ` ${tr('Libera em ~{0} min.', [Math.max(1, Math.round(retryAfterMs / 60_000))])}` : '';
  return {
    ...(status ? { status } : {}),
    kind,
    title,
    message,
    text: `${title}: ${message}${waitText}`,
    retryable,
    ...(retryAfterMs ? { retryAfterMs } : {}),
  };
}

/** Atalho para banners e logs; preserva a mensagem original quando não há status reconhecido. */
export function providerErrorText(input: ProviderErrorLike | undefined, fallbackMessage = ''): string {
  const original = input?.message?.trim();
  const diagnosis = diagnoseProviderError(input, fallbackMessage);
  if (diagnosis.kind === 'unknown' && original && original !== diagnosis.message) {
    return `${diagnosis.title}: ${diagnosis.message || original}`;
  }
  return diagnosis.text;
}
