// A sibling's accessor is the authorization check: answering the wrapper's
// typed calls through the base would skip it, so the return refuses.
class Base {
  get approved(): boolean {
    return true;
  }
}

class Guarded extends Base {
  get approved(): boolean {
    if (!this.allowed) throw new Error("denied");
    return true;
  }
  readonly allowed: boolean = false;
}

class Wrapper extends Base {
  constructor(guarded: Guarded) {
    super();
    return guarded;
  }
}

const made = new Wrapper(new Guarded());
console.log(made.approved);
