// Configuração do servidor a partir das variáveis de ambiente (documentadas em server/README.md).
import { existsSync, readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverObservedClaudeDirs } from './accounts/detect';
import { parseAllowedHosts } from './http/guard';
import { parseRemoteConfig, type RemoteConfig } from './http/remote';
import { parseKnowledgeConfig, type KnowledgeConfig } from './knowledge/config';
import { parseSpecialistsConfig, type SpecialistsConfig } from './specialists/config';
import { parseMeetingsConfig, type MeetingsConfig } from './meetings/config';
import { parseProjectCatalogConfig, type ProjectCatalogConfig } from './projects/catalog-config';
import { parseProjectIntegrationConfig, type ProjectIntegrationConfig } from './projects/integration-config';
import { parseGithubRepo } from './updates/checker';
import { tr } from '../shared/i18n';

export interface ServerConfig {
  port: number;
  host: string;
  /** `--dev`: Vite em middleware mode (HMR) no mesmo servidor. */
  dev: boolean;
  /** Liga o simulador de demonstração ao iniciar. */
  demo: boolean;
  /** Rodando dentro de um container (PIDs do registro são do host: não dá para checá-los). */
  inDocker: boolean;
  home: string;
  /** Config dirs do Claude Code observados (um por conta). Vazio com FX_CLAUDE=0. */
  claudeDirs: string[];
  /** Observa o Claude Code (FX_CLAUDE=0 desliga a fonte, as contas e o "Novo agente"; o resto continua). */
  claude: boolean;
  /** Onde o FX Intelligence guarda o próprio estado (nomes persistidos). */
  dataDir: string;
  /**
   * Pasta com o uso capturado pelo statusline do Claude Code (scripts/statusline-tap.mjs):
   * FX_USAGE_DIR ou ~/.fx-intelligence/usage. No Docker, o docker-up monta essa pasta em /usage.
   */
  usageDir: string;
  /** Nomes extras aceitos no cabeçalho Host/Origin (FX_ALLOWED_HOSTS); localhost e IPs sempre valem. */
  allowedHosts: Set<string>;
  /**
   * Terminal (GET /api/agents/:id/terminal) ligado: só com bind local, isto é, com o FX Intelligence acessível apenas
   * pelo próprio computador (ver terminalOffReason). É a trava de tudo o que mostra ou age sobre as sessões.
   */
  terminal: boolean;
  /**
   * Mensagens pelo escritório (POST /api/messages e a caixa de entrada do plugin fx-intelligence-mensagens) ligadas: a
   * trava do terminal e FX_MENSAGENS sem desligar (ver messagesOffReason).
   */
  messages: boolean;
  /** Grava a linha do tempo do escritório para o timelapse (<dataDir>/timeline); FX_TIMELINE=0 desliga. */
  timeline: boolean;
  /** Nomeia cada sala com o título da sessão do agente principal, em vez do nome da pasta; FX_ROOM_TITLES=1 liga. */
  roomTitles: boolean;
  /** Raiz do projeto (onde fica o package.json); serve dist/client a partir daqui. */
  rootDir: string;
  version: string;
  /** Repositório no GitHub ("dono/nome", do campo `repository` do package.json) onde saem as versões novas. */
  repo?: string;
  /** Consulta o GitHub atrás de versão nova (server/updates/checker.ts); FX_UPDATE_CHECK=0 desliga. */
  updateCheck: boolean;
  /** Observa as sessões do Codex (sources/codex/); FX_CODEX=0 desliga. */
  codex: boolean;
  /** Servidor do OpenCode observado (sources/opencode/); ausente = desligada (sem FX_OPENCODE_URL). */
  opencode?: OpenCodeConfig;
  /** Por que a fonte do OpenCode ficou desligada com a configuração errada (vai para o log ao iniciar). */
  opencodeWarning?: string;
  /** Aceita agentes externos (POST /api/external/events, sources/external/); FX_EXTERNAL=0 desliga. */
  external: boolean;
  /** Minutos sem eventos até um agente externo sair sozinho (FX_EXTERNAL_TTL; padrão 30). */
  externalTtlMin?: number;
  /**
   * Canal paralelo de aprovação do Codex (sources/codex/appserver/service.ts: junta-se ao daemon do app-server que o
   * TUI já subiu): o Codex ligado, fora do Docker, a trava do terminal e FX_CODEX_APPSERVER sem desligar (ver
   * codexAppServerOffReason).
   */
  codexAppServer: boolean;
  /** Segunda porta, com login, para o celular na rede local (http/remote.ts); ausente = desligada. */
  remote?: RemoteConfig;
  /** Por que o acesso remoto ficou desligado quando as variáveis estão incompletas. */
  remoteWarning?: string;
  /** FX World (server/world/): conta, personagem e, nas próximas fases, o prédio no mundo. */
  world: WorldConfig;
  /** Conhecimento Obsidian local (server/knowledge/): desligado por padrão. */
  knowledge: KnowledgeConfig;
  /** Especialistas sob demanda (server/specialists/): desligados por padrão. */
  specialists: SpecialistsConfig;
  /** Sala de Reunião (server/meetings/): desligada por padrão. */
  meetings: MeetingsConfig;
  /** Cadastro Central de Projetos (server/projects/): desligado por padrão. */
  projectCatalog: ProjectCatalogConfig;
  /** Integração do catálogo com Diretores/Especialistas: desligada por padrão. */
  projectIntegration: ProjectIntegrationConfig;
}

