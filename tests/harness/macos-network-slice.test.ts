import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { load } from "js-yaml";
import { expect, test } from "vitest";
import { macosNetworkCases, macosNetworkCaseList } from "../../scripts/ci/macos-network-cases.mjs";

const root = new URL("../../", import.meta.url).pathname;

/** Exactly the keys tests/harness/shard.ts gives a corpus program: a flat entry file, or a package
 * directory's main entry. */
function isCorpusEntry(name: string): boolean {
  if (/^main\.(ts|js|mjs|cjs)$/.test(name.split("/").at(-1) ?? "")) {
    return existsSync(join(root, "tests/corpus", name));
  }
  return !name.includes("/") && existsSync(join(root, "tests/corpus", name));
}

test("every macOS network slice case is a corpus entry program", () => {
  expect(macosNetworkCases.length).toBeGreaterThan(100);
  expect(new Set(macosNetworkCases).size).toBe(macosNetworkCases.length);
  for (const name of macosNetworkCases) expect(isCorpusEntry(name), name).toBe(true);
  expect(macosNetworkCaseList()).toBe(macosNetworkCases.join(","));
});

test("the slice covers every regression the full-tier macOS artifact lane caught", () => {
  // Run 46913901094, artifact shards 1,2,3,4,9,10: HTTP/2 timeouts/close/stream
  // iteration, an IPC disconnect order, an HTTP client early-response write,
  // and the net server block list. All nine are pinned so an entry cannot be
  // dropped from the list silently.
  for (const name of [
    "http2-client-stream-async-iteration.ts",
    "http-client-early-response-upload.ts",
    "http2-session-local-window.ts",
    "http2-server-close.ts",
    "http2-server-timeout-once.ts",
    "http2-server-timeout-capture.ts",
    "process-ipc-surface/main.ts",
    "http2-server-stream-abort.ts",
    "net-create-server-array-block-list.ts",
  ])
    expect(macosNetworkCases).toContain(name);
  expect(macosNetworkCases.toSorted()).toEqual([
    "2260-http2-constants.cjs",
    "2689-http-server-timeout-properties.ts",
    "2946-child-fork-ipc/main.ts",
    "2948-child-fork-eof-callback/main.ts",
    "2949-child-fork-default/main.mjs",
    "2963-child-fork-dispatch/main.ts",
    "2977-http-static-incoming-timeout.ts",
    "2978-http-static-client-timeout.ts",
    "2979-http-static-server-timeout.ts",
    "2980-http-static-server-timeout-default.ts",
    "2987-http-static-timeout-errors.ts",
    "2989-http-static-response-timeout-handled.ts",
    "2990-http-static-request-timeout-handled.ts",
    "5060-child-fork-exit-after-messages/main.ts",
    "5061-child-fork-local-disconnect/main.ts",
    "5062-child-fork-message-before-eof/main.ts",
    "5275-http-end-callback-order.ts",
    "5408-http-unread-request-end.ts",
    "5409-http-held-request-body.ts",
    "5559-http-expect-header.ts",
    "5560-http-response-framing.ts",
    "5563-http-keep-alive-timeout.ts",
    "5564-http-request-signal.ts",
    "7282-http2-once-add-listener.ts",
    "7287-http-held-request-backpressure.ts",
    "7386-als-child-fork-events/main.mjs",
    "7387-als-http2-events.mjs",
    "7388-als-http2-compat-events.mjs",
    "7389-als-http2-secure-events.mjs",
    "8290-child-channel-members/main.ts",
    "8785-process-ipc-absent.mjs",
    "8806-process-ipc-absent-typed.ts",
    "8857-http2-header-checks.ts",
    "8865-child-fork-nul-arguments/main.ts",
    "8968-http-request-framing.ts",
    "9471-child-output-order-ready.ts",
    "9472-child-output-order-registered.ts",
    "9473-child-output-order-large.ts",
    "9474-child-output-order-held.ts",
    "child-channel-control/main.ts",
    "child-channel-null-after-exit/main.ts",
    "child-channel-ref-after-disconnect/main.ts",
    "child-channel-unref-loop/main.ts",
    "child-fork-ipc-explicit-ref/main.js",
    "child-fork-ipc-explicit-unref/main.js",
    "child-fork-ipc-listeners-unref/main.js",
    "child-fork-ipc-once-reregister/main.js",
    "child-fork-ipc-record-message/main.ts",
    "child-fork-listener-removal/main.js",
    "child-fork-send-arguments/main.ts",
    "child-fork-spawn-failure/main.ts",
    "child-fork-unref-disconnect/main.ts",
    "cluster-fork-in-send-callback.cjs",
    "cluster-fork-lifecycle.cjs",
    "cluster-fork-sole-owner-to-primitive/main.cjs",
    "cluster-fork-throwing-settings.cjs",
    "compat-errors-http2-controls.mjs",
    "compat-http2-abort.mjs",
    "compat-http2-basics.mjs",
    "compat-http2-basics.ts",
    "compat-http2-compat-members.mjs",
    "compat-http2-connect-listener.ts",
    "compat-http2-event-order.mjs",
    "compat-http2-headers.mjs",
    "compat-http2-ping-settings.mjs",
    "compat-http2-settings.mjs",
    "compat-http2-state.mjs",
    "http-client-early-response-upload.ts",
    "http2-allow-http1-check-continue.ts",
    "http2-allow-http1-stream-reads.ts",
    "http2-altsvc-dyn-listeners.ts",
    "http2-altsvc-origin.ts",
    "http2-check-continue.ts",
    "http2-client-connect-pseudo-rules.ts",
    "http2-client-request-header-rules.ts",
    "http2-client-response-field-rules.ts",
    "http2-client-stream-async-iteration.ts",
    "http2-client-stream-iteration-edges.ts",
    "http2-client-stream-iteration-end-listener.ts",
    "http2-compat-connect-typed-head.ts",
    "http2-compat-connect-untyped.mjs",
    "http2-compat-connect-url.ts",
    "http2-compat-request-state.ts",
    "http2-compat-trailers.ts",
    "http2-compat-write-callbacks.ts",
    "http2-compat-writehead-header-map.ts",
    "http2-connect-no-listener.ts",
    "http2-connection-credit.ts",
    "http2-file-backpressure.ts",
    "http2-goaway-last-stream.ts",
    "http2-goaway-opaque.ts",
    "http2-goaway-two-stage.ts",
    "http2-handshake-max-concurrent-streams.ts",
    "http2-handshake-max-session-memory.ts",
    "http2-handshake-settings.ts",
    "http2-held-session-types.ts",
    "http2-informational.ts",
    "http2-iter-parked-teardown.ts",
    "http2-nonterminal-trailers.ts",
    "http2-origin-frame-size.ts",
    "http2-perform-handshake-connect.ts",
    "http2-perform-handshake-options-throw.ts",
    "http2-perform-handshake-paused.ts",
    "http2-perform-handshake-socket-bound.ts",
    "http2-perform-handshake-upgrade-repeat.ts",
    "http2-perform-handshake-upgrade.ts",
    "http2-perform-handshake.ts",
    "http2-raw-stream-unhandled-error.ts",
    "http2-request-body-aborted-late-iteration.ts",
    "http2-request-body-destroy.ts",
    "http2-request-body-mid-chunk-disconnect.ts",
    "http2-request-body-premature-close.ts",
    "http2-request-destroy-iterate-after.ts",
    "http2-request-destroy.ts",
    "http2-respond-with-file/main.ts",
    "http2-send-trailers-destroyed.ts",
    "http2-send-trailers-shapes.ts",
    "http2-server-close-late-stream.ts",
    "http2-server-close.ts",
    "http2-server-extended-connect.ts",
    "http2-server-header-rules.ts",
    "http2-server-malformed-request.ts",
    "http2-server-session-exit.ts",
    "http2-server-stream-abort.ts",
    "http2-server-timeout-capture.ts",
    "http2-server-timeout-once.ts",
    "http2-server-timeout-rearm.ts",
    "http2-server-timeout-settle.ts",
    "http2-server-trailer-field-rules.ts",
    "http2-server-trailer-rejection.ts",
    "http2-server-trailer-survival.ts",
    "http2-session-close-request-complete.ts",
    "http2-session-controls.ts",
    "http2-session-error.ts",
    "http2-session-handshake-timeout.ts",
    "http2-session-lifecycle.ts",
    "http2-session-local-window.ts",
    "http2-session-memory-limit.ts",
    "http2-session-properties.ts",
    "http2-session-timer-transport-close.ts",
    "http2-settings-before-connect.ts",
    "http2-settings-max-frame-reduce.ts",
    "http2-stream-close-cannot-end.ts",
    "http2-stream-controls.ts",
    "http2-stream-dyn-events.ts",
    "http2-stream-error-code.ts",
    "http2-stream-iteration-reset-and-siblings.ts",
    "http2-stream-local-window.ts",
    "http2-stream-readbacks.ts",
    "http2-stream-ready.ts",
    "http2-stream-sent-headers-close.ts",
    "http2-stream-state-leak.ts",
    "http2-stream-timeout-active.ts",
    "http2-stream-timeout-file.ts",
    "http2-stream-timeout-idle.ts",
    "http2-stream-timeout-stalled.ts",
    "http2-timeout-cancel-dyn.ts",
    "http2-timeout-cancel.ts",
    "http2-timeouts.ts",
    "http2-trailers.ts",
    "net-create-server-array-block-list.ts",
    "process-ipc-surface/main.ts",
    "websocket-binary-blob.ts",
    "websocket-stored-event-cycle.ts",
  ]);
  expect(macosNetworkCases.filter((name) => /http2/i.test(name)).length).toBeGreaterThan(50);
});

