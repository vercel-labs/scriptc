interface Opts {
  scope?: string;
}
const opts = JSON.parse('{"extra":"e"}') as Opts;
opts.scope = "admin";
const sp = new URLSearchParams({ ...opts });
console.log("u1", sp.toString());
