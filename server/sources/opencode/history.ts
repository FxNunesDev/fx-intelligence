// Histórico de sessões do OpenCode para o relógio do terminal (sessões dos últimos 7 dias): lista pela API de
// sessões do servidor OpenCode e resolve uma sessão para o terminal ler as mensagens dela.
import type { RecentSession } from '../../../shared/types';
import { HISTORY_DAYS, HISTORY_LIMIT } from '../history';
import type { HistoryProvider, HistoryResolveResult } from '../source';
import type { OpenCodeSessionInfo } from './client';
import { isDelegationSession } from './source';
import { tr } from '../../../shared/i18n';

const SESSION_ID_RE = /^[A-Za-z0-9_-]{6,120}$/;

export interface OpenCodeHistoryOptions {
  accounts: () => readonly { id: string }[];
  listSessions: (limit: number) => Promise<OpenCodeSessionInfo[]>;
  openAgentOf: (account: string, sessionId: string) => string | undefined;
  now?: () => number;
  limit?: number;
  maxAgeMs?: number;
}

export class OpenCodeHistory implements HistoryProvider {
  readonly provider = 'opencode' as const;
  private readonly now: () => number;
  private readonly limit: number;
  private readonly maxAgeMs: number;

  constructor(private readonly opts: OpenCodeHistoryOptions) {
    this.now = opts.now ?? Date.now;
    this.limit = opts.limit ?? HISTORY_LIMIT;
    this.maxAgeMs = opts.maxAgeMs ?? HISTORY_DAYS * 24 * 3600_000;
  }

  hasAccount(account: string): boolean {
    return this.opts.accounts().some((a) => a.id === account);
  }

  async list(): Promise<RecentSession[]> {
    const accs = this.opts.accounts();
    if (!accs.length) return [];
    const now = this.now();
    let sessions: OpenCodeSessionInfo[];
    try {
      sessions = await this.opts.listSessions(Math.max(100, this.limit));
    } catch {
      return [];
    }
    const account = accs[0].id;
    const out: RecentSession[] = [];
    for (const s of sessions) {
      if (!s.id || s.time?.archived || isDelegationSession(s)) continue;
      const lastAt = s.time?.updated ?? s.time?.created ?? 0;
      if (!lastAt || now - lastAt > this.maxAgeMs) continue;
      const project = s.location?.directory?.trim();
      const agentId = this.opts.openAgentOf(account, s.id);
      const item: RecentSession = {
        account,
        provider: 'opencode',
        sessionId: s.id,
        projectDir: project ?? 'opencode',
        lastAt,
        size: 0,
        open: !!agentId,
      };
      if (project) item.project = project;
      if (s.title) item.title = s.title;
      const created = s.time?.created;
      if (typeof created === 'number' && Number.isFinite(created)) item.firstAt = created;
      if (agentId) item.agentId = agentId;
      out.push(item);
    }
    return out.sort((a, b) => b.lastAt - a.lastAt).slice(0, this.limit);
  }

  resolve(account: string, sessionId: string): HistoryResolveResult {
    if (!this.hasAccount(account)) return { status: 404, error: tr('conta desconhecida') };
    if (!SESSION_ID_RE.test(sessionId)) return { status: 400, error: tr('id de sessão inválido') };
    return { path: '', createParser: () => ({ push: () => [] }), opencodeSessionId: sessionId };
  }
}
