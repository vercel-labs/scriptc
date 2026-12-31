// The wrapper returns its ANCIENT ancestor's instance, but a class between
// them declares optional fields: that class owns native slots the ancestor's
// allocation does not have, so a typed read through the wrapper would run
// past the object. The return refuses.
class Root {
  readonly kind: string = "root";
}

class Middle extends Root {
  readonly note?: string;
  readonly payload?: { readonly size: number };
}

class Wrapper extends Middle {
  constructor(root: Root) {
    super();
    return root;
  }
}

const made = new Wrapper(new Root());
console.log(made.kind, made.note, made.payload);
