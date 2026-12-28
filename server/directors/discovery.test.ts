import { expect, it } from 'vitest';
import { discoveryHints } from './discovery';
import { recoverExactDirectorTask } from './binding';
import { scopeHandoffProjects } from '../../shared/director-handoff';
import type { ProjectRecord } from '../../shared/project-catalog';

it('pesquisa o índice da máquina e omite conteúdo e documentos não autorizados', () => {
  const project = 'C:/projeto';
  const targets = [{ project, key: 'x', projectName: 'Alfa', targetKind: 'fx' as const, targetName: 'Teste' }];
  const docs = [{ name: 'Alfa', project, updatedAt: 1, text: 'conteúdo interno. regras_locadora.md sobre locadora' }];
  const records = [{ status: 'active', locations: [{ computerId: 'srv', authorized: true, path: project }] }] as ProjectRecord[];
  const search = () => discoveryHints('procure locadora', 'srv', targets, records, docs);
  expect(search()).toContain('regras_locadora.md');
  expect(search()).not.toContain('interno');
  records[0].locations[0].authorized = false;
  expect(search()).toBe('');
  expect(discoveryHints('locadora', 'pc', targets, records, docs)).toBe('');
});
it('respeita a pasta e o projeto citados no pedido', () => {
  const targets = ['sigma_reverse','SIGMA_BAIXA'].map(projectName => ({projectName,project:'C:/'+projectName}));
  expect(scopeHandoffProjects(targets,'Na pasta SIGMA_BAIXA.').targets).toEqual([targets[1]]);
  expect(scopeHandoffProjects(targets,'E seguir o padrão criado de uso do Sigma, está no sigma_reverse como abrir o Sigma').targets).toEqual([targets[0]]);
});
it('só recupera vínculo único, ocioso e compatível', () => {
  const d = { name: 'Teste', pc:'pc', directory:'C:/app', engine:'codex', modelID:'m', effort:'medium' };
  const t = { id:'x', workerId:'pc', project:d.directory, state:'idle', title:'Diretor Teste', engine:'codex', model:'m', effort:'medium' };
  expect(recoverExactDirectorTask(d,[t],new Set())).toBe(t);
  expect(recoverExactDirectorTask(d,[t,t],new Set())).toBeUndefined();
  expect(recoverExactDirectorTask(d,[t],new Set(['x']))).toBeUndefined();
  for (const patch of [{model:'b'}, {state:'working'}, {workerId:'srv'}, {effort:'high'}])
    expect(recoverExactDirectorTask(d,[{...t,...patch}],new Set())).toBeUndefined();
});

it('continuação recupera o tema sem importar ordens como nova autorização', async () => {
  const { requestTopic, handoffIntent, noDispatch, researchOnly } = await import('../../shared/director-handoff');
  const previous = 'Orion preciso de algum agente pra dar baixa na Locadora no Sigma';
  const topic = requestTopic('Pode fazer a baixa', previous);
  expect(topic).toContain('Locadora');
  expect(requestTopic('Novo relatório', previous)).toBe('Novo relatório');
  expect(handoffIntent('Como dar baixa na Locadora?')).toBe('consulta');
  expect(noDispatch('Me diga o status da baixa')).toBe(true);
  expect(researchOnly('Não faça a baixa, confira os dados')).toBe(true);
});
