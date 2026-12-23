// Callback fs.copyFile handles COPYFILE_FICLONE, COPYFILE_FICLONE_FORCE,
// COPYFILE_EXCL and their mode validation like the sync and promise forms.
import {
  constants,
  copyFile,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const log: string[] = [];
const roots: Array<[string, string]> = [];
const dir = mkdtempSync(join(tmpdir(), "scriptc-copyfile-cb-"));
roots.push([dir, "<dir>"]);
const src = join(dir, "src.txt");
writeFileSync(src, "payload");

function normalized(text: string): string {
  let result = text;
  for (const [root, label] of roots) result = result.split(root).join(label);
  return result;
}

function copyCallback(
  srcPath: string,
  destPath: string,
  mode?: number,
): Promise<NodeJS.ErrnoException | null> {
  return new Promise((resolve) => {
    if (mode === undefined) copyFile(srcPath, destPath, (error) => resolve(error));
    else copyFile(srcPath, destPath, mode, (error) => resolve(error));
  });
}

function record(label: string, error: NodeJS.ErrnoException | null): void {
  if (error === null) {
    log.push(`${label} ok`);
    return;
  }
  log.push(
    `${label} ${error.name} ${error.code} ${error.errno} ${error.syscall} ${normalized(error.message)}`,
  );
}

function modeError(label: string, mode: unknown): void {
  try {
    copyFile(src, join(dir, "mode.txt"), mode as number, (error) => {
      record(`${label} callback`, error);
    });
    log.push(`${label} no throw`);
  } catch (error) {
    const err = error as Error & { code?: string };
    log.push(`${label} ${err.name} ${err.code} ${err.message}`);
  }
}

async function main(): Promise<void> {
  const dest = join(dir, "dest.txt");
  record("ficlone missing", await copyCallback(src, dest, constants.COPYFILE_FICLONE));
  log.push(`ficlone content ${readFileSync(dest, "utf8")} ${statSync(dest).size}`);

  writeFileSync(dest, "old");
  record("ficlone existing", await copyCallback(src, dest, constants.COPYFILE_FICLONE));
  log.push(`ficlone overwrite ${readFileSync(dest, "utf8")}`);

  record("excl existing", await copyCallback(src, dest, constants.COPYFILE_EXCL));
  record(
    "ficlone excl existing",
    await copyCallback(src, dest, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL),
  );
  const fresh = join(dir, "fresh.txt");
  record(
    "ficlone excl missing",
    await copyCallback(src, fresh, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL),
  );
  log.push(`ficlone excl content ${readFileSync(fresh, "utf8")}`);

  const stored = copyFile;
  const storedDest = join(dir, "stored.txt");
  const storedError = await new Promise<NodeJS.ErrnoException | null>((resolve) =>
    stored(src, storedDest, constants.COPYFILE_FICLONE, (error) => resolve(error)),
  );
  record("stored ficlone", storedError);
  log.push(`stored content ${readFileSync(storedDest, "utf8")}`);

  modeError("mode nan", Number.NaN);
  modeError("mode infinity", Number.POSITIVE_INFINITY);
  modeError("mode string", "2");
  modeError("mode 8", 8);
  writeFileSync(join(dir, "mode.txt"), "old");
  record("mode 7.9", await copyCallback(src, join(dir, "mode.txt"), 7.9));

  if (existsSync("/dev/shm")) {
    let shm: string | null = null;
    try {
      shm = mkdtempSync("/dev/shm/scriptc-copyfile-cb-");
    } catch {
      shm = null;
    }
    if (shm === null) {
      log.push("clone-force skip");
    } else {
      roots.push([shm, "<shm>"]);
      const shmSrc = join(shm, "src.txt");
      const shmDest = join(shm, "dest.txt");
      writeFileSync(shmSrc, "shm-payload");
      record("shm ficlone", await copyCallback(shmSrc, shmDest, constants.COPYFILE_FICLONE));
      log.push(`shm ficlone content ${readFileSync(shmDest, "utf8")}`);
      rmSync(shmDest);
      record(
        "shm force missing",
        await copyCallback(shmSrc, shmDest, constants.COPYFILE_FICLONE_FORCE),
      );
      writeFileSync(shmDest, "old");
      record(
        "shm force excl existing",
        await copyCallback(
          shmSrc,
          shmDest,
          constants.COPYFILE_FICLONE_FORCE | constants.COPYFILE_EXCL,
        ),
      );
      rmSync(shm, { recursive: true, force: true });
    }
  } else {
    log.push("clone-force skip");
  }

  rmSync(dir, { recursive: true, force: true });
  for (const line of log) console.log(line);
}

void main();
