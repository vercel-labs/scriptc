// A declared member the source holds non-enumerable is not part of the
// own-key surfaces Node answers: a spread, a rest binding, Object.assign
// and JSON.stringify all skip it, while a keyed read still answers it.
// An own enumerable symbol key is part of the object, so Node's
// URLSearchParams record conversion rejects it; a non-enumerable one is
// not.
import { makeGetter, makeHidden, makeHiddenSymbol, makeSymbol } from "./hidden.mjs";

type Rec = { visible: string; secret: string };

function restOf(rec: Rec): object {
  const { visible, ...rest } = rec;
  void visible;
  return rest;
}

function show(label: string, rec: Rec): void {
  const forin: string[] = [];
  for (const key in rec) forin.push(key);
  console.log(label, "read", rec.secret);
  console.log(label, "keys", Object.keys(rec).join(","));
  console.log(label, "spread", JSON.stringify({ ...rec }));
  console.log(label, "assign", JSON.stringify(Object.assign({}, rec)));
  console.log(label, "rest", JSON.stringify(restOf(rec)));
  console.log(label, "json", JSON.stringify(rec));
  console.log(label, "forin", forin.join(","));
}

function params(rec: Record<string, string>): string {
  return new URLSearchParams(rec).toString();
}

show("data", makeHidden() as Rec);
show("getter", makeGetter() as Rec);
try {
  console.log("symbol", params(makeSymbol() as Record<string, string>));
} catch (error) {
  console.log("symbol", (error as Error).name, (error as Error).message);
}
console.log("hidden-symbol", params(makeHiddenSymbol() as Record<string, string>));
