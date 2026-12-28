import { describe, expect, it } from 'vitest';
import { latestDirectorResults } from './director-results';

describe('retornos da Diretoria', () => {
  it('prioriza a conclusão mais recente por alvo e ignora pedidos pendentes', () => {
    const items = [
      { targetKey: 'a', status: 'done', createdAt: 1, finishedAt: 2, result: 'antigo' },
      { targetKey: 'a', status: 'done', createdAt: 3, finishedAt: 5, result: 'atual' },
      { targetKey: 'b', status: 'done', createdAt: 2, finishedAt: 4, result: 'outro' },
      { targetKey: 'c', status: 'working', createdAt: 6, result: 'parcial' },
    ];
    expect(latestDirectorResults(items).map(item => item.result)).toEqual(['atual', 'outro']);
    expect(items[0].result).toBe('antigo');
  });
});
