// realpath and realpathSync, the option objects: every form of the call: a plain call, the encoding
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
const inherited = Object.create({ encoding: "buffer" });
log.push(`inherited ${Buffer.isBuffer(realpathSync(link, inherited as any))}`);
const accessor = { get encoding() { return "buffer"; } };
log.push(`accessor ${Buffer.isBuffer(realpathSync(link, accessor as any))}`);
const inheritedAccessor = Object.create({ get encoding() { return "buffer"; } });
log.push(`inherited accessor ${Buffer.isBuffer(realpathSync(link, inheritedAccessor as any))}`);
let accessorThrew = "no";
try {
  realpathSync(link, { get encoding(): any { throw new Error("option getter"); } } as any);
} catch (err: any) {
  accessorThrew = err.message;
}
log.push(`accessor throw ${accessorThrew}`);
let accessorReads = 0;
const countedAccessor = {
  get encoding() {
    accessorReads += 1;
    return "buffer";
  },
};
log.push(`accessor reads ${Buffer.isBuffer(realpathSync(link, countedAccessor as any))} ${accessorReads}`);
let utf8Reads = 0;
const countedUtf8 = {
  get encoding() {
    utf8Reads += 1;
    return "utf8";
  },
};
log.push(`utf8 reads ${typeof realpathSync(link, countedUtf8 as any)} ${utf8Reads}`);
let nativeReads = 0;
const countedNative = {
  get encoding() {
    nativeReads += 1;
    return "buffer";
  },
};
log.push(`native reads ${Buffer.isBuffer(realpathSync.native(link, countedNative as any))} ${nativeReads}`);
const setterOnly = { set encoding(_v: string) {} };
log.push(`setter-only ${typeof realpathSync(link, setterOnly as any)}`);
let syncThrowCode = "none";
try {
  realpathSync(link, { get encoding(): any { throw Object.assign(new Error("boom"), { code: "EBOOM" }); } } as any);
} catch (err: any) {
  syncThrowCode = `${err.code} ${err.message}`;
}
log.push(`sync throw code ${syncThrowCode}`);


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
    fspRealpath(link)
      .then((p3) => {
        log.push(`promise ${p3 === real}`);
        return fspRealpath(link, { get encoding() { return "buffer"; } } as any);
      })
      .then((p4) => {
        log.push(`promise accessor ${Buffer.isBuffer(p4)}`);
        let reads = 0;
        return fspRealpath(
          link,
          {
            get encoding() {
              reads += 1;
              return "buffer";
            },
          } as any,
        ).then((p5) => log.push(`promise reads ${Buffer.isBuffer(p5)} ${reads}`));
      })
      .then(() =>
        fspRealpath(
          link,
          {
            get encoding(): any {
              throw Object.assign(new Error("boom"), { code: "EBOOM" });
            },
          } as any,
        ).then(
          () => log.push("promise throw none"),
          (err: any) => log.push(`promise throw ${err.code} ${err.message}`),
        ),
      )
      .then(() => {
        for (const l of log) console.log(l);
        rmSync(dir, { recursive: true, force: true });
      });
  });
});
