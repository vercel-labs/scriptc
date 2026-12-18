import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, test } from "vitest";
import { EXECUTABLE_RUNTIME_SOURCES } from "../../compiler/src/backend/native-toolchain.js";

const execFileAsync = promisify(execFile);
const sanitize = process.env["SCRIPTC_SAN"] === "1";

// The fixture includes scr_dns_resolve.c itself, and links the units that unit
// installs into or reaches: the dgram unit's loop hooks and poller, the handle
// class table the constructor boxes its resolver in, the listener and assert
// helpers those units call, and the IDNA tables a query name is converted
// through (libunicode's tables come from the vendored libregexp slice).
const GATED_SOURCES = [
  "scr_dns_resolve.c",
  "scr_dgram.c",
  "scr_net.c",
  "scr_idna.c",
  "scr_regex.c",
  "scr_inspect.c",
  "scr_util_style.c",
  "scr_async_dyn.c",
  "scr_events.c",
  "scr_dyn_handle.c",
  "scr_dyn_handle_class.c",
  "scr_stream_defaults.c",
  "scr_assert.c",
  // The fixture builds a transparent Proxy, so it links the unit a program that
  // can create one links, and installs its table (scr_dyn_proxy_ops.h).
  "scr_dyn_proxy_ops.c",
];
const VENDOR_SOURCES = ["libregexp.c", "libunicode.c"];
const POLLER_BACKENDS = ["scr_loop_kqueue.c", "scr_loop_epoll.c", "scr_loop_wsapoll.c"];

let dir = "";
let bin = "";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "scriptc-dns-resolver-options-"));
  bin = join(dir, "dns-resolver-options");
  const srcDir = import.meta.dirname;
  const vendorDir = join(srcDir, "../vendor/quickjs-ng");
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
      "-I",
      srcDir,
      "-I",
      vendorDir,
      join(srcDir, "scr_dns_resolve.test.c"),
      ...[...EXECUTABLE_RUNTIME_SOURCES, ...GATED_SOURCES, ...POLLER_BACKENDS].map((name) =>
        join(srcDir, name),
      ),
      ...VENDOR_SOURCES.map((name) => join(vendorDir, name)),
      ...(process.platform === "linux" ? ["-lm"] : []),
      "-o",
      bin,
    ],
    { maxBuffer: 64 << 20 },
  );
});

afterAll(async () => {
  if (dir !== "") await rm(dir, { recursive: true, force: true });
});

test("dns Resolver validates each member off its own { ...options } copy", async () => {
  const result = await execFileAsync(bin, { maxBuffer: 64 << 20 });
  expect(result.stdout).toBe(
    [
      "own-key order threw=0 handle=1 code=- message=- order=maxTimeout,tries,timeout,other,maxTimeout,tries,timeout,other,maxTimeout,tries,timeout,other reads=timeout=3,tries=3,maxTimeout=3,other=3 ok",
      "promises own-key order threw=0 handle=1 code=- message=- order=maxTimeout,tries,timeout,other,maxTimeout,tries,timeout,other,maxTimeout,tries,timeout,other reads=timeout=3,tries=3,maxTimeout=3,other=3 ok",
      "unrelated getter throws threw=1 handle=0 code=- message=to-boom order=other reads=timeout=0,tries=0,maxTimeout=0,other=1 ok",
      "promises unrelated getter throws threw=1 handle=0 code=- message=to-boom order=other reads=timeout=0,tries=0,maxTimeout=0,other=1 ok",
      'tries getter zero threw=1 handle=0 code=ERR_OUT_OF_RANGE message=The value of "options.tries" is out of range. It must be >= 1 && <= 2147483647. Received 0 order=timeout,tries,maxTimeout,timeout,tries,maxTimeout reads=timeout=2,tries=2,maxTimeout=2,other=0 ok',
      'promises tries getter zero threw=1 handle=0 code=ERR_OUT_OF_RANGE message=The value of "options.tries" is out of range. It must be >= 1 && <= 2147483647. Received 0 order=timeout,tries,maxTimeout,timeout,tries,maxTimeout reads=timeout=2,tries=2,maxTimeout=2,other=0 ok',
      'maxTimeout getter negative threw=1 handle=0 code=ERR_OUT_OF_RANGE message=The value of "options.maxTimeout" is out of range. It must be >= 0 && <= 4294967295. Received -1 order=timeout,tries,maxTimeout,timeout,tries,maxTimeout,timeout,tries,maxTimeout reads=timeout=3,tries=3,maxTimeout=3,other=0 ok',
      'tries getter second read threw=1 handle=0 code=ERR_OUT_OF_RANGE message=The value of "options.tries" is out of range. It must be >= 1 && <= 2147483647. Received 0 order=tries,tries reads=timeout=0,tries=2,maxTimeout=0,other=0 ok',
      'promises tries getter second read threw=1 handle=0 code=ERR_OUT_OF_RANGE message=The value of "options.tries" is out of range. It must be >= 1 && <= 2147483647. Received 0 order=tries,tries reads=timeout=0,tries=2,maxTimeout=0,other=0 ok',
      "inherited only threw=0 handle=1 code=- message=- order= reads=timeout=0,tries=0,maxTimeout=0,other=0 ok",
      "non-enumerable accessor threw=0 handle=1 code=- message=- order= reads=timeout=0,tries=0,maxTimeout=0,other=0 ok",
      "data members threw=0 handle=1 code=- message=- order= reads=timeout=0,tries=0,maxTimeout=0,other=0 ok",
      "no options threw=0 handle=1 code=- message=- order= reads=timeout=0,tries=0,maxTimeout=0,other=0 ok",
      "number options threw=0 handle=1 code=- message=- order= reads=timeout=0,tries=0,maxTimeout=0,other=0 ok",
      "handle options threw=0 handle=1 code=- message=- order= reads=timeout=0,tries=0,maxTimeout=0,other=0 ok",
      "string options threw=0 handle=1 code=- message=- order= reads=timeout=0,tries=0,maxTimeout=0,other=0 ok",
      "promises string options threw=0 handle=1 code=- message=- order= reads=timeout=0,tries=0,maxTimeout=0,other=0 ok",
      "proxy options threw=0 handle=1 code=- message=- order= reads=timeout=0,tries=0,maxTimeout=0,other=0 ok",
      "promises proxy options threw=0 handle=1 code=- message=- order= reads=timeout=0,tries=0,maxTimeout=0,other=0 ok",
      "dns Resolver option getter checks passed",
    ].join("\n") + "\n",
  );
  expect(result.stderr).toBe("");
});