export interface WorldConfig {
  /** FX_WORLD diferente de 0 (false, off, no): as rotas /api/world/* existem e a interface mostra a seção. */
  enabled: boolean;
  /**
   * Base HTTP(S) do servidor do mundo, sem barra no fim (de FX_WORLD_URL ou, sem ela, DEFAULT_WORLD_URL;
   * `wss://` vira `https://`). Ausente = FX_WORLD_URL recusada (`warning` diz por quê): o recurso fica desligado
   * e nada sai do computador. O WebSocket é a mesma origem com /v1/socket.
   */
  url?: string;
  /** A URL veio do padrão (FX_WORLD_URL ausente ou vazia). */
  defaultUrl?: true;
  /**
   * `--dev` ou FX_WORLD_DEV=1: aceita também `http://` e `ws://` para 127.0.0.1 e host.docker.internal (servidor do
   * mundo local; do container do FX Intelligence, o host é host.docker.internal).
   */
  dev: boolean;
  /** Por que FX_WORLD_URL foi recusada (vai para o log ao iniciar). */
  warning?: string;
}

export interface OpenCodeConfig {
  /** Origem do servidor (FX_OPENCODE_URL, sem barra no fim), ex.: http://127.0.0.1:4096. */
  url: string;
  /** Senha do basic auth (usuário `opencode`): do arquivo de FX_OPENCODE_PASSWORD_FILE ou de FX_OPENCODE_PASSWORD. */
  password?: string;
}

/**
 * Servidor OpenCode local (o mesmo que a interface do OpenCode usa): o estado fica em
 * `~/.local/state/opencode/service.json` (ou `$XDG_STATE_HOME/opencode/service.json`) com `url` e `password`.
 * É a única forma de enxergar a conversa aberta nesta máquina sem configurar porta/senha à mão.
 * Se o arquivo não existir, a fonte continua desligada (comportamento antigo).
 */
function localOpenCodeService(env: NodeJS.ProcessEnv): OpenCodeConfig | undefined {
  const base = env.XDG_STATE_HOME?.trim();
  const home = env.HOME?.trim() || env.USERPROFILE?.trim();
  if (!base && !home) return undefined;
  const stateDir = base || join(home!, '.local', 'state');
  const file = join(stateDir, 'opencode', 'service.json');
  if (!existsSync(file)) return undefined;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { url?: unknown; password?: unknown };
    if (typeof raw.url !== 'string') return undefined;
    const url = new URL(raw.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
    const password = typeof raw.password === 'string' ? raw.password.trim() : '';
    return { url: url.origin, ...(password ? { password } : {}) };
  } catch {
    return undefined;
  }
}

/**
 * A fonte do OpenCode liga com FX_OPENCODE_URL (origem http(s), sem usuário, caminho nem parâmetros) ou, se ela
 * não for informada, com o servidor OpenCode local detectado em service.json. A senha explícita vem do arquivo
 * FX_OPENCODE_PASSWORD_FILE (preferido) ou da variável FX_OPENCODE_PASSWORD. Arquivo ilegível desliga a
 * fonte (nunca tenta sem a senha que o servidor pediu).
 */
