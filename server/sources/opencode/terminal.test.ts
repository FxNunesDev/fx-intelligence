import { describe, expect, it } from 'vitest';
import { openCodeTerminalEntries } from './terminal';

describe('conversa do OpenCode no terminal', () => {
  it('converte prompt, texto, raciocínio, ferramenta em andamento e resultado', () => {
    const entries = openCodeTerminalEntries('opencode:ses_1', [
      { id: 'm1', type: 'user', text: 'Faça algo', time: { created: 1 } },
      {
        id: 'm2',
        type: 'assistant',
        time: { created: 2 },
        content: [
          { type: 'reasoning', text: 'pensando', time: { created: 3 } },
          { type: 'text', text: 'vou rodar', time: { created: 4 } },
          { type: 'tool', id: 'call_1', name: 'shell', state: { status: 'running', input: { command: 'npm test' }, time: { started: 5 } }, time: { created: 5 } },
          {
            type: 'tool',
            id: 'call_2',
            name: 'read',
            state: { status: 'completed', input: { filePath: 'a.ts' }, content: [{ type: 'text', text: 'ok' }], time: { started: 6, ended: 7 } },
            time: { created: 6 },
          },
        ],
      },
    ]);
    expect(entries.map((e) => e.kind)).toEqual(['user', 'thinking', 'assistant', 'tool', 'tool', 'result']);
    expect(entries[0]).toMatchObject({ kind: 'user', text: 'Faça algo' });
    expect(entries[2]).toMatchObject({ kind: 'assistant', text: 'vou rodar' });
    expect(entries[3]).toMatchObject({ kind: 'tool', tool: 'Bash', input: 'npm test', inputKind: 'command' });
    expect(entries[4]).toMatchObject({ kind: 'tool', tool: 'Read' });
    expect(entries[5]).toMatchObject({ kind: 'result', text: 'ok' });
    expect((entries[5] as { toolUseId: string }).toolUseId).toBe((entries[4] as { id: string }).id);
  });
});
