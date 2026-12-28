import { type ControlScreen } from '../../../shared/control-screens';
import { isLoopbackHostname } from '../net/access';

/** Registra mudanças de visibilidade do DOM, sem conteúdo das conversas. */
export function observeScreen(screen: ControlScreen, element: HTMLElement, mode: 'hidden' | 'class' = 'hidden'): () => void {
  if (typeof MutationObserver === 'undefined' || typeof location === 'undefined' || !isLoopbackHostname(location.hostname)) return () => {};
  const popover = element.hasAttribute('popover');
  const dialog = element.tagName === 'DIALOG';
  const isVisible = () => popover ? element.matches(':popover-open') || element.classList.contains('is-open')
    : dialog ? element.hasAttribute('open') : mode === 'class' ? element.classList.contains('is-open') : !element.hidden;
  let visible = isVisible();
  let session = '';
  let queue = Promise.resolve();
  const send = (phase: 'opened' | 'closed', id: string) => {
    queue = queue.then(async () => {
      const body = JSON.stringify({ screen, phase, session: id });
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const response = await fetch('/api/audit/screen', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true,
          });
          if (response.ok) return;
          if (response.status < 500) break;
        } catch { /* tenta uma vez novamente */ }
        if (!attempt) await new Promise(resolve => setTimeout(resolve, 500));
      }
      console.warn('[FX] Não foi possível registrar a visibilidade da tela.', screen, phase);
    });
  };
  const update = () => {
    const next = isVisible();
    if (next === visible) return;
    visible = next;
    if (next) {
      session = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
      send('opened', session);
    } else if (session) {
      send('closed', session);
      session = '';
    }
  };
  const observer = new MutationObserver(update);
  if (popover) element.addEventListener('toggle', update);
  observer.observe(element, { attributes: true, attributeFilter: [popover ? 'class' : dialog ? 'open' : mode === 'class' ? 'class' : 'hidden'] });
  return () => { observer.disconnect(); if (popover) element.removeEventListener('toggle', update); };
}