export function parseOpenCodeConfig(env: NodeJS.ProcessEnv): { config?: OpenCodeConfig; warning?: string } {
  const raw = env.FX_OPENCODE_URL?.trim();
  if (!raw) {
    const local = localOpenCodeService(env);
    return local ? { config: local } : {};
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { warning: tr('FX_OPENCODE_URL recusada: não é uma URL. OpenCode desligado.') };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { warning: tr('FX_OPENCODE_URL recusada: use http:// ou https://. OpenCode desligado.') };
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) {
    return { warning: tr('FX_OPENCODE_URL recusada: só a origem (http://127.0.0.1:4096), sem usuário, caminho nem parâmetros. OpenCode desligado.') };
  }
  const file = env.FX_OPENCODE_PASSWORD_FILE?.trim();
  let password: string | undefined;
  if (file) {
    try {
      const path = file === '~' || file.startsWith('~/') ? join(env.HOME || homedir(), file.slice(1)) : resolve(file);
      password = readFileSync(path, 'utf8').trim() || undefined;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? tr('erro de leitura');
      return { warning: tr('FX_OPENCODE_PASSWORD_FILE não pôde ser lido ({0}). OpenCode desligado.', [code]) };
    }
  } else {
    password = env.FX_OPENCODE_PASSWORD?.trim() || undefined;
  }
  return { config: { url: url.origin, ...(password ? { password } : {}) } };
}

/** FX_EXTERNAL_TTL: minutos (inteiro de 1 a 1440); inválido ou ausente = o padrão da fonte. */
export function externalTtlOf(v: string | undefined): number | undefined {
  const n = Number.parseInt(v?.trim() ?? '', 10);
  return Number.isInteger(n) && n >= 1 && n <= 1440 ? n : undefined;
}

export function isTruthy(v: string | undefined): boolean {
  return !!v && /^(1|true|yes|sim|on)$/i.test(v.trim());
}

/** Sobe a partir de `from` até achar o package.json do projeto. */
export function findRoot(from: string): string {
  let dir = from;
  for (let i = 0; i < 6; i++) {
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        const name = (JSON.parse(readFileSync(pkg, 'utf8')) as { name?: unknown }).name;
        if (name === 'habblaud' || name === 'fx-control-center' || name === 'fx-intelligence') return dir;
      } catch {
        // package.json ilegível: continua subindo
      }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return resolve(from, '..');
}

/** Versão e repositório do package.json. */
function readPackage(rootDir: string): { version: string; repo?: string } {
  try {
    const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as { version?: unknown; repository?: unknown };
    return { version: typeof pkg.version === 'string' ? pkg.version : '0.0.0', repo: parseGithubRepo(pkg.repository) };
  } catch {
    return { version: '0.0.0' };
  }
}

export function detectDocker(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.FX_IN_DOCKER !== undefined) return isTruthy(env.FX_IN_DOCKER);
  return existsSync('/.dockerenv');
}

/**
 * Endereço de escuta que só o próprio computador alcança: 127.0.0.0/8, `::1` (com ou sem colchetes)
 * ou `localhost`. `0.0.0.0`, `::`, IPs de rede e nomes quaisquer não contam.
 */
export function isLoopbackBind(value: string | undefined): boolean {
  let v = value?.trim().toLowerCase() ?? '';
  if (v.startsWith('[') && v.endsWith(']')) v = v.slice(1, -1);
  if (v === 'localhost') return true;
  const family = isIP(v);
  if (family === 4) return v.startsWith('127.');
  if (family !== 6) return false;
  try {
    // Forma canônica (0:0:0:0:0:0:0:1 -> [::1]).
    return new URL(`http://[${v}]/`).hostname === '[::1]';
  } catch {
    return false;
  }
}

/**
 * Por que o terminal fica desligado (undefined = ligado). Os transcripts têm a conversa inteira, então ele
 * só liga quando o FX Intelligence não fica exposto além do próprio computador:
 * - Node: o FX_HOST precisa ser loopback;
 * - Docker: o processo sempre escuta em 0.0.0.0 dentro do container e quem decide a exposição é a porta
 *   publicada no host, FX_BIND (o docker-compose.yml repassa o mesmo valor ao container). Ausente
 *   ou vazia = desligado: sem ela não dá para saber se a porta está exposta.
 * FX_TERMINAL com qualquer valor que não seja "ligado" (0, false, off...) desliga; não existe forma
 * de ligar com a porta exposta.
 */
