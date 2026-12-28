import { tr } from '../../../shared/i18n';
import { h } from './dom';

interface Health {
  collectedAt: number;
  server: { state: string };
  gateway: { state: string };
  workers: { state: 'unknown' } | { state: 'available'; online: number; offline: number; setupRequired: number };
  queues: { state: 'unknown' } | { state: 'available'; proposed: number; sent: number; working: number; failed: number };
  features: Array<{ name: string; configured: boolean }>;
}

export class OperationsHealthPanel {
  readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private readonly body: HTMLElement;
  private sequence = 0;

  constructor() {
    this.button = h('button', { type: 'button', class: 'ui-computers__refresh', text: tr('Saúde do painel'), on: { click: () => this.open() } }) as HTMLButtonElement;
    this.button.setAttribute('aria-haspopup', 'dialog');
    this.body = h('div', { role: 'status' });
    this.el = h('section', { class: 'ui-computers', role: 'dialog', hidden: true, attrs: { 'aria-label': tr('Saúde do painel') } },
      h('header', { class: 'ui-computers__head' }, h('h2', { text: tr('Saúde do painel') }),
        h('button', { type: 'button', text: '×', class: 'ui-computers__close', attrs: { 'aria-label': tr('Fechar') }, on: { click: () => this.close() } })),
      this.body,
      h('button', { type: 'button', class: 'ui-computers__refresh', text: tr('Atualizar'), on: { click: () => void this.refresh() } }),
    );
    this.el.addEventListener('keydown', (event) => { if (event.key === 'Escape') this.close(); });
  }

  render(): void {}
  private open(): void { this.el.hidden = false; void this.refresh(); }
  private close(): void { this.sequence++; this.el.hidden = true; this.button.focus(); }
  private async refresh(): Promise<void> {
    const sequence = ++this.sequence;
    this.body.replaceChildren(h('p', { text: tr('Consultando estado local…') }));
    try {
      const response = await fetch('/api/operations-health', { cache: 'no-store' });
      if (!response.ok) throw new Error('unavailable');
      const data = await response.json() as Health;
      if (sequence !== this.sequence) return;
      const state = (value: string) => value === 'available' ? tr('Disponível') : value === 'unavailable' ? tr('Indisponível') : tr('Desconhecido');
      const row = (label: string, value: string) => h('p', {}, h('strong', { text: label }), h('span', { text: ` · ${value}` }));
      this.body.replaceChildren(
        row(tr('Servidor'), state(data.server.state)),
        row(tr('Gateway'), state(data.gateway.state)),
        row(tr('Workers'), data.workers.state === 'available'
          ? tr('{0} online · {1} offline · {2} em preparação', [String(data.workers.online), String(data.workers.offline), String(data.workers.setupRequired)]) : state(data.workers.state)),
        data.workers.state === 'available' && 'lastSeen' in data.workers && data.workers.lastSeen
          ? h('small', { text: tr('Último contato registrado · {0}', [new Date(Number(data.workers.lastSeen)).toLocaleString()]) }) : h('span'),
        row(tr('Filas'), data.queues.state === 'available'
          ? tr('{0} propostas · {1} enviadas · {2} em execução · {3} falhas', [String(data.queues.proposed), String(data.queues.sent), String(data.queues.working), String(data.queues.failed)]) : state(data.queues.state)),
        h('p', { text: tr('Integrações configuradas') }),
        h('small', { text: tr('A configuração da rota não confirma a ativação da integração.') }),
        ...data.features.map((feature) => row(feature.name, feature.configured ? tr('Configurada') : tr('Não configurada'))),
        h('small', { text: tr('Coleta local · {0}', [new Date(data.collectedAt).toLocaleString()]) }),
      );
    } catch {
      if (sequence === this.sequence) this.body.replaceChildren(h('p', { text: tr('Estado local indisponível.') }));
    }
  }
}
