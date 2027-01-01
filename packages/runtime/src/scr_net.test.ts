import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

// The fixture includes scr_net.c itself so its chmod stub can fail the step
// after bind(); the executable lane's units link beside it, plus the two this
// listen path reaches through them (the handle dispatch its listener lists
// fire through, and the stream default high-water mark), and the poller
// backends (each backend TU is empty off its platform).
const EXTRA_SOURCES = ["scr_dyn_handle.c", "scr_stream_defaults.c"];
const POLLER_BACKENDS = ["scr_loop_kqueue.c", "scr_loop_epoll.c", "scr_loop_wsapoll.c"];

// The socket-file cases are the Unix listen path's: on Windows a path becomes
// a named pipe, which bind() creates nothing for and chmod never reaches.
test.skipIf(process.platform === "win32")(
  "a post-bind failure removes the socket file it was bound to",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "scriptc-net-listen-"));
    try {
      const bin = join(dir, "net-listen");
      await execFileAsync(
        "clang",
        [
          "-std=c11",
          "-O1",
          "-Wall",
          "-Wextra",
          "-Wno-deprecated-declarations",
          "-pthread",
          ...(sanitize ? ["-fsanitize=address,undefined", "-DSCR_RC_AUDIT"] : []),
          ...(process.platform === "linux" ? ["-D_GNU_SOURCE"] : []),
          join(import.meta.dirname, "scr_net.test.c"),
          ...[...EXECUTABLE_RUNTIME_SOURCES, ...EXTRA_SOURCES, ...POLLER_BACKENDS].map((name) =>
            join(import.meta.dirname, name),
          ),
          ...(process.platform === "linux" ? ["-lm"] : []),
          "-o",
          bin,
        ],
        { maxBuffer: 64 << 20 },
      );
      const result = await execFileAsync(bin);
      expect(result.stdout).toBe(
        "listen null port writes 0 into the caller's options: ok\n" +
          "listen null port runs the setter and keeps the accessor: ok (writes 1, value 0)\n" +
          "listen null port reads the port back through its getter: ok\n" +
          "listen null port refuses a read-only port: ok\n" +
          "a failed post-bind chmod removes the socket file and throws its errno\n" +
          "a successful post-bind chmod listens with Node's mode, and close removes the file\n" +
          "umask 0200 cannot keep the stage directory from binding\n" +
          "a full-width destination listens and takes a client at Node's mode\n" +
          "a destination directory with no staging room still listens at Node's mode\n" +
          "a staging directory that cannot be created defers its error and leaves nothing\n" +
          "a staging directory the attempt cannot accept is left in place\n" +
          "a bind that fails leaves an entry it did not create\n" +
          "a shared destination directory keeps a staging name it cannot prove\n" +
          "a sticky destination directory removes the staging name it created\n" +
          "a taken staging name is drawn again\n" +
          "a symlink at the destination is EADDRINUSE and keeps its target's mode\n" +
          "a taken destination keeps the occupied socket file and defers its error\n" +
          "a name with no directory stages beside it, and a trailing slash names a directory\n" +
          "staged chmod uses AT_SYMLINK_NOFOLLOW and refuses symlinks\n",
      );
      expect(result.stderr).toBe("");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);
