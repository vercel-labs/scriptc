interface Opts {
  scope?: string;
}
const opts = JSON.parse('{"extra":"e"}') as Opts;
opts.scope = "admin";
console.log(Object.keys(opts).join(","));
const sp = new URLSearchParams({ ...opts });
console.log("u4", sp.toString());
