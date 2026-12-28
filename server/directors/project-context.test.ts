import { describe, expect, it } from 'vitest';
import type { ProjectRecord } from '../../shared/project-catalog';
import { projectHandoffContext } from '../../shared/project-handoff-context';

const project = (name: string, path: string, computerId = 'srv', authorized = true, status = 'active') => ({
  id: name, name, aliases: [], status,
  locations: [{ path, computerId, authorized }],
}) as unknown as ProjectRecord;

describe('contexto dos projetos na delegação', () => {
  const base = 'C:\\Projetos\\Servicos';
  const target = `${base}\\SIGMA_BAIXA\\MIGRACAO_SIGMA_BAIXA_SERVIDOR`;
  const projects = [
    project('SIGMA_BAIXA', target),
    project('sigma_reverse', `${base}\\sigma_reverse`),
    project('OUTRO', 'R:\\OUTRO', 'outro-pc'),
    project('RESTRITO', 'C:\\RESTRITO', 'srv', false),
    project('ARQUIVADO', 'C:\\ARQUIVADO', 'srv', true, 'archived'),
  ];
  it('inclui o projeto executado, sua base possível e referências autorizadas do mesmo PC', () => {
    const context = projectHandoffContext(projects, 'srv', target, 'Leia SIGMA_BAIXA/AGENTS.md e sigma_reverse/AGENTS.md.');
    expect(context).toContain(`Base possível do projeto: ${base}\\SIGMA_BAIXA`);
    expect(context).toContain(`Caminho cadastrado: ${base}\\sigma_reverse`);
    expect(context).toContain('Confira a existência');
    expect(context).not.toContain('R:\\OUTRO');
  });
  it('não fornece locais não autorizados, arquivados ou de outros PCs', () => {
    const context = projectHandoffContext(projects, 'srv', target, 'OUTRO RESTRITO ARQUIVADO');
    expect(context).not.toContain('RESTRITO');
    expect(context).not.toContain('ARQUIVADO');
    expect(context).not.toContain('R:\\OUTRO');
  });
  it('não confunde nomes de projetos por prefixo', () => {
    const context = projectHandoffContext(projects, 'srv', target, 'Leia sigma_reverse_extra');
    expect(context).not.toContain(`${base}\\sigma_reverse`);
  });
});
