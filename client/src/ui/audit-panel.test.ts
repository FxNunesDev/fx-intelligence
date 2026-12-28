import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuditPanel } from './audit-panel';

class ElementStub {
  textContent = '';
  value = '';
  checked = false;
  hidden = false;
  children: Array<ElementStub | string> = [];
  listeners: Record<string, () => void> = {};
  setAttribute() {}
  addEventListener(name: string, fn: () => void) { this.listeners[name] = fn; }
  append(...children: Array<ElementStub | string>) { this.children.push(...children); }
  replaceChildren(...children: Array<ElementStub | string>) { this.children = children; }
  focus() {}
  text(): string { return this.textContent + this.children.map(c => typeof c === 'string' ? c : c.text()).join(' '); }
}

afterEach(() => vi.unstubAllGlobals());

describe('controle das tarefas no painel', () => {
  it('exibe resultado, motivo e evidência na sequência', async () => {
    vi.stubGlobal('document', { createElement: () => new ElementStub() });
    vi.stubGlobal('fetch', async () => ({ ok: true, json: async () => ({
      inspection: { state: 'failed', missing: [] }, truncated: false,
      items: [{ at: 12345, kind: 'failed', area: 'director', reference: 'd1', summary: 'Resposta do agente',
        reason: 'Arquivo ausente', evidence: 'Registro 42' }],
    }) }));
    const panel = new AuditPanel() as unknown as { traceDetails(trace: string): ElementStub };
    const trace = panel.traceDetails('turn');
    (trace.children[0] as ElementStub).listeners.click();
    await vi.waitFor(() => expect(trace.text()).toContain('Resposta do agente'));
    expect(trace.text()).toContain('Arquivo ausente');
    expect(trace.text()).toContain('Registro 42');
  });
  it('mostra lacunas e permite localizar a sequência', async () => {
    vi.stubGlobal('document', { createElement: () => new ElementStub() });
    vi.stubGlobal('fetch', async (url: string) => ({
      ok: true,
      json: async () => url === '/api/audit/control'
        ? { items: [{ trace: 'task:123', state: 'stalled', missing: ['delivered'], lastAt: 12345, suggestion: 'Conferir recebimento' }] }
        : url.startsWith('/api/audit/daily') ? { counts: {}, recurring: [] }
        : url === '/api/audit/coverage' ? { date: '', screens: [], officeObservations: 0 }
        : { items: [] },
    }));
    const panel = new AuditPanel();
    await (panel as unknown as { refresh(): Promise<void> }).refresh();
    const text = (panel.el as unknown as ElementStub).text();
    expect(text).toContain('task:123');
    expect(text).toContain('Sem resposta no prazo');
    expect(text).toContain('Entregue');
    expect(text).toContain('Ver sequência');
  });
});
