// Parity driver for the host-loop P2 fixture: the same operations under
// Node.js and as a scriptc executable. Lines are compared against the
// host-loop probe's log (the probe's phase labels and the timer are
// filtered out, since the timer's race with the read is host-dependent).
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bigRead, drain, io } from "./lib.ts";

const dir = await mkdtemp(join(tmpdir(), "scriptc-hio-node-"));
await io(dir);
drain();
await bigRead(dir);
drain();
