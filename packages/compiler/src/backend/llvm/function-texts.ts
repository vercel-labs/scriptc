/* A large module's function texts kept on disk while the module emits. */
import { closeSync, mkdtempSync, openSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FileTextPart } from "../../text-parts.js";
import { alignFunctionText } from "./function-alignment.js";

/** The stores whose temporary files may still be on disk: a build that ends
 * without writing its parts (an error, a cached artifact, a pass that reads
 * the text from the parts) removes them at exit. */
const live: FunctionTexts[] = [];
let hooked = false;

function removeAll(): void {
  for (const texts of live.splice(0)) texts.dispose();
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
    rmSync(this.dir, { recursive: true, force: true });
    const at = live.indexOf(this);
    if (at >= 0) live.splice(at, 1);
  }
}
