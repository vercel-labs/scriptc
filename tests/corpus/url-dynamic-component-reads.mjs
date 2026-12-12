const base = new URL("https://EXAMPLE.org:443/root/base?x=1#old");

function visit(node, url = base, path = "") {
  if (node.id) url = new URL(node.id, url.href);
  console.log(url.href + (path ? "#" + path : ""));
  if (node.child) visit(node.child, url, path + "/child");
}
visit({ id: "./item", child: {} });

function components(url = base) {
  console.log(url.protocol, url.origin, url.host, url.hostname, url.port);
  console.log(url.pathname, url.search, url.hash, url.href);
}
components();
base.searchParams.set("x", "two words");
components(undefined);
components(new URL("http://example.com:8080/a/../b?q=2#part"));

function read(url = base) { console.log(url.href); }
function forward(value) { read(value); }
let reads = 0;
forward({ get href() { reads++; return "from getter"; } });
console.log(reads);
try { forward(null); } catch (error) { console.log(error.name); }
