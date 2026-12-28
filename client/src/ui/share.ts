import { PANEL_ICONS } from './panel-icons';
// FX Share: entregas de arquivos entre PCs pela pasta compartilhada do SRV. O painel só lê os
// manifestos e mostra origem/destino; não executa nada que chega.
import type { UiComponent, UiContext } from './context';
import { h, iconButton, setText, setTitle } from './dom';
import { tr } from '../../../shared/i18n';

interface SharePeer { pc: string; agent?: string; project?: string }
interface ShareDelivery {
  id: string;
  from: SharePeer;
  to: SharePeer;
  message?: string;
  files: string[];
  totalFiles?: number;
  truncated?: boolean;
  createdAt: number;
  status: 'pending' | 'received';
}
interface ShareSnapshot { available: boolean; root: string; error?: string; deliveries: ShareDelivery[] }

export class SharePanel implements UiComponent {
  readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private status: HTMLElement;
  private list: HTMLElement;
  private note: HTMLElement;
  private badge: HTMLElement;
  private loading = false;
  private initialized = false;
  private feature: boolean | undefined;
  private seen = new Set<string>();
  private lastCount = -1;

  constructor(private readonly ctx: UiContext) {
    this.button = iconButton(PANEL_ICONS.share, tr('Compartilhado entre PCs (FX Share)'), () => void this.toggle(), 'ui-btn-share');
    this.button.setAttribute('aria-haspopup', 'dialog');
    this.button.setAttribute('aria-expanded', 'false');
    this.badge = h('span', { class: 'ui-share__badge', hidden: true });
    this.button.append(this.badge);
    const close = h('button', { class: 'ui-computers__close', type: 'button', text: '×', attrs: { 'aria-label': tr('Fechar Compartilhado') }, on: { click: () => this.close() } });
    this.status = h('p', { class: 'ui-computers__status', role: 'status', attrs: { 'aria-live': 'polite' }, text: tr('Consultando a pasta compartilhada…') });
    this.list = h('div', { class: 'ui-computers__list ui-share__list' });
    this.note = h('p', { class: 'ui-computers__note', text: tr('Pasta comum do SRV. O agente de origem copia os arquivos para inbox\\<PC-DESTINO>\\ e grava um manifesto .json; o destino confirma aqui. Nada é executado pelo painel.') });
    const refresh = h('button', { class: 'ui-computers__refresh', type: 'button', text: tr('Atualizar'), on: { click: () => void this.refresh() } });
    this.el = h('section', { class: 'ui-computers ui-share', role: 'dialog', attrs: { 'aria-label': tr('Compartilhado entre PCs'), 'aria-hidden': 'true' }, hidden: true },
      h('header', { class: 'ui-computers__head' }, h('div', {}, h('span', { class: 'ui-computers__eyebrow', text: 'FX SHARE' }), h('h2', { text: tr('Compartilhado') })), close),
      this.status,
      this.list,
      this.note,
      refresh,
    );
    void this.refresh(false);
    window.setInterval(() => { if (!document.hidden) void this.refresh(false); }, 30_000);
  }

  render(): void {
    // A lista é atualizada por refresh(); nada a fazer a cada quadro.
  }

  private async toggle(): Promise<void> {
    if (!this.el.hidden) return this.close();
    this.el.hidden = false;
    this.el.setAttribute('aria-hidden', 'false');
    this.button.setAttribute('aria-expanded', 'true');
    await this.refresh(true);
  }

  private close(): void {
    this.el.hidden = true;
    this.el.setAttribute('aria-hidden', 'true');
    this.button.setAttribute('aria-expanded', 'false');
  }

