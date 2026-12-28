/** Escolhe apenas uma subpasta citada explicitamente no título ou no pedido. */
export function explicitProjectChild(
  children: Array<{ name?: string; path?: string }>,
  title: string,
  prompt: string,
): string | undefined {
  const mentions = (text: string, name: string): boolean => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9_.-])${escaped}($|[^a-z0-9_.-])`, 'i').test(text);
  };
  const valid = children.filter((child) => child.name && child.path);
  const titled = valid.filter((child) => mentions(title, child.name!));
  if (titled.length === 1) return titled[0].path;
  if (titled.length > 1) return undefined;
  const mentioned = valid.filter((child) => mentions(prompt, child.name!));
  return mentioned.length === 1 ? mentioned[0].path : undefined;
}
