import { shout } from "sub-only-dep/sub";

/** A subpath import from a package that exports only subpaths and has no "."
 * entry at all: Node resolves it, so the --strict selection must probe the
 * imported specifier instead of requiring the package root to resolve. */
export function louderOnly(value: string): string {
  return shout(value);
}
