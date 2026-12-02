// An accessor descriptor over a key a JavaScript class declares (the
// three.js Material.map shape), applied through an untyped parameter.
class Material {
  constructor() {
    this.name = "";
    this.version = 0;
    this.map = null;
    this.userData = {};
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
for (const key of ["map", "foo", "name", "version", "userData"]) {
  attempt(key, new Material(), key);
}
