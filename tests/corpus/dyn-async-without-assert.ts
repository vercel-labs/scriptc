// A program that links the checked-dynamic promise unit (a perf_hooks
// user-timing call) and no assert call. The unit's assert.rejects support
// calls into the assert unit, which this program does not link, so a
// sanitized build must still drop that code.
import { performance } from "node:perf_hooks";

performance.mark("start");
console.log(performance.getEntriesByName("start").length);
