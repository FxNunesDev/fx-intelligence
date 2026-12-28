// Traduz um pedido de permissão do OpenCode (Permission.Request: action + resources) para o cartão do escritório:
// título no estilo da ferramenta ("Bash(npm test)", "Edit(src/app.ts)"), resumo em PT-BR e prévia dos argumentos.
import { truncate } from '../../../shared/activity';
import type { TerminalInputKind } from '../../../shared/types';
import { tr } from '../../../shared/i18n';
import { describeOpenCodeTool } from './activity';

type Rec = Record<string, unknown>;

export interface OpenCodePermissionView {
  /** Nome normalizado da ferramenta (Bash, Edit, Write...). */
  tool: string;
  title: string;
  text: string;
  icon: string;
  input?: string;
  inputKind?: TerminalInputKind;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : [];
}

const ACTION_TOOL: Readonly<Record<string, { tool: string; field: string; inputKind?: TerminalInputKind }>> = {
  bash: { tool: 'shell', field: 'command', inputKind: 'command' },
  shell: { tool: 'shell', field: 'command', inputKind: 'command' },
  command: { tool: 'shell', field: 'command', inputKind: 'command' },
  exec: { tool: 'shell', field: 'command', inputKind: 'command' },
  edit: { tool: 'edit', field: 'file_path' },
  patch: { tool: 'edit', field: 'file_path' },
  apply_patch: { tool: 'edit', field: 'file_path' },
  write: { tool: 'write', field: 'file_path' },
  create: { tool: 'write', field: 'file_path' },
  read: { tool: 'read', field: 'file_path' },
  webfetch: { tool: 'webfetch', field: 'url' },
  web_fetch: { tool: 'webfetch', field: 'url' },
  fetch: { tool: 'webfetch', field: 'url' },
  websearch: { tool: 'websearch', field: 'query' },
  web_search: { tool: 'websearch', field: 'query' },
};

export function openCodePermissionView(actionRaw: unknown, resourcesRaw: unknown, metadataRaw?: unknown): OpenCodePermissionView {
  const action = (str(actionRaw) ?? '').toLowerCase();
  const resources = strings(resourcesRaw);
  const first = resources[0] ?? '';
  const meta = metadataRaw && typeof metadataRaw === 'object' && !Array.isArray(metadataRaw) ? (metadataRaw as Rec) : {};
  const mapped = ACTION_TOOL[action];
  if (mapped) {
    const input: Rec = { [mapped.field]: first };
    if (action === 'edit' && typeof meta.oldString === 'string') input.old_string = meta.oldString;
    if (action === 'edit' && typeof meta.newString === 'string') input.new_string = meta.newString;
    const { desc, tool } = describeOpenCodeTool(mapped.tool, input);
    const arg = truncate(first.replace(/\s+/g, ' '), 100);
    const preview = mapped.inputKind === 'command' ? first : resources.join('\n');
    return {
      tool,
      title: arg ? `${tool}(${arg})` : tool,
      text: desc.text,
      icon: desc.icon,
      ...(preview ? { input: truncate(preview, 2_000), ...(mapped.inputKind ? { inputKind: mapped.inputKind } : {}) } : {}),
    };
  }
  const label = action || 'permission';
  const detail = resources.join(', ');
  const title = truncate(`${label}(${detail || '*'})`, 140);
  const text = truncate(detail ? tr('Pedindo permissão: {0}', [detail]) : tr('Pedindo permissão'), 46);
  return { tool: label, title, text, icon: '⚠️', ...(detail ? { input: truncate(resources.join('\n'), 2_000) } : {}) };
}
