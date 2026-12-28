// Compatibilidade de ambiente: instalações anteriores usavam HABBLAUD_*. Copia cada uma para FX_*
// (se o FX_* ainda não estiver definido) antes de o servidor ler a configuração. O prefixo antigo
// continua aceito nesta versão, mas o novo é o oficial.
//
// A pasta de estado (~/.habblaud → ~/.fx-intelligence) é migrada em server/legacy.ts, junto com a
// ~/.codetown das versões mais antigas.
const LEGACY = ['HABBLAUD_', 'FX_'];

export function applyLegacyEnv(env: NodeJS.ProcessEnv = process.env): void {
  for (const key of Object.keys(env)) {
    if (!key.startsWith(LEGACY[0])) continue;
    const next = LEGACY[1] + key.slice(LEGACY[0].length);
    if (env[next] === undefined) env[next] = env[key];
  }
}

applyLegacyEnv();
