import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { redactSecrets } from '../knowledge/redact';
import { selectSupplementalKnowledge } from '../../shared/knowledge-relevance';

export type AuditKind = 'opened' | 'closed' | 'observed' | 'requested' | 'forwarded' | 'accepted' | 'refused' | 'started' | 'reported' | 'delivered' | 'failed' | 'cancelled' | 'verified' | 'rejected' | 'exported';
export interface AuditInput {
  area: 'director' | 'specialist' | 'meeting' | 'worker' | 'automation' | 'ui' | 'http';
  kind: AuditKind;
  reference: string;
  trace?: string;
  project?: string;
  actor?: string;
  target?: string;
  summary?: string;
  reason?: string;
  evidence?: string;
}
export interface AuditEvent extends AuditInput { id: string; at: number }
export type AuditSink = (event: AuditInput) => void;

/** Confere a presença de etapas registradas, sem validar o conteúdo do resultado. */
export function inspectTrace(events: (Pick<AuditEvent, 'kind'> & Partial<Pick<AuditEvent, 'reference'>>)[]) {
  const kinds = new Set(events.map(event => event.kind));
  if (kinds.has('observed') && [...kinds].every(kind => kind === 'observed' || kind === 'requested'))
    return { state: 'observed' as const, missing: [] as AuditKind[] };
  const missing: AuditKind[] = [];
  const terminal = kinds.has('reported') || kinds.has('failed') || kinds.has('refused') || kinds.has('cancelled');
  if (kinds.has('closed') && !kinds.has('opened')) missing.push('opened');
  else if (events.length && !kinds.has('requested') && !kinds.has('opened')) missing.push('requested');
  if (kinds.has('forwarded') && terminal && !kinds.has('accepted') && !kinds.has('refused')
    && !kinds.has('failed') && !kinds.has('cancelled')) missing.push('accepted');
  if (kinds.has('accepted') && terminal && !kinds.has('started') && !kinds.has('failed')
    && !kinds.has('refused') && !kinds.has('cancelled')) missing.push('started');
  if (kinds.has('forwarded') && kinds.has('reported') && !kinds.has('delivered')
    && !kinds.has('failed') && !kinds.has('refused') && !kinds.has('cancelled')) missing.push('delivered');
  // Uma sequência pode ter vários encaminhamentos. Confira cada destino registrado.
  if (terminal && events.every(event => !!event.reference)) {
    const forwards = new Set(events.filter(event => event.kind === 'forwarded').map(event => event.reference));
    for (const reference of forwards) {
      const branch = events.filter(event => event.reference === reference);
      if (!branch.some(event => ['accepted', 'refused', 'failed', 'cancelled'].includes(event.kind))
        && !missing.includes('accepted')) missing.push('accepted');
    }
  }
  return {
    state: missing.length || !events.length ? 'incomplete' as const
      : kinds.has('failed') || kinds.has('refused') || kinds.has('cancelled') ? 'failed' as const
      : kinds.has('closed') ? 'closed' as const
      : kinds.has('delivered') ? 'delivered' as const : kinds.has('reported') ? 'reported' as const : 'pending' as const,
    missing,
  };
}

const safe = (value: unknown, limit = 600): string | undefined => typeof value === 'string'
  ? redactSecrets(value).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').trim().slice(0, limit) || undefined : undefined;
