// A receiver that bottoms out in a call is not the module's own object: its
// webcrypto and subtle members keep the ordinary lane, so the wrapper's own
// methods run and a builtin-typed value is refused rather than replaced.
import * as crypto from "node:crypto";

function factory(): typeof crypto {
  return crypto;
}

const s = factory().webcrypto.subtle;
s.digest("SHA-256", new Uint8Array([1]));
