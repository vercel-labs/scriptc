// The getOwnPropertyDescriptor normalization rejects a non-callable `get`
// and renders its value into the TypeError message. The descriptor's `get`
// field is an accessor that returns a fresh object each time; the error
// renderer must run before the field values are released.
class BadDescriptor {
  get get(): any {
    return { marker: "fresh" };
  }
  readonly configurable = true;
}
const target: Record<string, unknown> = {};
const handler = {
  getOwnPropertyDescriptor(_t: any, _k: any): any {
    return new BadDescriptor();
  },
};
const proxy = new Proxy(target, handler);
try {
  Object.getOwnPropertyDescriptor(proxy, "x");
  console.log("no error");
} catch (error) {
  console.log("error=" + (error as Error).message);
}
