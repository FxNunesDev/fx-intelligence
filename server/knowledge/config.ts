// Configuração do conhecimento Obsidian local a partir do ambiente.
// FX_KNOWLEDGE_ENABLED desligado por padrão: nada é indexado nem exposto sem aprovação explícita.
import { resolve } from 'node:path';

export interface KnowledgeConfig {
  enabled: boolean;
  /** Raiz do cofre (FX_KNOWLEDGE_ROOT). Ausente com o recurso ligado = indisponível. */
  root?: string;
  /** Arquivo JSON com o escopo autorizado (FX_KNOWLEDGE_SCOPES_FILE). Ausente = indisponível. */
  scopesFile?: string;
}

function isOn(value: string | undefined): boolean {
  return !!value && /^(1|true|yes|sim|on)$/i.test(value.trim());
}

export function parseKnowledgeConfig(env: NodeJS.ProcessEnv = process.env): KnowledgeConfig {
  const root = env.FX_KNOWLEDGE_ROOT?.trim();
  const scopes = env.FX_KNOWLEDGE_SCOPES_FILE?.trim();
  return {
    enabled: isOn(env.FX_KNOWLEDGE_ENABLED),
    ...(root ? { root: resolve(root) } : {}),
    ...(scopes ? { scopesFile: resolve(scopes) } : {}),
  };
}
