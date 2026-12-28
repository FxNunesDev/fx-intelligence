// Redação de segredos e dados sensíveis antes de indexar/servir qualquer trecho do cofre.
// Conservadora: prefere redigir demais a vazar credenciais em respostas ou logs.

export const REDACTED = '[REDIGIDO]';

const SECRET_KEY = 'password|passwd|pwd|senha|secret|segredo|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret';

export function redactSecrets(input: string): string {
  let text = input;
  // Blocos de chave privada (PEM/OpenSSH/etc.).
  text = text.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi, REDACTED);
  // Cabeçalhos de autenticação.
  text = text.replace(/\b(Authorization|Proxy-Authorization|Cookie|Set-Cookie)\s*:\s*[^\r\n]+/gi, `$1: ${REDACTED}`);
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, `$1 ${REDACTED}`);
  // Atribuições explícitas de segredo (password: ..., senha=..., token: ...).
  text = text.replace(new RegExp(`\\b(${SECRET_KEY})\\b(\\s*[:=]\\s*)(["'\`]?)[^\\s"'\`;]{3,}\\3`, 'gi'), `$1$2${REDACTED}`);
  // Formatos conhecidos de tokens/chaves.
  text = text.replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, REDACTED);
  text = text.replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, REDACTED);
  text = text.replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, REDACTED);
  text = text.replace(/\bAKIA[0-9A-Z]{16}\b/g, REDACTED);
  text = text.replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, REDACTED);
  // CPF e CNPJ (com ou sem máscara), para evitar dados pessoais em snippets.
  text = text.replace(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g, REDACTED);
  text = text.replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, REDACTED);
  return text;
}
