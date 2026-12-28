// Feature flag da integração do Cadastro de Projetos com Diretores/Especialistas
// e allowlist do lote piloto por projeto + local autorizado.
// Desligada por padrão: FX_PROJECT_INTEGRATION_ENABLED=0 (ausente também vale desligada) e só fica
// efetiva quando o próprio Cadastro de Projetos também está ligado (FX_PROJECT_CATALOG_ENABLED=1).
// FX_PROJECT_INTEGRATION_PILOTS aceita pares `prj_...:loc_...` ou `prj_...=loc_...` separados por vírgula,
// ponto e vírgula ou espaço. Sem allowlist (ou vazia) a integração não libera projeto algum (fail-closed);
// os demais projetos continuam pelo fluxo legado.
import type { ProjectIntegrationPilotScope } from '../../shared/project-integration';
import { validateProjectPath } from '../../shared/project-catalog';

export interface ProjectIntegrationConfig {
  enabled: boolean;
  pilots: ProjectIntegrationPilotScope[];
  roots?: Array<{ computer: string; path: string }>;
}

function isOn(value: string | undefined): boolean {
  return !!value && /^(1|true|yes|sim|on)$/i.test(value.trim());
}

export function parseProjectIntegrationPilots(value: string | undefined): ProjectIntegrationPilotScope[] {
  if (!value || !value.trim()) return [];
  const seen = new Set<string>();
  const out: ProjectIntegrationPilotScope[] = [];
  for (const item of value.split(/[,;\s]+/)) {
    const match = /^(prj_[A-Za-z0-9-]+)[:=](loc_[A-Za-z0-9-]+)$/.exec(item.trim());
    if (!match) continue;
    const key = `${match[1]}:${match[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ projectId: match[1], locationId: match[2] });
  }
  return out;
}

export function parseProjectIntegrationConfig(env: NodeJS.ProcessEnv = process.env): ProjectIntegrationConfig {
  const roots = parseProjectIntegrationRoots(env.FX_PROJECT_INTEGRATION_ROOTS);
  return {
    enabled: isOn(env.FX_PROJECT_INTEGRATION_ENABLED) && isOn(env.FX_PROJECT_CATALOG_ENABLED),
    pilots: parseProjectIntegrationPilots(env.FX_PROJECT_INTEGRATION_PILOTS),
    ...(roots.length ? { roots } : {}),
  };
}

export function parseProjectIntegrationRoots(value: string | undefined): Array<{ computer: string; path: string }> {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item: unknown) => {
      if (!item || typeof item !== 'object') return [];
      const { computer, path } = item as Record<string, unknown>;
      if (typeof computer !== 'string' || !computer.trim() || typeof path !== 'string') return [];
      const normalized = validateProjectPath(path);
      return normalized.ok ? [{ computer: computer.trim(), path: normalized.path }] : [];
    });
  } catch { return []; }
}
