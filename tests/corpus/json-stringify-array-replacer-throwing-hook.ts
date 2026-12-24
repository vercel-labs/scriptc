// A property-list replacer whose value throws while being serialized: Node
// raises the error to the caller's try/catch. The failure crosses the same
// runtime call the replacer uses, so the call must deliver the exception.
class Boom {
  get boom(): string {
    throw new Error("boom");
  }
}
class Hidden {
  get toJSON(): () => unknown {
    return () => {
      throw new Error("hook");
    };
  }
}
try {
  JSON.stringify({ inner: new Boom() }, ["inner", "boom"]);
} catch (error) {
  console.log("getter", (error as Error).message);
}
try {
  JSON.stringify({ hook: new Hidden() }, ["hook"]);
} catch (error) {
  console.log("toJSON", (error as Error).message);
}
