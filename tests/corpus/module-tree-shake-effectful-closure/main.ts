// The package index imports a forwarder for its side effects; the forwarder
// itself only imports a module that writes. Node evaluates all three, so the
// effect line prints before the used export is read.

import { used } from "fixturepkg";

console.log(used());
