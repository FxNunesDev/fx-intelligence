// Tela do terminal interativo (xterm.js) ligada a um pty do servidor (server/pty/manager.ts): saída pelo SSE
// GET /api/pty/:id/stream (reset | data | exit) e teclas/tamanho por POST. Carregado sob demanda (import
// dinâmico em ui/pty.ts): o xterm só entra quando alguém abre um terminal interativo.
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { InputQueues, postPty } from './ptyapi';
import { tr } from '../../../shared/i18n';

const RESIZE_DEBOUNCE_MS = 120;
/** Estado da ligação com o pty, para a barra da janela. */
export type PaneLink = 'live' | 'reconnecting' | 'lost';

export class PtyPane {
  readonly el: HTMLElement;
  private term: Terminal;
  private fit: FitAddon;
  private es: EventSource | null = null;
  private id: string | null = null;
  private exited = false;
  /** O servidor não conhece mais este pty: não adianta mandar teclas. */
  private lost = false;
  private lastNotice = { text: '', at: 0 };
  /** Entrada ainda não enviada, por pty: trocar de aba no meio de um envio não manda teclas ao pty errado. */
  private input = new InputQueues((id, err) => {
    if (this.id === id) this.notice(tr('não foi possível enviar: {0}', [err.message]));
  });
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;
  private ro: ResizeObserver;
  /** Busca na tela: texto procurado e ocorrências (linha absoluta no buffer). */
  private searchQuery = '';
  private matches: Array<{ row: number; col: number; len: number }> = [];
  private matchIndex = -1;
  /** Atalhos que precisam da janela (Ctrl+F busca, Ctrl+=/- fonte): o painel decide o que fazer. */
  onSearch: () => void = () => undefined;
  onZoomKey: (delta: number | 'reset') => void = () => undefined;

