import { describe, expect, it } from 'vitest';
import { commonConversationFolders, conversationProjectFolders, normalizeConversationFolder, preferredConversationRoots } from './conversation-project-folders';

describe('pastas de conversas', () => {
  it('normaliza separadores, caixa e raiz de disco', () => {
    expect(normalizeConversationFolder(' C:\\Projetos\\App\\ ')).toBe('c:/projetos/app');
    expect(normalizeConversationFolder('R:\\')).toBe('r:/');
  });
  it('deduplica apenas dentro do computador e prioriza a raiz sugerida', () => {
    const result = conversationProjectFolders({
      pc: 'local', candidates: [
        { pc: 'local', path: 'C:/Outro' },
        { pc: 'other', path: 'C:/Projetos' },
        { pc: 'local', path: 'C:\\Projetos' },
        { pc: 'local', path: 'C:/Projetos/', name: 'Trabalhos' },
      ],
    });
    expect(result).toHaveLength(2);
    expect(result[0].name).toBe('Trabalhos');
    expect(result[1].path).toBe('C:/Outro');
  });
  it('reconhece IDs e aceita computadores adicionais', () => {
    expect(preferredConversationRoots('', '00000000-0000-4000-8000-0000000000a2')[0]).toBe('R:/PROJETOS-REMOTOS');
    expect(preferredConversationRoots('Outro PC')).toEqual([]);
    expect(conversationProjectFolders({ pc: 'novo', preferredRoots: ['D:/Apps'], candidates: [
      { pc: 'novo', path: 'D:/Outros' }, { pc: 'novo', path: 'D:/Apps/Um' }, { pc: 'novo', path: 'D:/Apps' },
    ] }).map((p) => p.path)).toEqual(['D:/Apps', 'D:/Apps/Um', 'D:/Outros']);
  });
  it('respeita limites de pasta ao priorizar', () => {
    expect(conversationProjectFolders({ pc: 'x', preferredRoots: ['C:/App'], candidates: [
      { pc: 'x', path: 'C:/Application' }, { pc: 'x', path: 'C:/App/Projeto' },
    ] })[0].path).toBe('C:/App/Projeto');
  });
  it('mantém temporárias fora da lista inicial e preserva uma seleção explícita', () => {
    const candidates = ['C:/Apps/tmp_rotina', 'C:/Apps/Projeto', 'C:/Apps/.git', 'C:/Apps/backup_old']
      .map((path) => ({ pc: 'local', path }));
    expect(commonConversationFolders(candidates, ['C:/Apps']).map((p) => p.path)).toEqual(['C:/Apps/Projeto']);
    expect(commonConversationFolders(candidates, ['C:/Apps'], 'C:/Apps/tmp_rotina').map((p) => p.path))
      .toContain('C:/Apps/tmp_rotina');
  });
});
