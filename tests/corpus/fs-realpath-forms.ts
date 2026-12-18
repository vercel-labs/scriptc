// realpath and realpathSync, all forms: a plain call, the encoding
// options that make the result a Buffer, the string encoding, the .native
// twins, the callback forms, fsPromises.realpath, and the errors a missing
// path and an unknown encoding raise.
import {
  mkdtempSync,
  realpath,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { realpath as fspRealpath } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const dir = mkdtempSync(join(tmpdir(), "scr-realpath-"));
const real = join(dir, "real.txt");
writeFileSync(real, "x");
const link = join(dir, "link.txt");
symlinkSync(real, link);
const log: string[] = [];
log.push(`sync ${realpathSync(link) === real}`);
log.push(`plain ${realpathSync(real) === real}`);
const buf: Buffer = realpathSync(link, { encoding: "buffer" });
log.push(`buffer ${buf.toString() === real}`);
const str: string = realpathSync(link, "utf8");
log.push(`str ${str === real}`);
log.push(`native ${realpathSync.native(link) === real}`);
try {
  realpathSync(join(dir, "missing"));
  log.push("missing ok");
} catch (err: any) {
  log.push(`missing ${err.code}`);
}
try {
  realpathSync(link, "nope" as BufferEncoding);
  log.push("encoding ok");
} catch (err: any) {
  log.push(`encoding ${err.code} ${err.name}`);
}
realpath(link, (e, p) => {
  log.push(`cb ${e === null} ${p === real}`);
  realpath.native(link, (e2, p2) => {
    log.push(`cb native ${e2 === null} ${p2 === real}`);
    fspRealpath(link).then((p3) => {
      log.push(`promise ${p3 === real}`);
      for (const l of log) console.log(l);
      rmSync(dir, { recursive: true, force: true });
    });
  });
});