const day = (at: number): string => {
  const d = new Date(at);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Local append-only journal. A report is never treated as independently verified. */
export class AuditJournal {
  private events: AuditEvent[] = [];
  private reviews = new Map<string, AuditEvent>();
  private dayCache = new Map<string, AuditEvent[]>();
  private failures = 0;
  private readFailures = 0;
  constructor(private readonly dir: string, private readonly now = Date.now) {
    try {
      for (const file of readdirSync(dir).filter(f => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f)).sort()) {
        for (const line of readFileSync(join(dir, file), 'utf8').split('\n')) {
          if (!line.trim()) continue;
          try {
            const event = JSON.parse(line) as AuditEvent;
            if (!validEvent(event)) { this.readFailures++; continue; }
            this.events.push(event);
            if (event.kind === 'verified' || event.kind === 'rejected') this.reviews.set(event.reference, event);
          } catch { this.readFailures++; }
        }
        if (this.events.length > 20_000) this.events = this.events.slice(-20_000);
      }
      this.events = this.events.slice(-20_000);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.readFailures++;
    }
  }
  record: AuditSink = (input) => {
    const reference = safe(input.reference, 160);
    if (!reference) return;
    const event: AuditEvent = {
      id: randomUUID(), at: this.now(), area: input.area, kind: input.kind, reference,
      trace: safe(input.trace, 160),
      project: safe(input.project, 500), actor: safe(input.actor, 120), target: safe(input.target, 120),
      summary: safe(input.summary), reason: safe(input.reason, 160), evidence: safe(input.evidence, 500),
    };
    try {
      mkdirSync(this.dir, { recursive: true });
      appendFileSync(join(this.dir, day(event.at) + '.jsonl'), JSON.stringify(event) + '\n', 'utf8');
      this.dayCache.delete(day(event.at));
      this.events.push(event);
      if (event.kind === 'verified' || event.kind === 'rejected') this.reviews.set(event.reference, event);
      if (this.events.length > 20_000) this.events.shift();
    } catch { this.failures++; }
  };
  query(project?: string, date?: string): AuditEvent[] {
    const p = project?.trim().toLocaleLowerCase('pt-BR');
    return (date ? this.readDay(date) : this.events).filter(e => (!p || e.project?.toLocaleLowerCase('pt-BR') === p) && (!date || day(e.at) === date))
      .slice().reverse();
  }
  /** Consulta o diário persistido, inclusive além da janela em memória. */
  trace(reference: string) {
    const rows: AuditEvent[] = [];
    let truncated = false;
    try {
      const files = readdirSync(this.dir).filter(f => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f)).sort().reverse();
      for (const file of files) {
        const matches = this.readDay(file.slice(0, 10)).filter(e => e.trace === reference || e.reference === reference);
        rows.push(...matches);
        if (rows.length > 2000) { truncated = true; break; }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.readFailures++;
    }
    const items = rows.sort((a, b) => b.at - a.at).slice(0, 2000);
    const inspection = inspectTrace(items);
    return { items, truncated, inspection: truncated ? { ...inspection, state: 'incomplete' as const } : inspection };
  }
  private readDay(date: string): AuditEvent[] {
    if (!/^\d{4}-\d\d-\d\d$/.test(date)) return [];
    const cached = this.dayCache.get(date);
    if (cached) return cached;
    try {
      const rows = readFileSync(join(this.dir, date + '.jsonl'), 'utf8').split('\n').filter(Boolean).flatMap(line => {
        try { const event: unknown = JSON.parse(line); if (validEvent(event)) return [event]; }
        catch { /* registro danificado */ }
        this.readFailures++;
        return [];
      });
      if (this.dayCache.size >= 12) this.dayCache.delete(this.dayCache.keys().next().value!);
      this.dayCache.set(date, rows);
      return rows;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.readFailures++;
      return [];
    }
  }
  status() { return { writeFailures: this.failures, readFailures: this.readFailures, indexedEvents: this.events.length }; }
  review(id: string, accepted: boolean, actor: string, evidence: string, summary?: string): boolean {
    let source = this.events.find(e => e.id === id && e.kind === 'reported');
    if (!source) {
      try {
        for (const file of readdirSync(this.dir).filter(f => /^\d{4}-\d\d-\d\d\.jsonl$/.test(f)).sort().reverse()) {
          source = this.readDay(file.slice(0, 10)).find(e => e.id === id && e.kind === 'reported');
          if (source) break;
        }
      } catch { return false; }
    }
    if (!source?.project || !source.summary || (accepted && source.area === 'automation' && !source.evidence)
      || !safe(actor, 120) || !safe(evidence, 500)) return false;
    const before = this.events.at(-1)?.id;
    this.record({ area: source.area, kind: accepted ? 'verified' : 'rejected', reference: source.id,
      project: source.project, actor, summary: accepted ? (safe(summary, 600) || source.summary) : source.summary, evidence });
    return this.events.at(-1)?.id !== before;
  }
  knowledge(project: string): AuditEvent[] {
    const key = project.trim().toLocaleLowerCase('pt-BR');
    return [...this.reviews.values()].filter(e => e.kind === 'verified' && e.project?.toLocaleLowerCase('pt-BR') === key)
      .sort((a, b) => b.at - a.at).slice(0, 10);
  }

  verifiedResult(id: string): AuditEvent | undefined {
    return [...this.reviews.values()].find(e => e.id === id && e.kind === 'verified');
  }
  context(project: string): string {
    return this.knowledge(project).map(e => JSON.stringify({ result: e.summary, evidence: e.evidence, reviewedBy: e.actor, at: e.at })).join('\n');
  }

  /** Referências revisadas e relevantes à pergunta atual, com limite de tamanho. */
  supplementalContext(project: string, query: string, primary = ''): string {
    return selectSupplementalKnowledge(query, primary, this.knowledge(project), e => e.summary ?? '', 2)
      .map(e => JSON.stringify({ result: e.summary, evidence: e.evidence, reviewedBy: e.actor, at: e.at }))
      .join('\n').slice(0, 1600);
  }
  daily(date = day(this.now()), project?: string) {
    const rows = this.query(project, date).filter(event => event.area !== 'ui' && event.area !== 'http' && event.kind !== 'observed');
    // Relatos repetidos da mesma tarefa representam uma única revisão. Eventos
    // antigos permanecem intactos no diário e nas contagens de atividade.
    const reviewKey = (e: AuditEvent) => JSON.stringify([e.area, e.reference, e.project, e.summary]);
    const reviewedKeys = new Set(this.events.filter(e => e.kind === 'reported' && this.reviews.has(e.id)).map(reviewKey));
    const pending = new Map<string, AuditEvent>();
    for (const e of rows) {
      if (e.kind !== 'reported' || !e.project || !e.summary || (e.area === 'automation' && !e.evidence)) continue;
      const key = reviewKey(e);
      if (!reviewedKeys.has(key) && !pending.has(key)) pending.set(key, e);
    }
    const failures = new Map<string, number>();
    const end = new Date(date + 'T23:59:59.999').getTime();
    const since = end - 7 * 24 * 60 * 60 * 1000;
    const recent: AuditEvent[] = [];
    for (let offset = 0; offset <= 7; offset++) recent.push(...this.readDay(day(end - offset * 86_400_000)));
    for (const e of recent.filter(e => e.kind === 'failed' && e.at > since && e.at <= end &&
      (!project || e.project?.toLocaleLowerCase('pt-BR') === project.toLocaleLowerCase('pt-BR')))) {
      const key = `${e.area}: ${e.reason || 'falha sem classificação'}`;
      failures.set(key, (failures.get(key) ?? 0) + 1);
    }
    return { date, pendingReviewCount: pending.size, pendingReviews: [...pending.values()].slice(0, 100),
      counts: Object.fromEntries((['opened', 'requested', 'forwarded', 'accepted', 'refused', 'started', 'reported', 'delivered', 'failed', 'cancelled', 'verified', 'rejected', 'exported'] as const)
      .map(k => [k, rows.filter(e => e.kind === k).length])),
      recurring: [...failures].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1])
      .map(([reason, count]) => ({ reason, count, suggestion: failureSuggestion(reason) })),
    verified: rows.filter(e => e.kind === 'verified' && this.reviews.get(e.reference)?.id === e.id)
      .map(e => ({ id: e.id, reference: e.reference, project: e.project, summary: e.summary, evidence: e.evidence })),
      projects: [...new Set(rows.flatMap(e => e.project ? [e.project] : []))], ...this.status() };
  }
  /** Rebuilds a local daily report from recorded events. No model calls. */
  writeDailyReport(date = day(this.now())): boolean {
    if (!/^\d{4}-\d\d-\d\d$/.test(date)) return false;
    const report = this.daily(date);
    const labels: Record<string, string> = { opened: 'Aberturas registradas', closed: 'Telas fechadas', observed: 'Estados observados', requested: 'Solicitadas', forwarded: 'Encaminhadas', accepted: 'Envios aceitos', refused: 'Envios recusados', started: 'Iniciadas', reported: 'Resultados informados', delivered: 'Resultados entregues', failed: 'Falhas', cancelled: 'Canceladas', verified: 'Verificações aprovadas', rejected: 'Verificações rejeitadas', exported: 'Salvas no Obsidian' };
    const lines = [`# Evolução do FX — ${date}`, '', ...Object.entries(report.counts).map(([k, n]) => `- ${labels[k]}: ${n}`), '',
      '## Projetos', ...report.projects.map(p => `- ${p}`), '', '## Falhas recorrentes',
      ...report.recurring.map(r => `- ${r.reason} (${r.count} ocorrências em 7 dias). ${r.suggestion}`),
      '', '## Soluções verificadas', ...report.verified.map(v => `- ${v.project}: ${v.summary} — Evidência: ${v.evidence}. Registro: ${v.id}; tarefa: ${v.reference}`),
      '', 'Resultados informados precisam de verificação para entrar no conhecimento do projeto.'];
    try {
      mkdirSync(join(this.dir, 'reports'), { recursive: true });
      const path = join(this.dir, 'reports', date + '.md');
      writeFileSync(path + '.tmp', lines.join('\n') + '\n', 'utf8');
      renameSync(path + '.tmp', path);
      return true;
    } catch { this.failures++; return false; }
  }
  today() { return day(this.now()); }
}

function validEvent(value: unknown): value is AuditEvent {
  if (!value || typeof value !== 'object') return false;
  const e = value as Partial<AuditEvent>;
  return typeof e.id === 'string' && typeof e.reference === 'string' && typeof e.at === 'number' && Number.isFinite(e.at) &&
    ['director', 'specialist', 'meeting', 'worker', 'automation', 'ui', 'http'].includes(String(e.area)) &&
    ['opened', 'closed', 'observed', 'requested', 'forwarded', 'accepted', 'refused', 'started', 'reported', 'delivered', 'failed', 'cancelled', 'verified', 'rejected', 'exported'].includes(String(e.kind));
}

function failureSuggestion(reason: string): string {
  if (reason.includes('429') || reason.includes('rate')) return 'Revisar limites do provedor e validar a contingência gratuita.';
  if (reason.includes('timeout') || reason.includes('timed-out')) return 'Verificar a etapa que excedeu o tempo e medir sua duração antes de ajustar o limite.';
  if (reason.includes('collection')) return 'Conferir a conectividade e a origem da coleta antes de repetir a consulta.';
  return 'Revisar a causa nas ocorrências e validar a correção com evidência.';
}
