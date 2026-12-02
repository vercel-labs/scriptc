// @env: NODE_NO_WARNINGS=0
// @normalize-pid
// NODE_NO_WARNINGS leaves out the default warning report only for the exact
// value "1". With any other value the stripTypeScriptTypes ExperimentalWarning
// is reported on stderr (compared here without the process id), and the strip
// result is unchanged.
import { stripTypeScriptTypes } from "node:module";
console.log(JSON.stringify(stripTypeScriptTypes("const x: number = 1;")));
