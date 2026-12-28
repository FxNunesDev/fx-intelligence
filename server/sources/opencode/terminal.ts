// Converte as mensagens da API do OpenCode (GET /api/session/:id/message) nas mesmas entradas do terminal do
// Claude Code/Codex (TerminalEntry): prompt do usuário, texto/resposta, raciocínio, ferramenta e resultado.
import { truncate } from '../../../shared/activity';
import type { TerminalEntry, TerminalInputKind } from '../../../shared/types';
import { describeOpenCodeTool } from './activity';
import { RESULT_MAX, TEXT_MAX, THINKING_MAX, TITLE_ARG_MAX } from '../terminal';

type Rec = Record<string, unknown>;

function rec(v: unknown): Rec | undefined {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : undefined;
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function textOf(v: unknown): string {
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) {
    const parts: string[] = [];
    for (const raw of v) {
      const b = rec(raw);
      if (!b) continue;
      if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text);
      else if (b.type === 'image') parts.push('[imagem]');
    }
    return parts.join('\n');
  }
  const o = rec(v);
  return o && typeof o.text === 'string' ? o.text : '';
}

function callTitle(tool: string, input: Rec): { title: string; input?: string; inputKind?: TerminalInputKind } {
  const command = str(input.command) ?? str(input.cmd);
  const path = str(input.filePath) ?? str(input.file_path) ?? str(input.path);
  const url = str(input.url);
  const query = str(input.query) ?? str(input.pattern);
  const arg = command ?? path ?? url ?? query ?? Object.values(input).find((v): v is string => typeof v === 'string' && !!v.trim());
  const title = arg ? `${tool}(${truncate(arg.replace(/\s+/g, ' '), TITLE_ARG_MAX)})` : tool;
  if (tool === 'Bash' && command) return { title, input: command, inputKind: 'command' };
  if (command) return { title, input: command };
  if (Object.keys(input).length) return { title, input: truncate(JSON.stringify(input), 2_000) };
  return { title };
}

export function openCodeTerminalEntries(agentId: string, messages: readonly unknown[]): TerminalEntry[] {
  const entries: TerminalEntry[] = [];
  messages.forEach((raw, msgIndex) => {
    const m = rec(raw);
    if (!m) return;
    const mid = str(m.id) ?? `${agentId}#${msgIndex}`;
    const time = rec(m.time);
    const created = num(time?.created) ?? 0;
    const type = str(m.type) ?? str(m.role) ?? '';
    if (type === 'user' || type === 'synthetic') {
      const text = str(m.text) ?? textOf(m.content);
      if (text && text.trim()) {
        entries.push({ kind: 'user', id: `oc:${mid}:user`, at: created, text: truncate(text, TEXT_MAX) });
      }
      return;
    }
    if (type === 'idle') {
      if (typeof m.text === 'string' && m.text.trim()) {
        entries.push({ kind: 'system', id: `oc:${mid}:idle`, at: created, text: truncate(m.text.trim(), 200) });
      }
      return;
    }
    if (type !== 'assistant' && !Array.isArray(m.content)) return;
    const content = Array.isArray(m.content) ? m.content : [];
    content.forEach((partRaw, partIndex) => {
      const part = rec(partRaw);
      if (!part) return;
      const ptype = str(part.type);
      const ptime = rec(part.time);
      const at = num(ptime?.created) ?? num(ptime?.ran) ?? created;
      if (ptype === 'text') {
        const text = str(part.text);
        if (text) entries.push({ kind: 'assistant', id: `oc:${mid}:text:${partIndex}`, at, text: truncate(text, TEXT_MAX) });
        return;
      }
      if (ptype === 'reasoning') {
        const text = str(part.text);
        if (text) entries.push({ kind: 'thinking', id: `oc:${mid}:reasoning:${partIndex}`, at, text: truncate(text, THINKING_MAX) });
        return;
      }
      if (ptype === 'tool') {
        const callId = str(part.id) ?? `tool-${partIndex}`;
        const state = rec(part.state);
        const input = rec(state?.input) ?? {};
        const name = str(part.name) ?? 'tool';
        const { tool } = describeOpenCodeTool(name, input);
        const titled = callTitle(tool, input);
        const toolEntryId = `oc:${mid}:tool:${callId}`;
        const started = num(rec(state?.time)?.started) ?? num(ptime?.ran) ?? num(ptime?.created) ?? at;
        entries.push({
          kind: 'tool',
          id: toolEntryId,
          at: started,
          tool,
          title: titled.title,
          ...(titled.input !== undefined ? { input: titled.input } : {}),
          ...(titled.inputKind ? { inputKind: titled.inputKind } : {}),
        });
        const status = str(state?.status);
        if (status && status !== 'running' && status !== 'pending') {
          const resultText = textOf(state?.content) || textOf(state?.output) || textOf(state?.error);
          const clipped = truncate(resultText.replace(/\s+$/, ''), RESULT_MAX);
          const ended = num(rec(state?.time)?.ended) ?? at;
          entries.push({
            kind: 'result',
            id: `${toolEntryId}:result`,
            at: ended,
            toolUseId: toolEntryId,
            text: clipped,
            ...(status !== 'completed' ? { error: true } : {}),
            ...(resultText.length > clipped.length ? { truncated: true } : {}),
          });
        }
      }
    });
  });
  return entries.sort((a, b) => a.at - b.at);
}
