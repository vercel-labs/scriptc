/** Declared or inherited method-like names over a class inheritance graph,
 * answered without storing an inherited name set per class.
 *
 * A store that keeps each class's full inherited set copies its superclass's
 * set at every link: a linear chain whose classes each declare one unique
 * member then retains 1 + 2 + … + depth names, which is quadratic in a graph
 * that is itself linear. This index keeps each class's own declarations and
 * the superclass/subclass links only, so retained names stay linear in the
 * graph, and a name query walks the subclasses of the classes that declare it
 * and allocates just its answer.
 *
 * Only the roots and their ancestors are indexed. Nothing outside that set can
 * be inherited by a root, so a class outside it can neither contribute a name
 * nor change an answer. The walk is cycle-safe: unchecked JavaScript may
 * declare `class A extends A {}`, or a longer cycle, in code the program never
 * runs. A class whose heritage leads into a cycle inherits the cycle's names,
 * and the cycle inherits none of that class's own.
 *
 * The index is built on the first query, so a program whose census needs no
 * ancestry answer pays nothing for it. */
export interface MethodNameAncestry<T> {
  /** The roots that declare or inherit the method-like `name`, and every class
   * between them and a declaration (each class once). */
  holdersOf(name: string): ReadonlySet<T>;
  /** The method-like names the index stores: each indexed class's own
   * declarations, never an ancestor's names copied onto a subclass. A
   * regression that stores inherited sets per class raises this far above the
   * graph's own declarations. */
  readonly retainedNameCount: number;
}

export function methodNameAncestry<T>(
  roots: readonly T[],
  baseOf: (node: T) => T | undefined,
  ownNames: (node: T) => readonly string[],
): MethodNameAncestry<T> {
  /** Each indexed class's own method-like names, by declaring class. */
  const declarers = new Map<string, T[]>();
  /** Direct subclasses of each indexed class, so a query descends from a
   * declaration to every class that inherits it. */
  const children = new Map<T, T[]>();
  let built = false;
  let retainedNameCount = 0;
  const build = (): void => {
    if (built) return;
    built = true;
    const indexed = new Set<T>();
    const pending = [...roots];
    while (pending.length > 0) {
      const node = pending.pop()!;
      if (indexed.has(node)) continue;
      indexed.add(node);
      for (const name of ownNames(node)) {
        const declaring = declarers.get(name);
        if (declaring === undefined) declarers.set(name, [node]);
        else declaring.push(node);
        retainedNameCount++;
      }
      const base = baseOf(node);
      if (base === undefined) continue;
      const subclasses = children.get(base);
      if (subclasses === undefined) children.set(base, [node]);
      else subclasses.push(node);
      pending.push(base);
    }
  };
  return {
    holdersOf(name: string): ReadonlySet<T> {
      build();
      const holders = new Set<T>(declarers.get(name) ?? []);
      const pending = [...holders];
      while (pending.length > 0) {
        const node = pending.pop()!;
        for (const subclass of children.get(node) ?? [])
          if (!holders.has(subclass)) {
            holders.add(subclass);
            pending.push(subclass);
          }
      }
      return holders;
    },
    get retainedNameCount(): number {
      build();
      return retainedNameCount;
    },
  };
}
