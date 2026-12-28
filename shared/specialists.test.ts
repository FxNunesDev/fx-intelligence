import { describe, expect, it } from 'vitest';
import { parseSpecialistReturn, specialistEffectiveMode } from './specialists';

describe('especialistas — regras puras', () => {
  it('investigação e revisão são sempre somente leitura (plan)', () => {
    expect(specialistEffectiveMode('investigacao', 'build')).toBe('plan');
    expect(specialistEffectiveMode('revisao', 'build')).toBe('plan');
    expect(specialistEffectiveMode('implementacao', 'plan')).toBe('plan');
    expect(specialistEffectiveMode('implementacao', 'build')).toBe('build');
    expect(specialistEffectiveMode('implementacao')).toBe('build');
  });

  it('extrai retorno estruturado com entregas, evidências, riscos e próximo passo', () => {
    const parsed = parseSpecialistReturn([
      'FX_STATUS=OK',
      'Resumo: Investigação concluída.',
      'Entregas/arquivos:',
      '- relatorio.md',
      '- teste.txt',
      'Evidências:',
      '- comando X passou',
      'Riscos e pendências: nenhum',
      'Próximo passo: revisar com o diretor',
    ].join('\n'));
    expect(parsed.ok).toBe(true);
    expect(parsed.status).toBe('OK');
    expect(parsed.summary).toBe('Investigação concluída.');
    expect(parsed.deliveries).toEqual(['relatorio.md', 'teste.txt']);
    expect(parsed.evidence).toEqual(['comando X passou']);
    expect(parsed.risks).toEqual([]);
    expect(parsed.nextStep).toBe('revisar com o diretor');
  });

  it('FX_STATUS=ERRO marca retorno como falho e preserva o texto', () => {
    const parsed = parseSpecialistReturn('FX_STATUS=ERRO\nResumo: não foi possível ler o projeto.\nEvidências: permissão negada');
    expect(parsed.ok).toBe(false);
    expect(parsed.status).toBe('ERRO');
    expect(parsed.summary).toContain('não foi possível');
    expect(parsed.text).not.toContain('FX_STATUS');
  });

  it('sem FX_STATUS=OK o retorno não é concluído', () => {
    const parsed = parseSpecialistReturn('Resumo: terminei o trabalho.\nEntregas/arquivos: a.md\nEvidências: teste');
    expect(parsed.ok).toBe(false);
    expect(parsed.status).toBeUndefined();
    expect(parsed.reason).toContain('FX_STATUS');
    expect(parseSpecialistReturn('FX_STATUS=OK').ok).toBe(false);
  });

  it('investigação/revisão aceitam análise sem entregas, desde que FX_STATUS=OK', () => {
    const answer = 'FX_STATUS=OK\nResumo: analisei o fluxo.\nEntregas/arquivos: nenhum\nEvidências: logs lidos';
    expect(parseSpecialistReturn(answer, { role: 'investigacao' }).ok).toBe(true);
    expect(parseSpecialistReturn(answer, { role: 'revisao' }).ok).toBe(true);
  });

  it('implementação em build exige Entregas/arquivos e Evidências não vazios', () => {
    const base = 'FX_STATUS=OK\nResumo: corrigi o fluxo.\nEntregas/arquivos: {0}\nEvidências: {1}';
    expect(parseSpecialistReturn(base.replace('{0}', 'nenhum').replace('{1}', 'testes passaram'), { role: 'implementacao', mode: 'build' }).ok).toBe(false);
    expect(parseSpecialistReturn(base.replace('{0}', 'app.ts').replace('{1}', 'nenhuma'), { role: 'implementacao', mode: 'build' }).ok).toBe(false);
    expect(parseSpecialistReturn(base.replace('{0}', 'app.ts').replace('{1}', 'testes passaram'), { role: 'implementacao', mode: 'build' }).ok).toBe(true);
    expect(parseSpecialistReturn(base.replace('{0}', 'nenhum').replace('{1}', 'análise'), { role: 'implementacao', mode: 'plan' }).ok).toBe(true);
  });
});
