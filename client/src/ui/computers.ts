import { PANEL_ICONS } from './panel-icons';
// Lista de computadores da tailnet do próprio usuário. A fonte é a rota local somente-leitura /api/tailnet.
import type { UiComponent } from './context';
import { h, iconButton, setText } from './dom';
interface TailnetNode { id: string; name: string; dnsName?: string; os?: string; online: boolean; addresses: string[]; self?: true }
interface TailnetStatus { available: boolean; state: string; self?: TailnetNode; peers: TailnetNode[]; checkedAt: number; message?: string }

function nodeCard(node: TailnetNode): HTMLElement {
  const addresses = node.addresses.length ? node.addresses.join(' · ') : 'Endereço não informado';
  return h(
    'article',
    { class: `ui-computers__node${node.self ? ' is-self' : ''}` },
    h('span', { class: `ui-computers__dot${node.online ? ' is-online' : ''}`, attrs: { 'aria-hidden': 'true' } }),
    h('div', { class: 'ui-computers__node-main' },
      h('strong', { text: node.self ? `${node.name} · Este computador` : node.name }),
      h('span', { text: `${node.os ?? 'Sistema não informado'} · ${node.online ? 'Conectado à tailnet' : 'Desconectado'}` }),
      h('code', { text: addresses }),
      node.dnsName ? h('small', { text: node.dnsName }) : null,
    ),
  );
}

export class ComputersPanel implements UiComponent {
  readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private status: HTMLElement;
  private list: HTMLElement;
  private note: HTMLElement;
  private loading = false;

  constructor() {
    this.button = iconButton(PANEL_ICONS.computers, 'Computadores da rede Tailscale', () => void this.toggle(), 'ui-btn-computers');
    this.button.setAttribute('aria-haspopup', 'dialog');
    this.button.setAttribute('aria-expanded', 'false');
    const close = h('button', { class: 'ui-computers__close', type: 'button', text: '×', title: 'Fechar', attrs: { 'aria-label': 'Fechar computadores' }, on: { click: () => this.close() } });
    this.status = h('p', { class: 'ui-computers__status', role: 'status', attrs: { 'aria-live': 'polite' }, text: 'Consultando o Tailscale…' });
    this.list = h('div', { class: 'ui-computers__list' });
    this.note = h('p', { class: 'ui-computers__note', text: 'A rede Tailscale está visível. Para executar agentes em outro computador, ele também precisará do componente FX Worker conectado; este painel não instala nem executa nada nos peers.' });
    const refresh = h('button', { class: 'ui-computers__refresh', type: 'button', text: 'Atualizar lista', on: { click: () => void this.refresh() } });
    this.el = h('section', { class: 'ui-computers', role: 'dialog', attrs: { 'aria-label': 'Computadores da rede Tailscale', 'aria-hidden': 'true' }, hidden: true },
      h('header', { class: 'ui-computers__head' }, h('div', {}, h('span', { class: 'ui-computers__eyebrow', text: 'REDE PRIVADA' }), h('h2', { text: 'Computadores' })), close),
      this.status,
      this.list,
      this.note,
      refresh,
    );
  }

  render(): void {}

  private async toggle(): Promise<void> {
    if (!this.el.hidden) return this.close();
    this.el.hidden = false;
    this.el.setAttribute('aria-hidden', 'false');
    this.button.setAttribute('aria-expanded', 'true');
    await this.refresh();
  }

  private close(): void {
    this.el.hidden = true;
    this.el.setAttribute('aria-hidden', 'true');
    this.button.setAttribute('aria-expanded', 'false');
  }

  private async refresh(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    setText(this.status, 'Consultando o Tailscale…');
    try {
      const response = await fetch('/api/tailnet', { headers: { Accept: 'application/json' } });
      if (!response.ok) {
        setText(this.status, response.status === 404
          ? 'O serviço FX aberto está numa versão anterior. Atualize o painel para habilitar a leitura da rede Tailscale.'
          : `O serviço FX recusou a consulta (HTTP ${response.status}).`);
        this.list.replaceChildren();
        return;
      }
      const data = (await response.json()) as TailnetStatus;
      this.list.replaceChildren(...(data.self ? [nodeCard(data.self), ...data.peers.map(nodeCard)] : data.peers.map(nodeCard)));
      setText(this.status, data.available ? `${data.peers.filter((peer) => peer.online).length} computadores conectados · consulta somente leitura` : (data.message ?? 'Tailscale indisponível.'));
      this.el.classList.toggle('is-connected', data.available);
      if (!data.available) this.list.replaceChildren();
    } catch {
      this.list.replaceChildren();
      setText(this.status, 'Não foi possível alcançar a API local do FX. Confira se o serviço está ativo e atualizado.');
    } finally {
      this.loading = false;
    }
  }
}
