// Node prints "defined 7" three times.
class Material {
  constructor() {
    this.name = "";
  }
  toJSON() {
    const data = {};
    if (this.map && this.map.isTexture) data.map = 1;
    return data;
  }
}
class Basic extends Material {
  constructor() {
    super();
    this.map = null;
  }
}
function attempt(label, object, key) {
  try {
    Object.defineProperty(object, key, { get: function () { return 7; } });
    console.log(label, "defined", object[key]);
  } catch (e) {
    console.log(label, "threw:", String(e));
  }
}
attempt("base, key read in a method:", new Material(), "map");
attempt("subclass that assigns the key:", new Basic(), "map");
attempt("base, another key:", new Material(), "foo");
