// Migração de nomes antigos do projeto (CodeTown até a 0.3.2, Habblaud até o rebrand) para
// FX Intelligence. O que ainda precisa conhecer os nomes antigos fica aqui, para sair de uma vez
// quando ninguém mais vier de uma instalação antiga.
import { existsSync, readdirSync, renameSync, rmdirSync, statSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tr } from '../shared/i18n';

/** Nome mais antigo em minúsculas: pasta de estado, plugins, marketplace, projeto e volume do Docker. */
export const LEGACY_NAME = 'codetown';
/** Pasta de estado atual (o que ~/.codetown e ~/.habblaud viram). */
export const STATE_DIR = 'fx-intelligence';
/** Pastas de estado anteriores, da mais antiga para a mais recente. */
const LEGACY_STATE_DIRS = [LEGACY_NAME, 'habblaud'] as const;
const LEGACY_ENV_PREFIX = 'CODETOWN_';
const ENV_PREFIX = 'FX_';

/** Variáveis do nome antigo (CODETOWN_*) presentes em `keys`, com o nome novo de cada uma. */
export function legacyEnvVars(keys: Iterable<string>): Array<{ from: string; to: string }> {
  const out: Array<{ from: string; to: string }> = [];
  for (const k of keys) {
    if (k.startsWith(LEGACY_ENV_PREFIX)) out.push({ from: k, to: ENV_PREFIX + k.slice(LEGACY_ENV_PREFIX.length) });
  }
  return out.sort((a, b) => a.from.localeCompare(b.from));
}

/** Aviso para as variáveis antigas (que não valem mais), ou undefined se não houver nenhuma. */
export function legacyEnvWarning(keys: Iterable<string>, where = tr('no ambiente')): string | undefined {
  const vars = legacyEnvVars(keys);
  if (!vars.length) return undefined;
  return tr('{0} {1}: {2}. Renomeie para valer de novo.', [vars.length === 1 ? tr('variável do nome antigo ignorada') : tr('variáveis do nome antigo ignoradas'), where, vars.map((v) => `${v.from} → ${v.to}`).join(', ')]);
}

const isDir = (p: string) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const isFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** Move de `from` para `to` o que falta lá (pastas em comum são mescladas); em arquivos dos dois lados, vence o mais recente. */
function mergeInto(from: string, to: string, moved: string[], rel: string): void {
  for (const name of readdirSync(from)) {
    const src = join(from, name);
    const dst = join(to, name);
    const relName = rel ? `${rel}/${name}` : name;
    if (!existsSync(dst)) {
      renameSync(src, dst);
      moved.push(relName);
    } else if (isDir(src) && isDir(dst)) mergeInto(src, dst, moved, relName);
    else if (isFile(src) && isFile(dst) && statSync(src).mtimeMs > statSync(dst).mtimeMs) {
      // Ex.: o mod antigo seguiu gravando o uso em ~/.codetown depois de a pasta nova existir.
      renameSync(src, dst);
      moved.push(relName);
    }
  }
  try {
    rmdirSync(from);
  } catch {
    // sobrou algo que já existia no destino: a pasta antiga fica, com só esses itens
  }
}

export interface StateMigration {
  /** O que foi movido (vazio = nada a fazer). */
  moved: string[];
  /** De qual pasta antiga veio (para a mensagem do log). */
  from?: string;
  /** A pasta antiga inteira virou a nova (rename), em vez de mesclar. */
  renamed?: boolean;
  error?: string;
}

/**
 * Leva o estado de ~/.codetown e ~/.habblaud para ~/.fx-intelligence (uso capturado pelo mod/tap e,
 * fora do Docker, nomes, linha do tempo e estatísticas). Sem a pasta nova, é um rename; se ela já
 * existe, move o que falta e o que for mais recente. Nunca lança.
 */
export function migrateLegacyStateDir(home: string): StateMigration {
  const result: StateMigration = { moved: [] };
  const to = join(home, `.${STATE_DIR}`);
  for (const name of LEGACY_STATE_DIRS) {
    const from = join(home, `.${name}`);
    if (!isDir(from)) continue;
    result.from = name;
    try {
      if (!existsSync(to)) {
        renameSync(from, to);
        result.moved.push('.');
        result.renamed = true;
        continue;
      }
      if (!isDir(to)) return { moved: result.moved, from: name, error: tr('{0} existe e não é uma pasta', [to]) };
      mergeInto(from, to, result.moved, '');
    } catch (err) {
      return { moved: result.moved, from: name, error: (err as Error).message };
    }
  }
  return result;
}

/**
 * Mantém ~/.habblaud apontando para ~/.fx-intelligence (junction no Windows, symlink nos outros):
 * mods e hooks instalados antes do rebrand continuam gravando no lugar que o servidor lê. Nunca lança.
 */
export function linkLegacyStateDir(home: string): void {
  const oldDir = join(home, '.habblaud');
  const newDir = join(home, `.${STATE_DIR}`);
  try {
    if (existsSync(oldDir) || !isDir(newDir)) return;
    symlinkSync(newDir, oldDir, process.platform === 'win32' ? 'junction' : 'dir');
  } catch {
    // sem permissão (ou caminho ocupado): a migração já levou o que existia
  }
}

/** Frase curta para o log de quem migrou (undefined se nada mudou). */export function describeStateMigration(r: StateMigration): string | undefined {
  const name = r.from ?? LEGACY_NAME;
  if (r.error) return tr('não consegui levar ~/.{0} para ~/.{1} ({2}); mova a pasta à mão.', [name, STATE_DIR, r.error]);
  if (!r.moved.length) return undefined;
  return r.renamed
    ? tr('~/.{0} (nome antigo) agora é ~/.{1}.', [name, STATE_DIR])
    : tr('de ~/.{0} (nome antigo) para ~/.{1}: {2}.', [name, STATE_DIR, r.moved.join(', ')]);
}
