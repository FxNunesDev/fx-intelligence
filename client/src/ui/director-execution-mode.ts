import { tr } from '../../../shared/i18n';

export type ExecutionMode = 'plan' | 'build';
const selected = new Map<string, ExecutionMode | 'auto'>();
const key = (id: string) => 'fx:director-execution-mode:v1:' + id;

export function directorExecutionMode(id: string): ExecutionMode | undefined {
  let value = selected.get(id);
  if (!value) {
    try {
      const saved = localStorage.getItem(key(id));
      if (saved === 'plan' || saved === 'build' || saved === 'auto') value = saved;
    } catch { /* armazenamento indisponível */ }
  }
  return value === 'plan' || value === 'build' ? value : undefined;
}

export function directorExecutionModeControl(id: string): HTMLSelectElement {
  const select = document.createElement('select');
  select.className = 'ui-hub__model ui-hub__execution-mode';
  select.setAttribute('aria-label', tr('Modo dos agentes'));
  select.title = tr('Modo dos agentes');
  select.append(new Option(tr('Automático'), 'auto'), new Option(tr('Planejar'), 'plan'), new Option(tr('Executar'), 'build'));
  select.value = directorExecutionMode(id) ?? 'auto';
  select.addEventListener('change', () => {
    const mode = select.value === 'plan' || select.value === 'build' ? select.value : 'auto';
    selected.set(id, mode);
    try { localStorage.setItem(key(id), mode); } catch { /* armazenamento indisponível */ }
  });
  return select;
}