  private async refresh(open = false): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    if (open) setText(this.status, tr('Consultando a pasta compartilhada…'));
    try {
      if (this.feature === undefined) {
        try {
          const health = await fetch('/api/health', { cache: 'no-store' });
          const body = (await health.json().catch(() => ({}))) as { features?: { share?: boolean } };
          this.feature = body.features?.share === true;
        } catch {
          this.feature = false;
        }
      }
      if (!this.feature) {
        setText(this.status, tr('FX Share ainda não está ativo neste servidor. Reinicie o painel sem tarefa ativa para ativar a rota.'));
        this.list.replaceChildren();
        this.setBadge(0);
        return;
      }
      const response = await fetch('/api/share', { cache: 'no-store' });
      const data = (await response.json().catch(() => ({}))) as ShareSnapshot;
      if (!response.ok || !data.available) {
        setText(this.status, data.error ? tr('FX Share indisponível: {0}', [data.error]) : tr('FX Share indisponível.'));
        this.list.replaceChildren();
        setText(this.note, tr('Configure o compartilhamento no SRV e defina FX_SHARE_DIR no painel. Caminho atual: {0}', [data.root ?? '—']));
        this.setBadge(0);
        return;
      }
      const pending = data.deliveries.filter((item) => item.status === 'pending');
      this.setBadge(pending.length);
      setText(this.status, pending.length ? tr('{0} entrega(s) pendente(s) · {1}', [pending.length, data.root]) : tr('Nenhuma entrega pendente · {0}', [data.root]));
      this.renderList(data.deliveries);
      if (this.initialized) {
        for (const delivery of pending) if (!this.seen.has(delivery.id)) this.notify(delivery);
      }
      this.initialized = true;
      for (const delivery of data.deliveries) this.seen.add(delivery.id);
    } catch {
      setText(this.status, tr('Não foi possível falar com a API local do FX.'));
      this.setBadge(0);
    } finally {
      this.loading = false;
    }
  }

  private setBadge(count: number): void {
    this.badge.hidden = count === 0;
    if (count !== this.lastCount) {
      this.lastCount = count;
      setText(this.badge, String(count));
      this.button.classList.toggle('has-share', count > 0);
    }
  }

  private renderList(deliveries: ShareDelivery[]): void {
    if (!deliveries.length) {
      this.list.replaceChildren(h('p', { class: 'ui-share__empty', text: tr('Nenhuma entrega registrada.') }));
      return;
    }
    this.list.replaceChildren(...deliveries.slice(0, 40).map((delivery) => this.row(delivery)));
  }

  private row(delivery: ShareDelivery): HTMLElement {
    const from = delivery.from.agent ? `${delivery.from.pc} · ${delivery.from.agent}` : delivery.from.pc;
    const to = delivery.to.agent ? `${delivery.to.pc} · ${delivery.to.agent}` : delivery.to.pc;
    const filesHost = h('div', { class: 'ui-share__files' });
    const appendFiles = (names: string[], offset: number): void => {
      for (const [index, name] of names.entries()) {
        filesHost.append(h('a', {
          class: 'ui-share__file',
          text: name,
          title: tr('Abrir {0}', [name]),
          attrs: { href: `/api/share/file/${encodeURIComponent(delivery.id)}/${offset + index}`, target: '_blank', rel: 'noopener' },
        }));
      }
    };
    appendFiles(delivery.files, 0);
    let loaded = delivery.files.length;
    let total = Math.max(delivery.totalFiles ?? loaded, loaded);
    const loadMore = async (button: HTMLButtonElement): Promise<void> => {
      button.disabled = true;
      try {
        const response = await fetch(`/api/share/${encodeURIComponent(delivery.id)}/files?offset=${loaded}&limit=200`, { cache: 'no-store' });
        const body = await response.json().catch(() => ({})) as { files?: string[]; totalFiles?: number };
        if (!response.ok || !Array.isArray(body.files) || !body.files.length) throw new Error('lista indisponível');
        appendFiles(body.files, loaded);
        loaded += body.files.length;
        total = Math.max(body.totalFiles ?? total, loaded);
        if (loaded < total && filesHost.isConnected) {
          button.textContent = tr('Mostrar mais arquivos ({0} restantes)', [String(total - loaded)]);
          button.disabled = false;
        } else button.remove();
      } catch {
        button.disabled = false;
        this.ctx.announce(tr('Não foi possível carregar mais arquivos.'));
      }
    };
    let more: HTMLButtonElement | null = null;
    if (loaded < total) {
      more = h('button', {
        class: 'ui-share__action', type: 'button', text: tr('Mostrar mais arquivos ({0} restantes)', [String(total - loaded)]),
        on: { click: () => { if (more) void loadMore(more); } },
      });
    }
    const receive = delivery.status === 'pending'
      ? h('button', {
        class: 'ui-share__action', type: 'button', text: tr('Marcar recebido'),
        on: { click: () => void this.receive(delivery) },
      })
      : h('span', { class: 'ui-share__done', text: tr('Recebido') });
    return h('article', { class: `ui-share__item${delivery.status === 'received' ? ' is-received' : ''}` },
      h('div', { class: 'ui-share__route' }, h('strong', { text: from }), h('span', { text: '→' }), h('strong', { text: to })),
      delivery.to.project ? h('small', { class: 'ui-share__project', text: delivery.to.project }) : null,
      delivery.message ? h('p', { class: 'ui-share__message', text: delivery.message }) : null,
      total ? filesHost : h('small', { class: 'ui-share__empty', text: tr('Sem arquivos listados.') }),
      total > loaded || total > 0 ? h('small', { class: 'ui-share__empty', text: tr('{0} arquivo(s) na entrega', [String(total)]) }) : null,
      more,
      h('div', { class: 'ui-share__foot' },
        h('time', { class: 'ui-share__time', text: new Date(delivery.createdAt).toLocaleString() }),
        receive,
      ),
    );
  }

  private async receive(delivery: ShareDelivery): Promise<void> {
    try {
      const response = await fetch(`/api/share/${encodeURIComponent(delivery.id)}/received`, { method: 'POST' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      this.seen.add(delivery.id);
      this.ctx.announce(tr('Entrega de {0} marcada como recebida.', [delivery.from.pc]));
      await this.refresh(false);
    } catch {
      this.ctx.announce(tr('Não foi possível marcar a entrega como recebida.'));
    }
  }

  private notify(delivery: ShareDelivery): void {
    const toast = h('div', { class: 'ui-share__toast', role: 'status' },
      h('strong', { text: `${delivery.from.pc} → ${delivery.to.pc}` }),
      h('span', { text: delivery.message || delivery.files.join(', ') || tr('Entrega de arquivos') }),
    );
    this.ctx.root.append(toast);
    window.setTimeout(() => toast.remove(), 8_000);
  }
}