test("the CI path filter matches every slice case with the runner's grep", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
  const match = /network_paths='([^'\n]+)'/.exec(workflow);
  expect(match).not.toBeNull();
  const filter = match![1]!;
  // The lanes step runs `grep -qE "$network_paths"`; use the same ERE, without
  // PCRE-only groups that GNU grep rejects.
  expect(filter).not.toContain("(?:");
  const input = macosNetworkCases.map((name) => `tests/corpus/${name}`).join("\n") + "\n";
  const result = spawnSync("grep", ["-E", filter], { input, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim().split("\n").filter(Boolean)).toHaveLength(macosNetworkCases.length);
  // A corpus-only HTTP/2 change and runtime source changes trigger it; an
  // unrelated corpus program does not.
  const matches = (path: string) =>
    spawnSync("grep", ["-qE", filter], { input: path + "\n" }).status === 0;
  expect(matches("tests/corpus/9999-http2-filter-probe.ts")).toBe(true);
  expect(matches("packages/runtime/src/scr_http.c")).toBe(true);
  expect(matches("tests/corpus/001-hello.ts")).toBe(false);
});

test("CI runs the slice on a cheap macOS job gated by the canary lane", () => {
  const workflow = load(
    readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8"),
  ) as {
    jobs: Record<
      string,
      {
        needs: string[];
        if: string;
        "runs-on": string;
        "timeout-minutes": number;
        outputs?: Record<string, string>;
        steps: {
          id?: string;
          name?: string;
          run?: string;
          uses?: string;
          env?: Record<string, string>;
        }[];
      }
    >;
  };
  const job = workflow.jobs["macos_network_slice"]!;
  expect(job).toBeDefined();
  expect(job["runs-on"]).toBe("macos-15");
  expect(job.if).toContain("needs.lanes.outputs.macos_network == 'true'");
  expect(job["timeout-minutes"]).toBeGreaterThan(0);
  const run = job.steps.find((step) => step.name?.includes("network, HTTP/2, IPC"))!;
  expect(run.run).toContain("node scripts/ci/macos-network-cases.mjs");
  expect(run.run).toContain("tests/harness/llvm-differential.test.ts");
  expect(workflow.jobs.test!.needs).toContain("macos_network_slice");
  // A canary push turns the lane on; a merge queue group leaves it to the pull request.
  const lanes = workflow.jobs.lanes!;
  expect(lanes.outputs?.["macos_network"]).toBe(
    "${{ steps.lanes.outputs.macos_network || 'false' }}",
  );
  const script = lanes.steps.find((step) => step.id === "lanes")!.run!;
  expect(script).toContain('if [ "$EVENT" = push ]; then network=true; fi');
  // A dispatched full tier (inputs.pr set) has no github.base_ref, so the
  // script reads the base ref from the PR API; if that fails it runs the slice.
  expect(script).toContain('[ -z "$BASE_REF" ] && [ -n "$PR" ]');
  expect(script).toContain('gh api "repos/$GITHUB_REPOSITORY/pulls/$PR" --jq .base.ref');
  expect(script).toContain('if [ -z "$BASE_REF" ]; then echo true; return; fi');
});
