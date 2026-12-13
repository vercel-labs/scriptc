import util from "node:util";
import { Resolver } from "node:dns";

function dynamic(value) {
  return value;
}

function reported(label, run) {
  try {
    run();
    console.log(label, "no error");
  } catch (error) {
    console.log(label, error.name, error.code, error.message);
  }
}

reported("unbalanced group", () => new URLPattern({ pathname: "/a{" }));
reported("invalid regexp", () => new URLPattern({ pathname: "/(*)" }));
reported("duplicate name", () => new URLPattern({ pathname: "/:a/:a" }));
reported("trailing escape", () => new URLPattern({ pathname: "/a\\" }));

const valid = new URLPattern({ pathname: "/a/:x" });
console.log("valid pattern", valid.pathname, valid.test("https://h/a/1"));

function pending(label, servers) {
  const resolver = new Resolver();
  resolver.setServers(["192.0.2.1"]);
  resolver.resolve4("example.test", () => {});
  reported(label, () => resolver.setServers(servers));
  console.log(label, "kept", JSON.stringify(resolver.getServers()));
  resolver.cancel();
}

pending("pending query", ["8.8.8.8", "8.8.4.4"]);

const refusing = dynamic(["1.1.1.1"]);
refusing[util.inspect.custom] = () => {
  throw new RangeError("refused");
};
pending("throwing inspect", refusing);
