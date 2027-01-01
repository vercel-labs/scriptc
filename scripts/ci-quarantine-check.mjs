// Applies the flaky-test quarantine (tests/harness/flaky-quarantine.json) to a
// report a raw vitest run wrote, for a CI lane that runs vitest directly instead
// of through scripts/ci-test.mjs — which is the only path that applies the
// verdict itself. The lane sets SCRIPTC_CI_FAILURES for its vitest process (so
// vitest.config.ts selects the quarantine runner and writes the report), runs
// the tests, and calls this only when they exited nonzero: it passes the lane
// when every failed test is quarantined and fails it otherwise.
import { existsSync, readFileSync } from "node:fs";
import { loadQuarantine, quarantineVerdict, today } from "./ci-quarantine.mjs";

const path = process.env.SCRIPTC_CI_FAILURES;
let report;
if (path && existsSync(path)) {
  try {
    report = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    console.error(`::error::the failure report at ${path} is not JSON: ${error}`);
    process.exit(1);
  }
}

const verdict = quarantineVerdict(report, loadQuarantine(), today());
for (const { file, fullName, entry } of verdict.quarantined)
  console.log(
    `::warning title=Quarantined test::${file} > ${fullName} failed; quarantined until ` +
      `${entry.expires} (owner ${entry.owner}: ${entry.reason}).`,
  );
if (!verdict.pass) {
  for (const failure of verdict.failed)
    console.log(`::error::${failure.file} > ${failure.fullName} failed`);
  for (const other of verdict.other) console.log(`::error::${other}`);
  process.exit(1);
}
