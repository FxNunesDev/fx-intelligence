import { describe, expect, it } from 'vitest';
import { directorTeamRows, shortTeamText, type TeamSummaryDelegation } from './director-team-summary';

const delegation = (id: string, status: string, at: number, extra: Partial<TeamSummaryDelegation> = {}): TeamSummaryDelegation => ({
  id, targetKey: id, targetName: id, project: 'Projeto', projectName: 'Projeto',
  instruction: 'Revisar o cadastro de clientes.', status, createdAt: at, ...extra,
});

describe('resumo da equipe da Diretoria', () => {
  it('prioriza os dois sentidos de espera e ordena atendidos por data', () => {
    const rows = directorTeamRows([
      delegation('antigo', 'done', 1, { report: 'Concluído', finishedAt: 2 }),
      delegation('novo', 'done', 10, { report: 'Concluído', finishedAt: 12 }),
      delegation('aguarda-diretor', 'done', 3, { finishedAt: 4 }),
      delegation('aguarda-agente', 'working', 5),
    ], []);
    expect(rows.map(r => [r.delegation.id, r.wait])).toEqual([
      ['aguarda-agente', 'agent'], ['aguarda-diretor', 'director'], ['novo', 'none'], ['antigo', 'none'],
    ]);
  });
  it('detecta retorno posterior ao relato e evita repetir o mesmo alvo', () => {
    const rows = directorTeamRows([
      delegation('a', 'done', 1, { targetKey: 'same', report: 'Relato' }),
      delegation('b', 'done', 2, { targetKey: 'same', report: 'Relato' }),
    ], [{ role: 'director', delegationId: 'b', at: 3 }, { role: 'agent', delegationId: 'b', at: 4 }]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ wait: 'director', at: 4 });
  });
  it('omite comandos e código e limita a prosa', () => {
    expect(shortTeamText('\x60\x60\x60shell\nnpm run build\n\x60\x60\x60\nResumo: Cadastro revisado. Outra frase.')).toBe('Cadastro revisado.');
    expect(shortTeamText('PowerShell: npm run build')).toBe('');
    expect(shortTeamText('C:\\projeto\\arquivo.ts')).toBe('');
  });
});
