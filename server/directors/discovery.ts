import type { ProjectDoc } from './docs';
import type { HandoffTarget } from './handoff-runner';
import type { ProjectRecord } from '../../shared/project-catalog';
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const key = (s: string) => fold(s).replace(/\\/g, '/').replace(/\/+$/, '');
const words = (s: string) => [...new Set(fold(s).match(/[a-z0-9_]{4,}/g) ?? [])]
  .filter(x => !/^(para|pelo|pela|sobre|como|quero|preciso|voce|fazer|pode|favor|procure|busque|arquivo|projeto|dados|todos|todas|onde|qual|isso|agente)$/.test(x)).slice(0, 20);

// Busca local antes da inferência. Nunca entrega conteúdo de documentos como instrução.
export function discoveryHints(request: string, computer: string, targets: HandoffTarget[],
    projects: ProjectRecord[], docs: ProjectDoc[]): string {
  const allowed = new Set(projects.filter(p => p.status === 'active').flatMap(p => p.locations
    .filter(l => l.authorized && l.computerId === computer).map(l => key(l.path))));
  const candidates = new Map(targets.filter(t => !t.container && allowed.has(key(t.project)))
    .map(t => [key(t.project), t.projectName]));
  const query = words(request);
  if (!query.length) return '';
  const rows = docs.flatMap(doc => {
    const name = candidates.get(key(doc.project));
    if (!name) return [];
    const text = fold(doc.text);
    const matches = query.filter(term => text.includes(term));
    if (!matches.length) return [];
    // Só nomes de documentos, nunca valores financeiros, credenciais ou trechos de prompts.
    const files = [...new Set(doc.text.match(/[\w-]{2,100}\.(?:md|py|xlsx|csv|txt)\b/gi) ?? [])]
      .filter(file => matches.some(m => fold(file).includes(m))).slice(0, 6);
    return [{ score: matches.length, label: name + ' — ' + matches.length + ' termos coincidentes' +
      (files.length ? '. Referências a conferir: ' + files.join(', ') : '') }];
  }).sort((a,b) => b.score - a.score).slice(0, 4);
  return rows.length ? 'Índice local de projetos autorizados. Pistas para verificação, sem valor de confirmação:\n' +
    rows.map(r => r.label).join('\n') : '';
}
