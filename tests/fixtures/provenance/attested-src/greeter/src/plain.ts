import { shout } from "plain-dep";

/** A value import of a published package that ships no declarations of its
 * own: the --strict provenance selection must compile its JavaScript anyway
 * (the declarations only type the importer). */
export function louder(value: string): string {
  return shout(value);
}
