// Leitura de arquivo regular dentro da raiz real sem seguir link/junction e sem reabrir o caminho:
// valida lstat/realpath antes, abre uma única vez com O_NOFOLLOW quando disponível, confere a
// identidade do fd contra o lstat anterior e só lê do próprio descritor.
import { sameDevice } from '../fs-identity';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { isInsideRoot } from './scope';

export interface SafeReadOptions {
  /** Gancho interno de teste: chamado entre a validação e o open para simular troca de caminho. */
  beforeOpen?: (fullPath: string) => void;
  /** Valida o destino real contra o escopo autorizado específico e suas negações (antes e depois do open). */
  validateRealPath?: (realPath: string) => boolean;
}

const NOFOLLOW = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0;

/** Devolve o texto do arquivo ou undefined se ele não for um arquivo regular seguro dentro da raiz. */
export function readFileInsideRoot(fullPath: string, rootReal: string, options: SafeReadOptions = {}): string | undefined {
  let fd: number | undefined;
  try {
    const authorized = (realPath: string): boolean => isInsideRoot(rootReal, realPath) && (!options.validateRealPath || options.validateRealPath(realPath));
    const before = lstatSync(fullPath);
    if (before.isSymbolicLink() || !before.isFile()) return undefined;
    const realBefore = realpathSync(fullPath);
    if (!authorized(realBefore)) return undefined;

    options.beforeOpen?.(fullPath);

    fd = openSync(fullPath, constants.O_RDONLY | NOFOLLOW);
    const opened = fstatSync(fd);
    if (!opened.isFile()) return undefined;
    // Se o caminho foi trocado por outro arquivo/link/junction entre a validação e o open,
    // a identidade do descritor não bate com o lstat validado.
    if (!sameDevice(opened.dev, before.dev) || opened.ino !== before.ino || opened.size !== before.size) return undefined;
    // Confere também o caminho real depois do open: link/junction para fora do escopo ou da
    // raiz (inclusive para área negada dentro do próprio cofre) é rejeitado.
    const realAfter = realpathSync(fullPath);
    if (!authorized(realAfter) || realAfter !== realBefore) return undefined;

    return readFileSync(fd, 'utf8');
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        // descritor já fechado/inválido: nada a fazer
      }
    }
  }
}