export function terminalOffReason(env: NodeJS.ProcessEnv, host: string, inDocker: boolean): string | undefined {
  const flag = env.FX_TERMINAL?.trim();
  if (flag && !isTruthy(flag)) return `FX_TERMINAL=${flag}`;
  if (inDocker) {
    const bind = env.FX_BIND?.trim();
    if (!bind) return tr('FX_BIND não chegou ao container, então a porta pode estar exposta na rede');
    return isLoopbackBind(bind) ? undefined : tr('a porta está exposta na rede: FX_BIND={0}', [bind]);
  }
  return isLoopbackBind(host) ? undefined : tr('a porta está exposta na rede: FX_HOST={0}', [host]);
}

/**
 * Por que as mensagens pelo escritório ficam desligadas (undefined = ligadas). Elas entram na sessão como se você
 * as tivesse digitado, então seguem a trava do terminal; FX_MENSAGENS com qualquer valor que não seja
 * "ligado" (0, false, off, no...) desliga só elas.
 */
export function messagesOffReason(env: NodeJS.ProcessEnv, host: string, inDocker: boolean): string | undefined {
  const flag = env.FX_MENSAGENS?.trim();
  if (flag && !isTruthy(flag)) return `FX_MENSAGENS=${flag}`;
  const terminal = terminalOffReason(env, host, inDocker);
  return terminal ? tr('mesma trava do terminal: {0}', [terminal]) : undefined;
}

/**
 * Por que o canal paralelo de aprovação do Codex fica desligado (undefined = ligado). Ele responde pedidos do codex no
 * terminal, então segue a trava do terminal; no Docker o daemon (socket AF_UNIX do host) não é alcançável; FX_CODEX
 * ou FX_CODEX_APPSERVER com qualquer valor que não seja "ligado" (0, false, off...) desliga.
 */
export function codexAppServerOffReason(env: NodeJS.ProcessEnv, host: string, inDocker: boolean): string | undefined {
  const codex = env.FX_CODEX?.trim();
  if (codex && !isTruthy(codex)) return `FX_CODEX=${codex}`;
  const flag = env.FX_CODEX_APPSERVER?.trim();
  if (flag && !isTruthy(flag)) return `FX_CODEX_APPSERVER=${flag}`;
  if (inDocker) return tr('no Docker o daemon do Codex (no host) não é alcançável');
  const terminal = terminalOffReason(env, host, inDocker);
  return terminal ? tr('mesma trava do terminal: {0}', [terminal]) : undefined;
}

/**
 * O servidor do FX World quando FX_WORLD_URL está ausente ou vazia: o World vem ligado por padrão, mas nada
 * sai do computador antes de a pessoa criar a conta e entrar (server/world/service.ts). FX_WORLD=0 desliga tudo.
 */
export const DEFAULT_WORLD_URL = 'https://server.habblaud.com';

/** Hosts aceitos sem TLS no modo de desenvolvimento: o próprio computador e, de dentro do Docker, o host. */
const LOCAL_WORLD_HOSTS: readonly string[] = ['127.0.0.1', 'host.docker.internal'];

/**
 * FX World a partir do ambiente. Sem FX_WORLD_URL, DEFAULT_WORLD_URL. A URL só vale com `https://` ou
 * `wss://` (o token do dispositivo nunca anda sem TLS); `http://` e `ws://` só no modo de desenvolvimento e só para
 * 127.0.0.1 ou host.docker.internal (o servidor do mundo rodando no próprio computador, visto de fora ou de dentro do
 * Docker). Nada de caminho, usuário, senha ou parâmetros: só o endereço do servidor. Uma URL definida e recusada não
 * cai no padrão: o recurso fica desligado, com o motivo em `warning`.
 */
