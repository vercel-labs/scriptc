// The URLPattern member surface Node exposes: exec and test, the inherited
// Object.prototype members, the class's @@toStringTag, and Node's TypeError
// for any other member a dynamically held pattern is asked to call.
function show(label: string, run: () => unknown): void {
  try {
    console.log(label, String(run()));
  } catch (error: any) {
    console.log(label, "threw", error.name, error.message);
  }
}

const pattern = new URLPattern({ pathname: "/books/:id" });
const dynamic: any = pattern;
show("test", () => dynamic.test("https://example.com/books/7"));
show("missing", () => dynamic.then(() => {}));
show("text", () => String(pattern));
show("template", () => `${pattern}`);
show("concat", () => "" + pattern);
show("tag", () => Object.prototype.toString.call(pattern));
show("valueOf", () => dynamic.valueOf() === pattern);
show("own", () => dynamic.hasOwnProperty("test"));
