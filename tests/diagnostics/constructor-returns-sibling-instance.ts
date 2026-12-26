// A constructor returning a sibling instance of a shared base refuses: the
// wrapper's static type resolves the sibling's override statically, and
// devirtualization only walks the static class's descendants, so the sibling's
// own method (its authorization check, say) would be skipped.
class Base {
  check(): string {
    return "base";
  }
}

class Wrapper extends Base {
  constructor() {
    super();
    return new Guarded();
  }
}

class Guarded extends Base {
  override check(): string {
    throw new Error("denied");
  }
}

console.log(new Wrapper().check());
