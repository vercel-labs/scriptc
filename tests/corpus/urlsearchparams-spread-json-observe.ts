interface Opts {
  scope?: string;
}
const opts = JSON.parse('{"extra":"e"}') as Opts;
opts.scope = "admin";
const seen = JSON.stringify(opts);
const sp = new URLSearchParams({ ...opts });
console.log("u6", sp.toString(), seen.length);
