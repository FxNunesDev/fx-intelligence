import { describe, expect, it, vi } from 'vitest';
import {
  fetchDirectorKnowledgeContext,
  fetchDirectorKnowledgeContextResult,
  knowledgeContextUrl,
  pickDirectorKnowledgeProject,
} from './director-knowledge';

const projects = [
  { path: 'C:\\projetos\\pedidos_gestor', name: 'pedidos_gestor' },
  { path: 'C:\\projetos\\sigma_reverse', name: 'sigma_reverse' },
];

describe('conhecimento no prompt dos diretores', () => {
  it('escolhe um único projeto pela mensagem, pelo contexto recente ou pelo único projeto do PC', () => {
    expect(pickDirectorKnowledgeProject({
      message: 'Como está a conciliação do Gestor?',
      projects,
      delegations: [],
    })).toBe('pedidos_gestor');
    expect(pickDirectorKnowledgeProject({
      message: 'status do faturamento',
      projects,
      delegations: [{ project: 'C:\\projetos\\sigma_reverse', projectName: 'sigma_reverse' }],
    })).toBe('sigma_reverse');
    expect(pickDirectorKnowledgeProject({
      message: 'e agora?',
      projects: [projects[0]],
      delegations: [],
    })).toBe('pedidos_gestor');
    expect(pickDirectorKnowledgeProject({
      message: 'assunto sem projeto',
      projects,
      delegations: [],
    })).toBeUndefined();
  });

  it('monta a URL com projeto, computador e modo econômico', () => {
    const url = knowledgeContextUrl({ q: 'contrato locadora', project: 'sigma_reverse', computer: 'SERVIDOR', economy: true });
    expect(url).toContain('/api/knowledge/context?');
    expect(url).toContain('project=sigma_reverse');
    expect(url).toContain('computer=SERVIDOR');
    expect(url).toContain('economy=1');
    expect(url).toContain('q=contrato+locadora');
  });

  it('devolve o texto autorizado e continua vazio em indisponibilidade ou falha', async () => {
    const base = { q: 'contrato', project: 'sigma_reverse', computer: 'SERVIDOR', economy: false };
    const ok = await fetchDirectorKnowledgeContext(base, {
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ available: true, text: '[CONHECIMENTO] trecho' }), { status: 200 })),
    });
    expect(ok).toBe('[CONHECIMENTO] trecho');

    const unavailable = await fetchDirectorKnowledgeContext(base, {
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ available: false, reason: 'disabled', text: '' }), { status: 200 })),
    });
    expect(unavailable).toBe('');

    const failed = await fetchDirectorKnowledgeContext(base, {
      fetchImpl: vi.fn(async () => new Response('erro', { status: 500 })),
    });
    expect(failed).toBe('');

    const rejected = await fetchDirectorKnowledgeContext(base, {
      fetchImpl: vi.fn(async () => { throw new Error('rede caiu'); }),
    });
    expect(rejected).toBe('');

    const noProject = vi.fn(async () => new Response('{}', { status: 200 }));
    expect(await fetchDirectorKnowledgeContext({ ...base, project: '' }, { fetchImpl: noProject })).toBe('');
    expect(noProject).not.toHaveBeenCalled();
  });

  it('expõe citações relativas válidas para o painel e descarta caminhos não autorizados/absolutos', async () => {
    const base = { q: 'política de alertas', project: 'APP_MONITOR', computer: 'SERVIDOR', economy: true };
    const result = await fetchDirectorKnowledgeContextResult(base, {
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({
        available: true,
        text: '[CONHECIMENTO OBSIDIAN - SOMENTE LEITURA]\n[1] Empresa Modelo/SRV/Docs/APP_MONITOR/docs/05_POLITICA_DE_ALERTAS.md - 05 — Política de Alertas\nresumo\n[FIM DO CONHECIMENTO OBSIDIAN]',
        truncated: true,
        citations: [
          {
            path: 'Empresa Modelo/SRV/Docs/APP_MONITOR/docs/05_POLITICA_DE_ALERTAS.md',
            title: '05 — Política de Alertas',
            project: 'APP_MONITOR',
            computer: 'SERVIDOR',
            updatedAt: 1_700_000_000_000,
          },
          { path: 'C:\\segredo\\fora.md', title: 'Fora' },
          { path: '../fora.md', title: 'Fora' },
          { path: '/etc/passwd', title: 'Fora' },
        ],
      }), { status: 200 })),
    });
    expect(result.available).toBe(true);
    expect(result.truncated).toBe(true);
    expect(result.project).toBe('APP_MONITOR');
    expect(result.computer).toBe('SERVIDOR');
    expect(result.citations).toEqual([{
      path: 'Empresa Modelo/SRV/Docs/APP_MONITOR/docs/05_POLITICA_DE_ALERTAS.md',
      title: '05 — Política de Alertas',
      project: 'APP_MONITOR',
      computer: 'SERVIDOR',
      updatedAt: 1_700_000_000_000,
    }]);

    const unavailable = await fetchDirectorKnowledgeContextResult(base, {
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ available: false, reason: 'disabled', text: '', citations: [] }), { status: 200 })),
    });
    expect(unavailable).toMatchObject({ available: false, text: '', citations: [], truncated: false });
  });

  it('ORION no SRV escolhe APP_MONITOR pelo nome e usa o PC real SERVIDOR em modo econômico', () => {
    const orionProjects = [
      { path: 'C:\\Projetos\\Servicos\\APP_MONITOR', name: 'APP_MONITOR' },
      { path: 'C:\\Projetos\\sigma_reverse', name: 'sigma_reverse' },
      { path: 'C:\\Projetos\\pedidos_gestor', name: 'pedidos_gestor' },
    ];
    const orionDelegations = [{ project: 'C:\\Projetos\\sigma_reverse', projectName: 'sigma_reverse' }];
    expect(pickDirectorKnowledgeProject({
      message: 'No APP_MONITOR, qual é a política de alertas?',
      projects: orionProjects,
      delegations: orionDelegations,
    })).toBe('APP_MONITOR');
    expect(pickDirectorKnowledgeProject({
      message: 'Veja o APP Monitor: checklist de pré-requisitos',
      projects: orionProjects,
      delegations: orionDelegations,
    })).toBe('APP_MONITOR');

    const url = knowledgeContextUrl({
      q: 'No APP_MONITOR, qual é a política de alertas?',
      project: 'APP_MONITOR',
      computer: 'SERVIDOR',
      economy: true,
    });
    expect(url).toContain('project=APP_MONITOR');
    expect(url).toContain('computer=SERVIDOR');
    expect(url).toContain('economy=1');
  });
});