  /**
   * `onExit`: o pty terminou. `onLink`: a ligação caiu ou voltou ('lost' = o servidor não conhece mais o pty, por
   * exemplo depois de reiniciar). `onLeave`: F6 (sair do terminal sem fechar a janela).
   */
  constructor(
    private onExit: () => void,
    private onLink: (state: PaneLink) => void = () => undefined,
    private onLeave: () => void = () => undefined,
  ) {
    this.el = document.createElement('div');
    this.el.className = 'ui-pty__screen';
    this.term = new Terminal({
      cursorBlink: true,
      fontFamily: "'Cascadia Mono', Consolas, Menlo, monospace",
      fontSize: 14,
      lineHeight: 1.2,
      scrollback: 5000,
      theme: {
        background: '#282a36',
        foreground: '#f8f8f2',
        cursor: '#f8f8f2',
        cursorAccent: '#282a36',
        selectionBackground: '#44475a',
        black: '#21222c',
        red: '#ff5555',
        green: '#50fa7b',
        yellow: '#f1fa8c',
        blue: '#bd93f9',
        magenta: '#ff79c6',
        cyan: '#8be9fd',
        white: '#f8f8f2',
        brightBlack: '#6272a4',
        brightRed: '#ff6e6e',
        brightGreen: '#69ff94',
        brightYellow: '#ffffa5',
        brightBlue: '#d6acff',
        brightMagenta: '#ff92df',
        brightCyan: '#a4ffff',
        brightWhite: '#ffffff',
      },
    });
    this.fit = new FitAddon();
    this.term.loadAddon(this.fit);
    this.term.open(this.el);
    // F6 tira o foco do terminal (todas as outras teclas, Tab e Esc inclusive, são do Claude Code).
    this.term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return e.key !== 'F6';
      const ctrl = e.ctrlKey || e.metaKey;
      if (!ctrl && e.key === 'F6') {
        e.preventDefault();
        this.onLeave();
        return false;
      }
      // Atalhos do terminal (os mesmos do Windows Terminal / VS Code).
      if ((ctrl && e.shiftKey && (e.key === 'C' || e.key === 'c')) || (ctrl && e.key === 'Insert')) {
        this.copySelection();
        return false;
      }
      if ((ctrl && e.shiftKey && (e.key === 'V' || e.key === 'v')) || (!ctrl && e.shiftKey && e.key === 'Insert')) {
        void this.pasteClipboard();
        return false;
      }
      if (ctrl && !e.shiftKey && (e.key === 'f' || e.key === 'F')) {
        e.preventDefault();
        this.onSearch();
        return false;
      }
      if (ctrl && (e.key === '=' || e.key === '+')) {
        this.onZoomKey(1);
        return false;
      }
      if (ctrl && e.key === '-') {
        this.onZoomKey(-1);
        return false;
      }
      if (ctrl && e.key === '0') {
        this.onZoomKey('reset');
        return false;
      }
      return true;
    });
    this.term.onData((d) => this.send(d));
    this.term.onResize(({ cols, rows }) => this.scheduleResize(cols, rows));
    this.ro = new ResizeObserver(() => this.refit());
    this.ro.observe(this.el);
  }

  get ptyId(): string | null {
    return this.id;
  }

  /** Liga a tela a um pty do servidor (outro pty = tela nova). */
  attach(id: string): void {
    if (this.id === id && this.es) return;
    this.detach();
    this.id = id;
    this.exited = false;
    this.lost = false;
    this.term.reset();
    const es = new EventSource(`/api/pty/${encodeURIComponent(id)}/stream`);
    this.es = es;
    es.addEventListener('reset', (e) => {
      this.onLink('live');
      this.term.reset();
      this.term.write(parse(e));
      this.refit(true);
    });
    es.addEventListener('data', (e) => this.term.write(parse(e)));
    es.addEventListener('exit', (e) => {
      this.exited = true;
      let code = 0;
      try {
        code = (JSON.parse((e as MessageEvent<string>).data) as { code?: number }).code ?? 0;
      } catch {
        // sem código
      }
      this.term.write(`\r\n\x1b[2m[${code ? tr('Sessão encerrada (código {0})', [code]) : tr('Sessão encerrada')}]\x1b[0m\r\n`);
      es.close();
      this.onExit();
    });
    // Caiu: o EventSource tenta de novo sozinho; fechado (o servidor respondeu erro, ex.: 404 depois de reiniciar)
    // não volta mais.
    es.addEventListener('error', () => {
      if (this.es !== es || this.exited) return;
      if (es.readyState === EventSource.CLOSED) {
        this.es = null;
        this.lost = true;
        this.onLink('lost');
      } else this.onLink('reconnecting');
    });
  }

  detach(): void {
    this.es?.close();
    this.es = null;
    this.id = null;
  }

  focus(): void {
    this.term.focus();
  }

  /** Aumenta/diminui a fonte (10..24) e devolve o tamanho novo. */
  zoom(delta: number): number {
    return this.setFontSize((this.term.options.fontSize ?? 14) + delta);
  }

  /** Define a fonte (10..24) e devolve o tamanho aplicado. */
  setFontSize(size: number): number {
    const next = Math.max(10, Math.min(24, Math.round(size)));
    this.term.options.fontSize = next;
    this.refit(true);
    return next;
  }

  /** Copia a seleção (Ctrl+Shift+C); sem seleção, não faz nada. */
  copySelection(): void {
    const text = this.term.getSelection();
    if (text) void navigator.clipboard?.writeText(text).catch(() => undefined);
  }

  /** Cola a área de transferência no pty (Ctrl+Shift+V). */
  async pasteClipboard(): Promise<void> {
    try {
      const text = await navigator.clipboard?.readText();
      if (text) this.term.paste(text);
    } catch {
      // permissão negada: o usuário usa o menu do navegador
    }
  }

  /**
   * Procura `query` na tela (scrollback incluído). Devolve a posição da ocorrência atual (1-based) e o total.
   * A ocorrência fica selecionada e centralizada, sem alterar nada do que o shell desenhou.
   */
  search(query: string, forward = true): { index: number; total: number } {
    const q = query.toLocaleLowerCase();
    if (!q) return this.clearSearch();
    if (q !== this.searchQuery) {
      this.searchQuery = q;
      this.matches = [];
      const buf = this.term.buffer.active;
      for (let row = 0; row < buf.length; row++) {
        const line = buf.getLine(row)?.translateToString(true) ?? '';
        const hay = line.toLocaleLowerCase();
        let at = hay.indexOf(q);
        while (at !== -1) {
          this.matches.push({ row, col: at, len: q.length });
          at = hay.indexOf(q, at + q.length);
        }
      }
      this.matchIndex = -1;
    }
    const total = this.matches.length;
    if (!total) {
      this.term.clearSelection();
      return { index: 0, total: 0 };
    }
    this.matchIndex = forward
      ? (this.matchIndex + 1) % total
      : (this.matchIndex - 1 + total) % total;
    const m = this.matches[this.matchIndex]!;
    const top = Math.max(0, m.row - Math.floor(this.term.rows / 2));
    this.term.scrollToLine(top);
    const viewport = this.term.buffer.active.viewportY;
    this.term.select(m.col, m.row - viewport, m.len);
    return { index: this.matchIndex + 1, total };
  }

  /** Limpa a busca e a seleção. */
  clearSearch(): { index: number; total: number } {
    this.searchQuery = '';
    this.matches = [];
    this.matchIndex = -1;
    this.term.clearSelection();
    return { index: 0, total: 0 };
  }

  /** Copia toda a tela (scrollback incluído) e devolve o texto. */
  copyAll(): string {
    this.term.selectAll();
    const text = this.term.getSelection();
    this.term.clearSelection();
    return text;
  }

  /** Envia texto como se tivesse sido colado no terminal (respeita o pty atual). */
  pasteText(text: string): void {
    this.term.paste(text);
    this.term.focus();
  }

  /** Limpa a tela (Ctrl+L do shell não é necessário). */
  clear(): void {
    this.term.clear();
  }

  /** Reajusta colunas/linhas ao tamanho do elemento (`force` reenvia ao servidor mesmo sem mudança). */
  refit(force = false): void {
    if (!this.el.isConnected || this.el.clientWidth < 40 || this.el.clientHeight < 40) return;
    const before = `${this.term.cols}x${this.term.rows}`;
    try {
      this.fit.fit();
    } catch {
      return;
    }
    if (force && before === `${this.term.cols}x${this.term.rows}`) this.scheduleResize(this.term.cols, this.term.rows);
  }

  private send(data: string): void {
    if (this.id && !this.exited && !this.lost) this.input.send(this.id, data);
  }

  /** Linha de aviso na tela (fora do que o Claude Code desenha). */
  private notice(text: string): void {
    // Tecla a tecla com o servidor fora do ar: um aviso só.
    const now = Date.now();
    if (text === this.lastNotice.text && now - this.lastNotice.at < 3000) return;
    this.lastNotice = { text, at: now };
    this.term.write(`\r\n\x1b[33m[${text}]\x1b[0m\r\n`);
  }

  private scheduleResize(cols: number, rows: number): void {
    if (this.resizeTimer) clearTimeout(this.resizeTimer);
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = null;
      if (this.id && !this.exited) void postPty(`/api/pty/${encodeURIComponent(this.id)}/resize`, { cols, rows }).catch(() => undefined);
    }, RESIZE_DEBOUNCE_MS);
  }
}

function parse(e: Event): string {
  try {
    const v = JSON.parse((e as MessageEvent<string>).data) as unknown;
    return typeof v === 'string' ? v : '';
  } catch {
    return '';
  }
}
