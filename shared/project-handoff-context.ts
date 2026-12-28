import type { ProjectRecord } from './project-catalog';

const fold = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const pathKey = (value: string) => fold(value).replace(/\\/g, '/').replace(/\/+$/, '');
const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Referências do cadastro no mesmo PC. Não concede acesso nem verifica arquivos remotos. */
export function projectHandoffContext(projects: ProjectRecord[], computerId: string, targetPath: string, instruction: string): string {
  const normalized = fold(instruction);
  const mentioned = (name: string) => !!name.trim() && new RegExp('(^|[^\\p{L}\\p{N}_-])' + escape(fold(name.trim())) + '(?=$|[^\\p{L}\\p{N}_-])', 'u').test(normalized);
  const lines: string[] = [];
  for (const project of projects) {
    if (project.status !== 'active') continue;
    const locations = project.locations.filter(location => location.computerId === computerId && location.authorized);
    const isTarget = locations.some(location => pathKey(location.path) === pathKey(targetPath));
    if (!isTarget && ![project.name, ...project.aliases].some(mentioned)) continue;
    const paths = [...new Set(locations.map(location => location.path))];
    if (!paths.length) continue;
    lines.push(`${project.name} (${isTarget ? 'projeto de execução' : 'referência mencionada'})`);
    for (const location of paths) {
      lines.push(`  Caminho cadastrado: ${location}`);
      let parent = location.replace(/[\\/][^\\/]+[\\/]?$/, '');
      while (parent && !/^[a-z]:?$/i.test(parent)) {
        const separator = Math.max(parent.lastIndexOf('/'), parent.lastIndexOf('\\'));
        if (separator < 0) break;
        if (fold(parent.slice(separator + 1)) === fold(project.name)) {
          lines.push(`  Base possível do projeto: ${parent}`);
          break;
        }
        parent = parent.slice(0, separator);
      }
    }
    if (paths.length > 1) lines.push('  Há múltiplos locais cadastrados. Confirme o local aplicável antes de agir.');
  }
  if (!lines.length) return '';
  return [
    'REFERÊNCIAS DO CADASTRO NESTE COMPUTADOR', ...lines,
    'Confira a existência dos caminhos e leia os AGENTS.md aplicáveis, inclusive nos diretórios ancestrais. Uma base possível é uma indicação de caminho, não uma confirmação de arquivo.',
    'Resolva nomes relativos ao projeto a que pertencem. Consulte os documentos mencionados nos projetos autorizados acima. Se não estiverem acessíveis, informe o caminho consultado e a limitação. Não invente conteúdo nem amplie permissões.',
    'O projeto de execução continua sendo o destino das alterações autorizadas. Referências a outros projetos não autorizam alterações neles.',
  ].join('\n');
}
