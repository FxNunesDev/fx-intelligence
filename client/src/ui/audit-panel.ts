import { tr } from '../../../shared/i18n';
import { h } from './dom';
import type { ControlScreen } from '../../../shared/control-screens';

interface EventRow { id: string; at: number; area: string; kind: string; reference: string; trace?: string; project?: string; actor?: string; target?: string; summary?: string; reason?: string; evidence?: string }
interface Daily { counts: Record<string, number>; recurring: Array<{ reason: string; count: number; suggestion: string }>; writeFailures: number; readFailures?: number; pendingReviewCount?: number; pendingReviews?: EventRow[] }
interface ControlAlert { trace: string; state: 'incomplete' | 'stalled' | 'failed'; missing: string[]; lastAt: number; suggestion: string }
const controlStates = {
  incomplete: () => tr('Etapas ausentes'),
  stalled: () => tr('Sem resposta no prazo'),
  failed: () => tr('Falha registrada'),
};
const labels: Record<string, () => string> = {
  opened: () => tr('Abertura registrada'), closed: () => tr('Tela fechada'), observed: () => tr('Estado observado'),
  accepted: () => tr('Envio aceito'), refused: () => tr('Envio recusado'), delivered: () => tr('Entregue'),
  requested: () => tr('Solicitada'), forwarded: () => tr('Encaminhada'), started: () => tr('Iniciada'),
  reported: () => tr('Resultado informado'), failed: () => tr('Falha'), cancelled: () => tr('Cancelada'),
  verified: () => tr('Verificada'), rejected: () => tr('Rejeitada'), exported: () => tr('Salvas no Obsidian'),
};
const screenNames: Record<ControlScreen, () => string> = {
  conversations: () => tr('Conversas'), directors: () => tr('Diretoria'), specialists: () => tr('Especialistas'),
  meetings: () => tr('Sala de Reunião'), projects: () => tr('Projetos'), automations: () => tr('AUTOMAÇÕES'),
  workers: () => tr('FX Workers'), computers: () => tr('Computadores'), share: () => tr('Compartilhado entre PCs'),
  deliveries: () => tr('Entregas'), 'agent-controls': () => tr('Selecionar agente e modelo'),
  health: () => tr('Saúde do painel'), audit: () => tr('Conhecimento e auditoria'),
  terminal: () => tr('Terminal'), shell: () => tr('Shell'), settings: () => tr('Configurações'),
  world: () => tr('FX World'), details: () => tr('Detalhes'),
};

