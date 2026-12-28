import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { ShareStore } from './store';

const roots: string[] = [];
async function makeShare() {
  const root = await mkdtemp(join(tmpdir(), 'fx-share-'));
  roots.push(root);
  await mkdir(join(root, 'inbox', 'SRV'), { recursive: true });
  return root;
}

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('FX Share', () => {
  it('SHARE-01: lê manifesto, resolve arquivos e marca como recebido', async () => {
    const root = await makeShare();
    const dir = join(root, 'inbox', 'SRV');
    await writeFile(join(dir, 'relatorio.md'), '# relatório\n', 'utf8');
    await writeFile(join(dir, 'entrega.json'), JSON.stringify({
      id: 'entrega-1',
      de: { pc: 'NOTEBOOK', agente: 'Sabrina', projeto: 'PROJETOS' },
      para: { pc: 'SRV', projeto: 'REDE-PYTHON' },
      mensagem: 'Segue a documentação.',
      arquivos: ['relatorio.md'],
      criadoEm: '2026-12-12T12:00:00Z',
    }), 'utf8');
    const store = new ShareStore(root);
    const snap = await store.snapshot();
    expect(snap.available).toBe(true);
    expect(snap.deliveries).toHaveLength(1);
    expect(snap.deliveries[0]).toMatchObject({
      id: 'entrega-1', from: { pc: 'NOTEBOOK', agent: 'Sabrina' }, to: { pc: 'SRV' },
      message: 'Segue a documentação.', files: ['relatorio.md'], status: 'pending',
    });
    expect('manifestPath' in snap.deliveries[0]!).toBe(false);
    const file = await store.file('entrega-1', 0);
    expect('data' in file && file.data.toString('utf8')).toBe('# relatório\n');
    expect(await store.markReceived('entrega-1')).toBe(true);
    expect(existsSync(join(root, 'arquivo', 'entrega-1.json'))).toBe(true);
    const after = await store.snapshot();
    expect(after.deliveries).toHaveLength(1);
    expect(after.deliveries[0]?.status).toBe('received');
    expect('data' in (await store.file('entrega-1', 0))).toBe(true);
  });

  it('SHARE-02: aceita nomes em inglês e bloqueia arquivo fora da pasta', async () => {
    const root = await makeShare();
    const dir = join(root, 'inbox', 'NOTEBOOK');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'segredo.txt'), 'x', 'utf8');
    await writeFile(join(dir, 'm.json'), JSON.stringify({
      id: 'm2', from: 'SRV', to: 'NOTEBOOK', files: ['../segredo.txt'], createdAt: 1,
    }), 'utf8');
    const store = new ShareStore(root);
    const snap = await store.snapshot();
    expect(snap.deliveries[0]).toMatchObject({ id: 'm2', from: { pc: 'SRV' }, to: { pc: 'NOTEBOOK' } });
    // O nome é reduzido ao basename seguro; nunca sai da pasta da entrega.
    expect(snap.deliveries[0]?.files).toEqual(['segredo.txt']);
    const file = await store.file('m2', 0);
    expect('data' in file && file.data.toString('utf8')).toBe('x');
  });

  it('SHARE-03: pasta ausente devolve indisponível sem lançar', async () => {
    const store = new ShareStore(join(tmpdir(), 'fx-share-nao-existe-xyz'));
    const snap = await store.snapshot();
    expect(snap.available).toBe(false);
    expect(snap.deliveries).toEqual([]);
  });

  it('SHARE-04: rejeita identificadores de manifesto usados para escapar de arquivo', async () => {
    const root = await makeShare();
    await writeFile(join(root, 'inbox', 'SRV', 'm.json'), JSON.stringify({ id: '../tools/alterado', to: 'SRV' }));
    const store = new ShareStore(root);
    expect((await store.snapshot()).deliveries).toEqual([]);
    expect(await store.markReceived('../tools/alterado')).toBe(false);
  });

  it('SHARE-05: destino inválido em manifesto arquivado não permite leitura fora da caixa', async () => {
    const root = await makeShare();
    await mkdir(join(root, 'arquivo'));
    await writeFile(join(root, 'arquivo', 'm.json'), JSON.stringify({ id: 'm', to: '../tools', files: ['segredo.txt'] }));
    const store = new ShareStore(root);
    expect(await store.file('m', 0)).toEqual({ error: 'destino inválido', status: 403 });
  });

  it('SHARE-06: layout v2 lê pasta de entrega com subpastas, serve arquivo e arquiva a pasta inteira', async () => {
    const root = await makeShare();
    const delivery = join(root, 'inbox', 'SRV', '20261221-120000-abc123-NOTEBOOK');
    await mkdir(join(delivery, 'projeto', 'sub'), { recursive: true });
    await writeFile(join(delivery, 'projeto', 'sub', 'dados.csv'), 'a;b\n1;2\n', 'utf8');
    await writeFile(join(delivery, 'manifest.json'), JSON.stringify({
      versao: 2,
      id: '20261221-120000-abc123-NOTEBOOK',
      de: { pc: 'NOTEBOOK', agente: 'Sabrina', projeto: 'PROJETOS' },
      para: { pc: 'SRV' },
      tipo: 'entrega',
      mensagem: 'Projeto completo.',
      arquivos: [
        { caminho: 'projeto/sub/dados.csv', tamanho: 8, sha256: 'x' },
        { caminho: '../fora.txt', tamanho: 1, sha256: 'y' },
      ],
      criadoEm: '2026-12-21T12:00:00Z',
      status: 'pending',
    }), 'utf8');
    const store = new ShareStore(root);
    const snap = await store.snapshot();
    expect(snap.deliveries).toHaveLength(1);
    expect(snap.deliveries[0]).toMatchObject({
      id: '20261221-120000-abc123-NOTEBOOK', from: { pc: 'NOTEBOOK', agent: 'Sabrina' }, to: { pc: 'SRV' },
      files: ['projeto/sub/dados.csv'], status: 'pending',
    });
    const nested = await store.file('20261221-120000-abc123-NOTEBOOK', 0);
    expect('data' in nested && nested.data.toString('utf8')).toBe('a;b\n1;2\n');
    expect(await store.markReceived('20261221-120000-abc123-NOTEBOOK')).toBe(true);
    const archived = join(root, 'arquivo', new Date().toISOString().slice(0, 7), '20261221-120000-abc123-NOTEBOOK');
    expect(existsSync(join(archived, 'manifest.json'))).toBe(true);
    expect(existsSync(join(archived, 'projeto', 'sub', 'dados.csv'))).toBe(true);
    expect(existsSync(delivery)).toBe(false);
    const after = await store.snapshot();
    expect(after.deliveries[0]?.status).toBe('received');
    expect('data' in (await store.file('20261221-120000-abc123-NOTEBOOK', 0))).toBe(true);
  });

  it('SHARE-07: ignora pasta sem manifesto, _tmp e publico; manifesto v2 grande é aceito', async () => {
    const root = await makeShare();
    await mkdir(join(root, '_tmp', 'em-andamento'), { recursive: true });
    await mkdir(join(root, 'publico', 'aviso'), { recursive: true });
    await mkdir(join(root, 'inbox', 'SRV', 'incompleta'), { recursive: true });
    await writeFile(join(root, '_tmp', 'em-andamento', 'manifest.json'), JSON.stringify({ id: 'tmp', to: 'SRV' }));
    await writeFile(join(root, 'publico', 'aviso', 'manifest.json'), JSON.stringify({ id: 'pub', to: 'PUBLICO' }));
    const files = Array.from({ length: 300 }, (_, i) => ({ caminho: `a/arquivo-${i}.txt`, tamanho: 1, sha256: 'h' }));
    await mkdir(join(root, 'inbox', 'SRV', 'grande'), { recursive: true });
    await writeFile(join(root, 'inbox', 'SRV', 'grande', 'manifest.json'), JSON.stringify({ id: 'grande', de: { pc: 'NOTEBOOK' }, para: { pc: 'SRV' }, arquivos: files }));
    const store = new ShareStore(root);
    const snap = await store.snapshot();
    expect(snap.deliveries.map((d) => d.id)).toEqual(['grande']);
    expect(snap.deliveries[0]?.files).toHaveLength(200);
    expect(snap.deliveries[0]).toMatchObject({ totalFiles: 300, truncated: true });
    // O índice completo continua acessível e paginável além dos 200 do snapshot.
    await mkdir(join(root, 'inbox', 'SRV', 'grande', 'a'), { recursive: true });
    await writeFile(join(root, 'inbox', 'SRV', 'grande', 'a', 'arquivo-299.txt'), 'fim', 'utf8');
    const last = await store.file('grande', 299);
    expect('data' in last && last.data.toString('utf8')).toBe('fim');
    const page = await store.listFilesPage('grande', 250, 100);
    expect(page).toMatchObject({ totalFiles: 300, offset: 250 });
    expect('files' in page && page.files).toHaveLength(50);
  });

  it('SHARE-08: markReceived rejeita id com separador e arquivo v2 não escapa da entrega', async () => {
    const root = await makeShare();
    const delivery = join(root, 'inbox', 'SRV', 'm3');
    await mkdir(delivery, { recursive: true });
    await writeFile(join(root, 'inbox', 'SRV', 'segredo.txt'), 'x', 'utf8');
    await writeFile(join(delivery, 'manifest.json'), JSON.stringify({
      id: 'm3', to: 'SRV', arquivos: [{ caminho: '../segredo.txt' }, { caminho: '/abs.txt' }, { caminho: 'C:/x.txt' }],
    }));
    const store = new ShareStore(root);
    const snap = await store.snapshot();
    expect(snap.deliveries[0]?.files).toEqual([]);
    expect(await store.markReceived('../SRV')).toBe(false);
    expect(await store.file('m3', 0)).toEqual({ error: 'arquivo não listado', status: 404 });
  });
});
