/** The classes a reverse map of superclass edges reaches from `className`.
 *
 * The compiler's own map lists a class under every name `isSubclassOf`
 * recognizes as its superclass: its bases along the `base` chain and each
 * generic family. Two of those names can lead to the same class, so the walk
 * prunes a name before pushing its children — a path that reconverges must not
 * be explored again, or the walk grows with the number of paths (which is
 * exponential in the depth of a chain whose links carry two names) instead of
 * with the number of classes. */
export function descendantClasses(
  children: ReadonlyMap<string, readonly string[]>,
  className: string,
): string[] {
  const out: string[] = [];
  const seen = new Set<string>([className]);
  const stack = [...(children.get(className) ?? [])];
  while (stack.length > 0) {
    const name = stack.pop()!;
    if (seen.has(name)) continue;
    seen.add(name);
    out.push(name);
    for (const child of children.get(name) ?? []) stack.push(child);
  }
  return out;
}
