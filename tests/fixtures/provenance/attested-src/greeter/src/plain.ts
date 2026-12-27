import { shout } from "plain-dep";
import { shout as shoutSub } from "plain-dep/sub";

/** A value import of a published package that ships no declarations of its
 * own: the --strict provenance selection must compile its JavaScript anyway
 * (the declarations only type the importer). */
export function louder(value: string): string {
  return shout(value);
}

/** A subpath import of the same declaration-less package: its own entry
 * must answer the import even though the root exports the same name. */
export function louderSub(value: string): string {
  return shoutSub(value);
}
