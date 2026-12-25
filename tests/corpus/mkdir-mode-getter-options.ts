/* `fs.mkdirSync` reads its options through the checked view. An options
 * object whose `mode` is a getter and that is serialized by JSON.stringify
 * elsewhere reaches the reader from the `toJSON` getter's body, after the
 * class's view accessor table was emitted for JSON.stringify alone. The
 * table must grow then: with `mode` missing, the directory is created with
 * the default 0o777 & ~umask instead of 0o700. */
import { mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

const target = join(process.env["TMPDIR"] ?? "/tmp", `scriptc-mkdir-mode-${process.pid}`);

class Options {
  requested: number;

  constructor(requested: number) {
    this.requested = requested;
  }

  get mode(): number {
    return this.requested;
  }

  // Serializing the options object is what emits a view table for the class
  // before the directory is made.
  get toJSON(): string {
    return "options";
  }
}

class Job {
  get toJSON(): () => unknown {
    return () => {
      rmSync(target, { recursive: true, force: true });
      mkdirSync(target, new Options(0o700));
      const created = statSync(target).mode & 0o777;
      rmSync(target, { recursive: true, force: true });
      return { mode: created.toString(8) };
    };
  }
}

const job: any = new Job();
console.log(JSON.stringify(job));
