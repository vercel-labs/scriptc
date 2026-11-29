// HeadersInit without an iterator is a record: its own enumerable properties
// become the pairs, and an object with none — a Date, a Promise, a DataView, an
// ArrayBuffer — is the empty set, not the union TypeError. Typed code cannot
// write these arguments (the lib types take a record), so they cross as any.
const show = (label: string, fn: () => unknown): void => {
  try {
    console.log(label, "ok", JSON.stringify(fn()));
  } catch (e) {
    const x = e as any;
    console.log(label, "throw", x.constructor.name, JSON.stringify(x.message));
  }
};
show("date", () => [...new Headers(new Date() as any).entries()]);
show("promise", () => [...new Headers(Promise.resolve(1) as any).entries()]);
show("dataview", () => [...new Headers(new DataView(new ArrayBuffer(2)) as any).entries()]);
show("arraybuffer", () => [...new Headers(new ArrayBuffer(2) as any).entries()]);
const dated: any = new Date();
dated.a = "1";
show("date expando", () => [...new Headers(dated).entries()]);
const view: any = new DataView(new ArrayBuffer(2));
view.v = "v";
show("dataview expando", () => [...new Headers(view).entries()]);
show("uint8", () => [...new Headers(new Uint8Array([1, 2]) as any).entries()]);
show("urlsearchparams", () => [...new Headers(new URLSearchParams("a=1") as any).entries()]);
show("null", () => [...new Headers(null as any).entries()]);
show("string", () => [...new Headers("ab" as any).entries()]);
show("pairs", () => [...new Headers([["a", "1"], ["A", "2"]]).entries()]);