export class AuditPanel {
  readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private readonly body = h('div', { role: 'status' });
  private readonly project = h('input', { type: 'search', attrs: { placeholder: tr('Filtrar por projeto'), 'aria-label': tr('Filtrar por projeto') } });
  private readonly date = h('input', { type: 'date', attrs: { 'aria-label': tr('Data') } });
  private readonly technical = h('input', { type: 'checkbox' }) as HTMLInputElement;
  private sequence = 0;
  private exportAvailable = false;
  constructor() {
    const now = new Date();
    this.date.value = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    this.button = h('button', { type: 'button', class: 'ui-computers__refresh', text: tr('Conhecimento e auditoria'), on: { click: () => { this.el.hidden = false; void this.refresh(); } } });
    this.el = h('section', { class: 'ui-computers ui-audit', role: 'dialog', hidden: true, attrs: { 'aria-label': tr('Conhecimento e auditoria') } },
      h('header', { class: 'ui-computers__head' }, h('h2', { text: tr('Conhecimento e auditoria') }),
        h('button', { type: 'button', text: '×', class: 'ui-computers__close', attrs: { 'aria-label': tr('Fechar') }, on: { click: () => this.close() } })),
      h('p', { text: tr('Acompanhe solicitações, encaminhamentos e resultados. Apenas resultados revisados alimentam o conhecimento.') }),
      h('div', {}, this.date, this.project, h('button', { type: 'button', class: 'ui-computers__refresh', text: tr('Atualizar'), on: { click: () => void this.refresh() } })),
      h('label', {}, this.technical, tr('Incluir registros de interface e comunicação')), this.body);
    this.technical.addEventListener('change', () => void this.refresh());
    this.el.addEventListener('keydown', ev => { if (ev.key === 'Escape') this.close(); });
  }
  private close() { this.sequence++; this.el.hidden = true; this.button.focus(); }
  private async refresh() {
    const seq = ++this.sequence;
    this.body.replaceChildren(h('p', { text: tr('Consultando estado local…') }));
    try {
      const params = new URLSearchParams({ date: this.date.value });
      if (this.project.value.trim()) params.set('project', this.project.value.trim());
      if (!this.technical.checked) params.set('scope', 'process');
      const [events, daily, exportStatus, coverage, controlResponse] = await Promise.all([
        fetch('/api/audit?' + params, { cache: 'no-store' }), fetch('/api/audit/daily?' + params, { cache: 'no-store' }),
        fetch('/api/audit/export-status', { cache: 'no-store' }).catch(() => undefined),
        fetch('/api/audit/coverage', { cache: 'no-store' }).catch(() => undefined),
        fetch('/api/audit/control', { cache: 'no-store' }).catch(() => undefined),
      ]);
      if (!events.ok || !daily.ok) throw new Error('unavailable');
      const data = await events.json() as { items: EventRow[] };
      const report = await daily.json() as Daily;
      const control = coverage?.ok ? await coverage.json() as { date: string; screens: Array<{ screen: ControlScreen; opened: number; closed: number; lastSeen: number | null }>; officeObservations: number } : undefined;
      const alerts = controlResponse?.ok ? (await controlResponse.json() as { items: ControlAlert[] }).items : undefined;
      this.exportAvailable = exportStatus?.ok ? (await exportStatus.json() as { available: boolean }).available === true : false;
      if (seq !== this.sequence) return;
      this.body.replaceChildren(h('h3', { text: tr('Relatório diário') }),
        h('details', { attrs: { open: '' } }, h('summary', { text: tr('Controle das tarefas') + (alerts ? ` · ${alerts.length}` : '') }),
          h('p', { text: tr('Verifique onde a sequência parou antes de repetir uma tarefa.') }),
          ...(alerts ? (alerts.length ? alerts.map(alert => this.controlAlert(alert)) : [h('p', { text: tr('Nenhuma lacuna detectada nos registros disponíveis.') })])
            : [h('p', { text: tr('Estado local indisponível.') })])),
        h('details', {}, h('summary', { text: tr('Cobertura de controle') }),
          h('p', { text: tr('A visibilidade das telas é informada pelo navegador local. Os estados do escritório vêm das observações do servidor.') }),
          ...(control ? [
            ...control.screens.map(s => h('p', { text: (screenNames[s.screen]?.() ?? s.screen) + ' · ' +
              tr('{0} aberturas · {1} fechamentos', [String(s.opened), String(s.closed)]) +
              (s.lastSeen ? ' · ' + new Date(s.lastSeen).toLocaleTimeString() : ' · ' + tr('Sem registro hoje')) })),
            h('p', { text: tr('Mudanças observadas no escritório: {0}', [String(control.officeObservations)]) }),
          ] : [h('p', { text: tr('Estado local indisponível.') })])),
        h('p', { text: Object.entries(report.counts).map(([k, n]) => `${labels[k]?.() ?? k}: ${n}`).join(' · ') }),
        h('h3', { text: tr('Resultados aguardando revisão') }),
        h('p', { text: tr('Resultados distintos para revisão: {0}', [String(report.pendingReviewCount ?? 0)]) }),
        ...(report.pendingReviews?.length ? report.pendingReviews.map(e => this.row(e)) : [h('p', { text: tr('Nenhum resultado disponível para revisão neste filtro.') })]),
        h('p', { text: tr('Execuções observadas ficam no histórico de automações. A verificação exige evidência.') }),
        ...(report.writeFailures ? [h('p', { text: tr('Falhas ao gravar a auditoria: {0}', [String(report.writeFailures)]) })] : []),
        ...(report.readFailures ? [h('p', { text: tr('Falhas ao ler a auditoria: {0}', [String(report.readFailures)]) })] : []),
        h('h3', { text: tr('Falhas recorrentes') }),
        ...(report.recurring.length ? report.recurring.map(r => h('p', { text: `${r.reason} · ${r.count} · ${r.suggestion}` })) : [h('p', { text: tr('Nenhuma falha recorrente nos últimos 7 dias.') })]),
        h('h3', { text: tr('Atividade registrada') }),
        ...(data.items.length ? data.items.map(e => this.row(e)) : [h('p', { text: tr('Nenhum registro neste filtro.') })]));
    } catch { if (seq === this.sequence) this.body.replaceChildren(h('p', { text: tr('Estado local indisponível.') })); }
  }
  private controlAlert(alert: ControlAlert): HTMLElement {
    return h('details', {}, h('summary', { text: `${controlStates[alert.state]?.() ?? alert.state} · ${new Date(alert.lastAt).toLocaleString()}` }),
      h('p', { text: tr('Identificador da sequência') + ' · ' + alert.trace }),
      ...(alert.missing.length ? [h('p', { text: alert.missing.map(kind => labels[kind]?.() ?? kind).join(' · ') })] : []),
      h('p', { text: alert.suggestion }), this.traceDetails(alert.trace));
  }
  private traceDetails(trace: string): HTMLElement {
    const container = h('div');
    {
      const sequence = h('div');
      container.append(h('button', { type: 'button', text: tr('Ver sequência'), on: { click: () => {
        void fetch('/api/audit?trace=' + encodeURIComponent(trace), { cache: 'no-store' }).then(async res => {
          if (!res.ok) throw new Error('audit');
          const data = await res.json() as { items: EventRow[]; truncated: boolean;
            inspection: { state: 'incomplete' | 'pending' | 'failed' | 'reported' | 'closed' | 'observed'; missing: string[] } };
          const state = data.inspection.state;
          const notice = state === 'closed' ? tr('Sessão de tela encerrada.')
            : state === 'observed' ? tr('Registro observado. Consulte sua origem.')
            : state === 'incomplete' ? tr('Sequência com registros incompletos.')
            : state === 'pending' ? tr('Sequência em andamento ou sem resultado registrado.')
            : state === 'failed' ? tr('Sequência com falha ou recusa.')
            : tr('Resultado registrado. A confirmação exige evidência.');
          sequence.replaceChildren(h('p', { text: notice + (data.inspection.missing.length
            ? ' ' + data.inspection.missing.map(kind => labels[kind]?.() ?? kind).join(' · ') : '') }),
            ...(data.truncated ? [h('p', { text: tr('A sequência excede o limite de exibição.') })] : []),
            ...data.items.slice().reverse().map(item => h('details', {}, h('summary', {
              text: `${new Date(item.at).toLocaleString()} · ${labels[item.kind]?.() ?? item.kind} · ${item.actor || item.area} · ${item.target || ''}`,
            }), h('p', { text: [item.project, item.reference].filter(Boolean).join(' · ') }),
            ...(item.summary ? [h('p', { text: item.summary })] : []),
            ...(item.reason ? [h('p', { text: item.reason })] : []),
            ...(item.evidence ? [h('p', { text: item.evidence })] : []))));
        }).catch(() => { sequence.textContent = tr('Estado local indisponível.'); });
      } } }), sequence);
    }
    return container;
  }
  private row(e: EventRow): HTMLElement {
    const detail = h('details', {}, h('summary', { text: `${new Date(e.at).toLocaleTimeString()} · ${labels[e.kind]?.() ?? e.kind} · ${e.actor || e.area}` }),
      h('p', { text: [e.project, e.target, e.reason].filter(Boolean).join(' · ') }),
      h('p', { text: e.summary || '' }), h('p', { text: e.evidence || '' }));
    if (e.trace) detail.append(this.traceDetails(e.trace));
    if (e.kind === 'verified' && this.exportAvailable) {
      const notice = h('p', { role: 'status' });
      detail.append(h('button', { type: 'button', text: tr('Salvar no Obsidian'), on: { click: () => {
        void fetch('/api/audit/export', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: e.id }) }).then(res => {
          notice.textContent = res.ok ? tr('Registro salvo no Obsidian.') : tr('Não foi possível salvar no Obsidian.');
        }).catch(() => { notice.textContent = tr('Não foi possível salvar no Obsidian.'); });
      } } }), notice);
    }
    if (e.kind === 'reported' && e.project && e.summary && (e.area !== 'automation' || e.evidence)) {
      const summary = h('textarea', { attrs: { 'aria-label': tr('Resumo') } });
      summary.value = e.summary;
      const actor = h('input', { attrs: { placeholder: tr('Nome do revisor') } });
      const evidence = h('input', { attrs: { placeholder: tr('Evidência da verificação') } });
      const notice = h('p', { role: 'status' });
      const review = async (accepted: boolean) => {
        if (!actor.value.trim() || !evidence.value.trim()) { notice.textContent = tr('Informe o revisor e a evidência.'); return; }
        try {
          const response = await fetch('/api/audit/review', { method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: e.id, accepted, actor: actor.value, evidence: evidence.value, summary: summary.value }) });
          if (!response.ok) throw new Error('review');
          await this.refresh();
        } catch { notice.textContent = tr('Não foi possível registrar a revisão.'); }
      };
      detail.append(summary, actor, evidence,
        h('button', { type: 'button', text: tr('Validar resultado'), on: { click: () => void review(true) } }),
        h('button', { type: 'button', text: tr('Rejeitar resultado'), on: { click: () => void review(false) } }), notice);
    }
    return detail;
  }
}
