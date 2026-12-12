// A non-enumerable own accessor is still a present own property: a checked
// conversion into a record whose field type includes undefined keeps the
// getter's value, and a getter that answers undefined leaves a present key.
// The surfaces Node filters by enumerability — a spread, Object.keys and
// JSON.stringify — still skip the non-enumerable member.
import { hiddenData, hiddenGetter, hiddenUndefined, missing, plain } from "./hidden.mjs";

type Rec = { visible: string; secret?: string };

function show(label: string, source: object): void {
  const rec = source as Rec;
  console.log(label, "read", rec.secret === undefined ? "undefined" : rec.secret);
  console.log(label, "in", "secret" in rec);
  console.log(label, "hasOwn", Object.hasOwn(rec, "secret"));
  console.log(label, "keys", Object.keys(rec).join(","));
  console.log(label, "spread", JSON.stringify({ ...rec }));
  console.log(label, "json", JSON.stringify(rec));
}

show("getter", hiddenGetter());
show("undefined", hiddenUndefined());
show("data", hiddenData());
show("plain", plain());
show("missing", missing());
