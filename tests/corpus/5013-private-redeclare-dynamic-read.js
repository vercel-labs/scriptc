// A subclass that redeclares a private field keeps its own slot, and every
// read or write of the name resolves through the class whose body declares
// it. The parameter is untyped, so the access goes through the
// checked-dynamic path.
class Base {
  #secret = "base";
  read(other) {
    return other.#secret;
  }
  write(other, value) {
    other.#secret = value;
  }
}
class Child extends Base {
  #secret = "child";
  read(other) {
    return other.#secret;
  }
  readThis() {
    return this.#secret;
  }
}

const base = new Base();
const child = new Child();
console.log(base.read(child), child.read(child), child.readThis());

base.write(child, "changed");
console.log(base.read(child), child.readThis());

// A private name is branded per declaring class: the child's name is not
// visible to the base's method on a base instance.
try {
  child.read(base);
} catch (error) {
  console.log(error.name);
}
