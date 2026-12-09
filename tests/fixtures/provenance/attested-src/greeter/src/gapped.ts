import { shout } from "plain-dep/missing";

/** An unexported subpath of a declaration-less package: Node rejects the
 * import (ERR_PACKAGE_PATH_NOT_EXPORTED), so the --strict selection must
 * leave the specifier unresolved instead of binding it to the package root. */
export function gapped(value: string): string {
  return shout(value);
}
