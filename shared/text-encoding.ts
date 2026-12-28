/**
 * Corrige UTF-8 que um Worker antigo interpretou como Windows-1252.
 * Texto normal permanece intacto, inclusive quando a conversão não é válida.
 */
export function repairUtf8Mojibake(value: string): string {
  const suspicious = /(?:Ã[\u0080-\u00bf]|Â[\u0080-\u00bf]|â[€‚„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ])/;
  if (!suspicious.test(value)) return value;
  const windows1252 = new TextDecoder('windows-1252');
  const reverse = new Map<string, number>();
  for (let byte = 0; byte < 256; byte++) reverse.set(windows1252.decode(Uint8Array.of(byte)), byte);
  let result = value;
  const decode = new TextDecoder('utf-8', { fatal: true });
  const sequences = /[ÃÂ][\u0080-\u00bf]|â[€‚„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ][\u0080-\u00bf€‚„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/g;
  for (let round = 0; round < 2 && suspicious.test(result); round++) {
    result = result.replace(sequences, (sequence) => {
      const bytes = [...sequence].map((char) => reverse.get(char));
      if (bytes.some((byte) => byte === undefined)) return sequence;
      try { return decode.decode(Uint8Array.from(bytes as number[])); } catch { return sequence; }
    });
  }
  return result;
}
