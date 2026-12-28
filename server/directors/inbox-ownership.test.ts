import { describe, expect, it } from 'vitest';
import { DirectorInbox } from './inbox';
import { isServerOwnedInboxCommand } from './inbox-commands';

describe('responsável pela fila de conversas', () => {
  it('impede uma aba de assumir ou encerrar mensagens comuns', () => {
    const inbox = new DirectorInbox('');
    inbox.put('director', { id: 'message', text: 'Pedido', createdAt: 1, status: 'sending', recorded: true });
    for (const action of ['claim', 'check', 'complete', 'fail', 'handoff']) {
      expect(isServerOwnedInboxCommand(inbox, 'director', { action, key: 'message' })).toBe(true);
    }
    for (const action of ['enqueue', 'retry', 'discard']) {
      expect(isServerOwnedInboxCommand(inbox, 'director', { action, key: 'message' })).toBe(false);
    }
  });
});
