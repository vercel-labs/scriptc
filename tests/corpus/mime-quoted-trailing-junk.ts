// WHATWG MIME Sniffing 4.4 step 11.10: text between a quoted parameter
// value's closing quote and the next ';' is skipped, not parsed as another
// parameter.
import { MIMEType } from "node:util";

for (const s of [
  'text/plain;a="x" z=1;b=2',
  'text/plain;a="x"=1;b=2',
  'text/plain;a="foo\\"bar" trailing=yes',
  'text/plain;a="x" junk',
]) {
  const m = new MIMEType(s);
  console.log(m.toString(), JSON.stringify([...m.params.entries()]));
}
