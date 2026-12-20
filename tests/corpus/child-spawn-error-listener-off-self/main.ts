// A spawn failure's 'error' emit hands listeners a snapshot taken when the
// emission begins: a listener that removes a sibling from its callback does
// not silence it for the emission already under way, and Node still calls it
// with everything it captured intact.
import { spawn } from "node:child_process";

function run(): void {
  const child = spawn("/nonexistent/scriptc-child", [], { stdio: "ignore" });
  const note = process.argv.length > 99 ? "other" : "captured";
  const late = () => {
    console.log("late", note);
  };
  child.on("error", () => {
    child.off("error", late);
    console.log("first", note);
  });
  child.on("error", late);
}

run();
