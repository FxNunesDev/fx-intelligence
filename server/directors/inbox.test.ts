import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { DirectorInbox, type InboxItem } from './inbox';

const roots: string[] = [];
async function makeFile(name = 'inbox.json') {
  const root = await mkdtemp(join(tmpdir(), 'fx-inbox-'));
  roots.push(root);
  return join(root, name);
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const item = (id: string, text: string, extra: Partial<InboxItem> = {}): InboxItem => ({
  id,
  text,
  createdAt: 1000,
  status: 'pending',
  recorded: false,
  ...extra,
});

describe('Caixa de entrada do diretor', () => {
  it('preserva imagens na fila após recarregar e rejeita anexos inválidos', async () => {
    const file = await makeFile();
    const inbox = new DirectorInbox(file);
    const files = [{ uri: 'data:image/png;base64,YWJj', name: 'tela.png' }];
    expect(inbox.put('d', item('q', 'Analise', { files }))?.files).toEqual(files);
    expect(new DirectorInbox(file).list('d')[0].files).toEqual(files);
    expect(inbox.put('d', item('bad', 'Analise', { files: [{ uri: 'file:///a' }] }))).toBeUndefined();
  });
  it('INB-01: enfileira em FIFO e sobrevive a recarregar', async () => {
    const file = await makeFile();
    const inbox = new DirectorInbox(file);
    expect(inbox.put('pc-a', item('q1', 'Primeira'))?.id).toBe('q1');
    expect(inbox.put('pc-a', item('q2', 'Segunda'))?.id).toBe('q2');
    expect(inbox.put('pc-b', item('q3', 'Outra fila'))?.id).toBe('q3');

    expect(inbox.list('pc-a').map((i) => i.id)).toEqual(['q1', 'q2']);
    expect(inbox.list('pc-b').map((i) => i.id)).toEqual(['q3']);

    const reloaded = new DirectorInbox(file);
    expect(reloaded.list('pc-a').map((i) => i.id)).toEqual(['q1', 'q2']);
    expect(reloaded.list('pc-a')[0].text).toBe('Primeira');
  });

  it('INB-02: upsert idempotente por id mantém ordem estável', async () => {
    const inbox = new DirectorInbox(await makeFile());
    inbox.put('d', item('a', 'A'));
    inbox.put('d', item('b', 'B'));
    inbox.put('d', item('c', 'C'));

    // Atualiza 'b' sem duplicar nem mudar de posição.
    const updated = inbox.put('d', item('b', 'B revisada', { createdAt: 2000 }));
    expect(updated?.text).toBe('B revisada');
    expect(inbox.list('d').map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(inbox.list('d')[1].text).toBe('B revisada');
  });

  it('INB-03: remove por id do item e apaga a fila vazia', async () => {
    const inbox = new DirectorInbox(await makeFile());
    inbox.put('d', item('a', 'A'));
    inbox.put('d', item('b', 'B'));
    expect(inbox.remove('d', 'a')).toBe(true);
    expect(inbox.remove('d', 'a')).toBe(false);
    expect(inbox.list('d').map((i) => i.id)).toEqual(['b']);
    expect(inbox.remove('d', 'b')).toBe(true);
    expect(inbox.list('d')).toEqual([]);
  });

  it('INB-04: limita a 100 itens por diretor, preservando o mais antigo', async () => {
    const inbox = new DirectorInbox(await makeFile());
    for (let i = 0; i < 105; i++) inbox.put('d', item(`m${String(i).padStart(3, '0')}`, `Mensagem ${i}`));
    const ids = inbox.list('d').map((i) => i.id);
    expect(ids).toHaveLength(100);
    expect(ids[0]).toBe('m000');
    expect(ids[99]).toBe('m099');
  });

  it('INB-05: valida os dados e rejeita item inválido', async () => {
    const inbox = new DirectorInbox(await makeFile());
    expect(inbox.put('d', item('', 'sem id'))).toBeUndefined();
    expect(inbox.put('d', item('x', '   '))).toBeUndefined();
    expect(inbox.put('', item('x', 'sem diretor'))).toBeUndefined();
    expect(inbox.put('d', item('x', 'ok', { recordedAt: 'não é número' } as unknown as Partial<InboxItem>))?.recordedAt).toBeUndefined();
    expect(inbox.list('d')).toHaveLength(1);
  });

  it('INB-06: preserva recorded/recordedAt no upsert (retry não duplica)', async () => {
    const inbox = new DirectorInbox(await makeFile());
    inbox.put('d', item('q', 'Olá', { recorded: true, recordedAt: 1234 }));
    const retried = inbox.put('d', item('q', 'Olá', { status: 'pending', recorded: false }));
    expect(retried?.recorded).toBe(true);
    expect(retried?.recordedAt).toBe(1234);
  });

  it('INB-07: recupera sending como failed no reinício, sem reenvio automático', async () => {
    const file = await makeFile();
    const inbox = new DirectorInbox(file);
    inbox.put('d', item('s', 'em andamento', { status: 'sending' }));
    inbox.put('d', item('p', 'pendente'));
    expect(inbox.list('d')[0].status).toBe('sending');

    const reloaded = new DirectorInbox(file);
    const items = reloaded.list('d');
    expect(items.find((i) => i.id === 's')?.status).toBe('failed');
    expect(items.find((i) => i.id === 's')?.error).toBeTruthy();
    expect(items.find((i) => i.id === 'p')?.status).toBe('pending');
    // Reenvio automático não ocorre: nada volta para 'pending' além do que já estava pendente.
    expect(items.filter((i) => i.status === 'pending').map((i) => i.id)).toEqual(['p']);
  });
});
