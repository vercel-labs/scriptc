// An accessor descriptor defined through an untyped parameter over a
// TypeScript class's declared fields: the instance keeps its identity in
// the untyped value, so the accessor replaces the field for later reads.
class Material {
  name = "";
  version = 0;
  map: number | null = null;
  opt?: number;
}
function attempt(label: string, object: object, key: string): void {
  try {
    Object.defineProperty(object, key, { get: function () { return 7; } });
    console.log(label, "defined", (object as Record<string, unknown>)[key]);
  } catch (e) {
    console.log(label, "threw:", String(e));
  }
}
attempt("declared string field:", new Material(), "name");
attempt("declared number field:", new Material(), "version");
attempt("declared nullable field:", new Material(), "map");
attempt("declared optional field:", new Material(), "opt");
attempt("undeclared key:", new Material(), "foo");
export {};
