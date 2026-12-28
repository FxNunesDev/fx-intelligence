import type { KnowledgeDiagnostics, KnowledgeSearchResponse } from '../../../shared/knowledge';
import { tr } from '../../../shared/i18n';
import { h } from './dom';

export function knowledgeDiagnosticsGroup(): HTMLElement {
  const body = h('div', { class: 'ui-set__hint', role: 'status' });
  const query = h('input', { type: 'search', attrs: { 'aria-label': tr('Buscar no Obsidian'), placeholder: tr('Buscar no Obsidian') } });
  const results = h('div', { class: 'ui-set__hint', role: 'status' });
  const search = h('form', { on: { submit: (event) => {
    event.preventDefault();
    const q = query.value.trim();
    if (!q) return;
    results.textContent = tr('Consultando índice…');
    void fetch('/api/knowledge/search?' + new URLSearchParams({ q }), { cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const data = await res.json() as KnowledgeSearchResponse;
        results.replaceChildren(...(data.results.length
          ? data.results.map((note) => h('div', {}, h('strong', { text: note.title }),
            h('p', { text: note.path }), h('p', { text: note.snippet })))
          : [h('p', { text: tr('Nenhum resultado') })]));
      }).catch(() => { results.textContent = tr('Diagnóstico indisponível'); });
  } } }, query, h('button', { type: 'submit', text: tr('Buscar no Obsidian') }));
  const details = h('details', { class: 'ui-set-group' }, h('summary', { text: tr('Obsidian') }), search, results, body);
  let sequence = 0;
  details.addEventListener('toggle', () => {
    if (!details.open) return;
    const request = ++sequence;
    body.textContent = tr('Consultando índice…');
    void fetch('/api/knowledge/diagnostics', { cache: 'no-store' }).then(async (res) => {
      if (!res.ok) throw new Error();
      const data = await res.json() as KnowledgeDiagnostics;
      if (request !== sequence) return;
      const reasons: Record<string, string> = {
        disabled: tr('Desligado'), root_missing: tr('Raiz ausente'), root_unreadable: tr('Raiz sem acesso'),
        scopes_missing: tr('Escopo ausente'), scopes_invalid: tr('Escopo inválido'), unavailable: tr('Indisponível'),
      };
      body.replaceChildren(
        h('p', { text: data.available ? tr('Índice disponível') : reasons[data.reason ?? ''] ?? tr('Indisponível') }),
        h('p', { text: tr('Notas indexadas: {0}', [String(data.notesIndexed)]) }),
        h('p', { text: data.lastIndexAt ? tr('Última indexação: {0}', [new Date(data.lastIndexAt).toLocaleString()]) : tr('Indexação ainda não informada') }),
        ...data.scopes.map((scope) => h('p', { text: tr('Escopo {0} · {1} nota(s)', [String(scope.number), String(scope.notesIndexed)]) })),
      );
    }).catch(() => { if (request === sequence) body.textContent = tr('Diagnóstico indisponível'); });
  });
  return details;
}