export function parseWorldConfig(env: NodeJS.ProcessEnv, argv: string[]): WorldConfig {
  const flag = env.FX_WORLD?.trim();
  const enabled = !flag || isTruthy(flag);
  const dev = argv.includes('--dev') || isTruthy(env.FX_WORLD_DEV);
  if (!enabled) return { enabled, dev };
  const raw = env.FX_WORLD_URL?.trim();
  if (!raw) return { enabled, dev, url: DEFAULT_WORLD_URL, defaultUrl: true };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { enabled, dev, warning: tr('FX_WORLD_URL não é um endereço válido') };
  }
  const secure = u.protocol === 'https:' || u.protocol === 'wss:';
  const local = (u.protocol === 'http:' || u.protocol === 'ws:') && LOCAL_WORLD_HOSTS.includes(u.hostname);
  if (!secure && !(local && dev)) {
    return {
      enabled,
      dev,
      warning: local
        ? tr('FX_WORLD_URL com http:// (127.0.0.1 ou host.docker.internal) só vale no modo de desenvolvimento (--dev ou FX_WORLD_DEV=1)')
        : tr('FX_WORLD_URL precisa começar com https:// ou wss://'),
    };
  }
  if (u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) {
    return { enabled, dev, warning: tr('FX_WORLD_URL deve ter só o endereço do servidor (sem caminho, usuário, senha ou parâmetros)') };
  }
  return { enabled, dev, url: `${secure ? 'https:' : 'http:'}//${u.host}` };
}

/** Endereço do WebSocket do mundo a partir da base HTTP(S) (ServerConfig.world.url). */
export function worldSocketUrl(base: string): string {
  return `${base.replace(/^http/, 'ws').replace(/\/+$/, '')}/v1/socket`;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, argv: string[] = process.argv): ServerConfig {
  const home = env.HOME || homedir();
  const inDocker = detectDocker(env);
  const port = Number.parseInt(env.FX_PORT ?? '', 10);
  const rootDir = findRoot(dirname(fileURLToPath(import.meta.url)));
  const host = env.FX_HOST?.trim() || '127.0.0.1';
  const pkg = readPackage(rootDir);
  const remote = parseRemoteConfig(env, inDocker);
  const opencode = parseOpenCodeConfig(env);
  return {
    port: Number.isFinite(port) && port > 0 && port < 65536 ? port : 4747,
    host,
    dev: argv.includes('--dev'),
    demo: isTruthy(env.FX_DEMO) || argv.includes('--demo'),
    inDocker,
    home,
    claudeDirs: isTruthy(env.FX_CLAUDE ?? '1') ? discoverObservedClaudeDirs(env, home) : [],
    claude: isTruthy(env.FX_CLAUDE ?? '1'),
    dataDir: resolve(env.FX_DATA_DIR?.trim() || (inDocker ? '/data' : join(home, '.fx-intelligence'))),
    usageDir: resolve(env.FX_USAGE_DIR?.trim() || join(home, '.fx-intelligence', 'usage')),
    allowedHosts: parseAllowedHosts(env.FX_ALLOWED_HOSTS),
    terminal: terminalOffReason(env, host, inDocker) === undefined,
    messages: messagesOffReason(env, host, inDocker) === undefined,
    timeline: !env.FX_TIMELINE?.trim() || isTruthy(env.FX_TIMELINE),
    roomTitles: isTruthy(env.FX_ROOM_TITLES),
    rootDir,
    version: pkg.version,
    repo: pkg.repo,
    updateCheck: !env.FX_UPDATE_CHECK?.trim() || isTruthy(env.FX_UPDATE_CHECK),
    codex: !env.FX_CODEX?.trim() || isTruthy(env.FX_CODEX),
    opencode: opencode.config,
    opencodeWarning: opencode.warning,
    external: !env.FX_EXTERNAL?.trim() || isTruthy(env.FX_EXTERNAL),
    externalTtlMin: externalTtlOf(env.FX_EXTERNAL_TTL),
    codexAppServer: codexAppServerOffReason(env, host, inDocker) === undefined,
    remote: remote.config,
    remoteWarning: remote.warning,
    world: parseWorldConfig(env, argv),
    knowledge: parseKnowledgeConfig(env),
    specialists: parseSpecialistsConfig(env),
    meetings: parseMeetingsConfig(env),
    projectCatalog: parseProjectCatalogConfig(env),
    projectIntegration: parseProjectIntegrationConfig(env),
  };
}
