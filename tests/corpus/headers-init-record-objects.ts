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

// A record value is read when its conversion comes: a toString that writes a
// later property changes what that property's conversion sees, one that adds
// a property does not convert it, and one that deletes a later property reads
// undefined.
const liveView: any = new DataView(new ArrayBuffer(2));
liveView.a = { toString() { liveView.b = "changed"; return "va"; } };
liveView.b = "original";
show("live expando", () => [...new Headers(liveView).entries()]);
const liveDate: any = new Date(0);
liveDate.a = { toString() { liveDate.b = "changed"; return "va"; } };
liveDate.b = "original";
show("live date expando", () => [...new Headers(liveDate).entries()]);
const liveRecord: any = { a: { toString() { liveRecord.b = "changed"; return "va"; } }, b: "original" };
show("live record", () => [...new Headers(liveRecord).entries()]);
const addedView: any = new DataView(new ArrayBuffer(2));
addedView.a = { toString() { addedView.c = "new"; return "va"; } };
addedView.b = "original";
show("added expando", () => [...new Headers(addedView).entries()]);
