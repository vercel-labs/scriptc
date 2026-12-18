import { label } from "greeter-dep";

/** A value import of a package installed only under the app: the mapped
 * source lives in its attested tree, which has no node_modules, so the
 * --strict lane resolves greeter-dep in the app's realm and compiles its
 * shipped JavaScript (typed by the app's declarations). */
export function describe(value: string): string {
  return label(value);
}
