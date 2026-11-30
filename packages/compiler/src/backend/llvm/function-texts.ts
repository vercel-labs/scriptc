/* A large module's function texts kept on disk while the module emits. */
import { closeSync, lstatSync, mkdtempSync, openSync, rmSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type FileTextPart, setTemporaryDirectoryReleaser } from "../../text-parts.js";
import { alignFunctionText } from "./function-alignment.js";

/** The stores whose temporary files may still be on disk: a build that ends
 * without writing its parts (an error, a cached artifact, a pass that reads
 * the text from the parts) removes them at exit. */
const live: FunctionTexts[] = [];
/** Each store whose directory has not been released, with the device and inode
 * it was created as: the exit cleanup removes a directory only while it is
 * still that directory, never a path something else has taken since. */
const owned = new Map<string, { dev: number; ino: number }>();

/** Whether `dir` is still the directory recorded as `identity` (not a link,
 * not a replacement). */
function stillOwned(dir: string, identity: { dev: number; ino: number }): boolean {
  const info = lstatSync(dir, { throwIfNoEntry: false });
  return (
    info !== undefined &&
    info.isDirectory() &&
    !info.isSymbolicLink() &&
    info.dev === identity.dev &&
    info.ino === identity.ino
  );
}

// A release removes a directory once: the release says so, and the exit
// cleanup no longer knows the path.
setTemporaryDirectoryReleaser((dir) => {
  const identity = owned.get(dir);
  if (identity === undefined) return false;
  owned.delete(dir);
  return stillOwned(dir, identity);
});
let hooked = false;

function removeAll(): void {
  for (const texts of live.splice(0)) texts.dispose();
  for (const [dir, identity] of [...owned]) {
    owned.delete(dir);
    if (stillOwned(dir, identity)) rmSync(dir, { recursive: true, force: true });
  }
}

/** A module's function texts in a temporary file: each text is written as it
 * is emitted, and only its byte range stays on the heap. On a large program
 * the text is most of the memory a build holds while it emits (940 MB of the
 * compiler's own program), and the whole-module passes read it back a text at
 * a time instead. The texts are stored aligned (`alignFunctionText`), so the
 * final alignment pass skips them. */
export class FunctionTexts {
  private readonly dir: string;
  private readonly file: string;
  private fd: number;
  private size = 0;

  constructor() {
    this.dir = mkdtempSync(join(tmpdir(), "scriptc-emit-text-"));
    this.file = join(this.dir, "functions.ll");
    this.fd = openSync(this.file, "w");
    const info = statSync(this.dir);
    owned.set(this.dir, { dev: info.dev, ino: info.ino });
    live.push(this);
    if (!hooked) {
      hooked = true;
      try {
        process.once("exit", removeAll);
      } catch {
        // A host without process events releases the file when it is written.
      }
    }
  }

  /** Writes `text` after the texts already stored, and answers its range. */
  add(text: string): FileTextPart {
    const bytes = Buffer.from(alignFunctionText(text), "utf8");
    for (let offset = 0; offset < bytes.length;) {
      offset += writeSync(this.fd, bytes, offset, bytes.length - offset);
    }
    const part: FileTextPart = {
      file: this.file,
      offset: this.size,
      length: bytes.length,
      temporary: true,
    };
    this.size += bytes.length;
    return part;
  }

  /** Stops writing: every text the module keeps is in the file. */
  finish(): void {
    if (this.fd < 0) return;
    closeSync(this.fd);
    this.fd = -1;
  }

  /** Removes the file (and stops writing). */
  dispose(): void {
    this.finish();
    const identity = owned.get(this.dir);
    owned.delete(this.dir);
    if (identity !== undefined && stillOwned(this.dir, identity))
      rmSync(this.dir, { recursive: true, force: true });
    const at = live.indexOf(this);
    if (at >= 0) live.splice(at, 1);
  }
}
