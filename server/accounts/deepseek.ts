// Saldo da DeepSeek API (provedor `deepseek` do OpenCode): consulta GET /user/balance com a chave guardada no
// próprio OpenCode (ou DEEPSEEK_API_KEY) e publica o saldo no snapshot. A chave nunca sai daqui: não vai para
// log, snapshot nem erro.
import type { DeepSeekBalanceInfo, DeepSeekUsage } from '../../shared/types';
import { errMsg, log } from '../log';
import { tr } from '../../shared/i18n';

export const DEEPSEEK_BALANCE_URL = 'https://api.deepseek.com/user/balance';
/** O saldo muda devagar; uma consulta por minuto é suficente e barata. */
export const DEEPSEEK_REFRESH_MS = 60_000;

export interface DeepSeekUsageOptions {
  /** Chave da API (DEEPSEEK_API_KEY ou a credencial `deepseek` do OpenCode); undefined = sem chave. */
  resolveKey: () => Promise<string | undefined> | string | undefined;
  fetch?: typeof fetch;
  url?: string;
  intervalMs?: number;
  now?: () => number;
  onChange?: () => void;
}

function text(v: unknown): string | undefined {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return undefined;
}

/** Normaliza a resposta de /user/balance; undefined = corpo fora do formato. */
export function parseDeepSeekBalance(body: unknown): { available: boolean; balances: DeepSeekBalanceInfo[] } | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return undefined;
  const r = body as Record<string, unknown>;
  const infos = Array.isArray(r.balance_infos) ? r.balance_infos : [];
  const balances: DeepSeekBalanceInfo[] = [];
  for (const raw of infos) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const b = raw as Record<string, unknown>;
    const currency = text(b.currency);
    const total = text(b.total_balance);
    if (!currency || total === undefined) continue;
    const granted = text(b.granted_balance);
    const toppedUp = text(b.topped_up_balance);
    balances.push({ currency, total, ...(granted !== undefined ? { granted } : {}), ...(toppedUp !== undefined ? { toppedUp } : {}) });
  }
  if (!balances.length && r.is_available === undefined) return undefined;
  return { available: r.is_available === true, balances };
}

export class DeepSeekUsageService {
  private state: DeepSeekUsage | undefined;
  private timer: ReturnType<typeof setInterval> | null = null;
  private refreshing = false;
  private readonly now: () => number;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opts: DeepSeekUsageOptions) {
    this.now = opts.now ?? Date.now;
    this.fetchImpl = opts.fetch ?? fetch;
  }

  /** Snapshot do último saldo conhecido (undefined = ainda sem leitura). */
  current(): DeepSeekUsage | undefined {
    return this.state ? { ...this.state, balances: this.state.balances.map((b) => ({ ...b })) } : undefined;
  }

  start(): void {
    if (this.timer) return;
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), this.opts.intervalMs ?? DEEPSEEK_REFRESH_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Relê o saldo. Falhas mantêm o último valor conhecido e nunca expõem a chave. */
  async refresh(): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    try {
      const key = (await this.opts.resolveKey())?.trim();
      if (!key) return;
      const res = await this.fetchImpl(this.opts.url ?? DEEPSEEK_BALANCE_URL, {
        headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        log.warnOnce(`deepseek-balance:${res.status}`, tr('DeepSeek: saldo indisponível (HTTP {0}).', [res.status]));
        return;
      }
      const parsed = parseDeepSeekBalance(await res.json());
      if (!parsed) {
        log.warnOnce('deepseek-balance:shape', tr('DeepSeek: resposta de saldo fora do formato.'));
        return;
      }
      const next: DeepSeekUsage = { available: parsed.available, balances: parsed.balances, fetchedAt: this.now() };
      if (JSON.stringify(next) === JSON.stringify(this.state)) return;
      this.state = next;
      this.opts.onChange?.();
    } catch (err) {
      log.warnOnce(`deepseek-balance:${errMsg(err)}`, tr('DeepSeek: falha ao consultar o saldo ({0}).', [errMsg(err).slice(0, 120)]));
    } finally {
      this.refreshing = false;
    }
  }
}
