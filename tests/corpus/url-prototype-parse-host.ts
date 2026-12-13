process.noDeprecation = true;
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const url: any = require("node:url");
const Url: any = url.Url;

const json = (value: unknown): string => JSON.stringify(value);
const attempt = (label: string, fn: () => unknown): void => {
  try {
    const value = fn();
    console.log(`${label} ${value === undefined ? "undefined" : String(value)}`);
  } catch (error) {
    console.log(`${label} ${(error as Error).name}: ${(error as Error).message}`);
  }
};

const fresh: any = new Url();
console.log(`return ${fresh.parse("http://u:p@Example.com:8080/a/b?x=1#h") === fresh}`);
console.log(`fresh ${json(fresh)} ${Object.keys(fresh).join(",")}`);

const simple: any = new Url();
simple.parse("/q", true);
console.log(`simple ${json(simple)}`);

const values: any = new Url();
values.parse("/a?x=1#h", true);
console.log(`values ${json(values.query)} ${Object.prototype.toString.call(values.query)}`);

const empty: any = new Url();
empty.parse("mailto:a@b", true);
console.log(`empty ${json(empty.query)} ${Object.prototype.toString.call(empty.query)}`);

const kept: any = new Url();
kept.protocol = "ftp:";
kept.hostname = "zz";
kept.search = "?old";
kept.query = "old";
kept.extra = 7;
kept.parse("/p");
console.log(`kept ${json(kept)} ${Object.keys(kept).join(",")}`);

attempt("plain receiver", () => {
  const receiver: any = {
    parse: Url.prototype.parse,
    parseHost: Url.prototype.parseHost,
    format: Url.prototype.format,
  };
  receiver.parse("http://u:p@a:1/b");
  return `${Object.keys(receiver).join(",")} ${json(receiver)}`;
});

attempt("override parseHost", () => {
  const record: any = new Url();
  const seen: string[] = [];
  record.parseHost = function mine() {
    seen.push(`${this.protocol}|${this.slashes}|${this.auth}|${this.host}`);
    this.hostname = "mine";
    this.port = 123;
    this.slashes = false;
  };
  record.parse("http://u:p@a:1/b?x#h");
  return `${seen.join(" ")} ${json(record)}`;
});
attempt("port setter", () => {
  const record: any = new Url();
  Object.defineProperty(record, "port", {
    get: () => null,
    set: function (this: any, value: unknown) {
      this.host = "replaced:" + String(value);
      delete this.hostname;
    },
    configurable: true,
  });
  record.host = "h:5";
  record.parseHost();
  return json(record);
});
for (const port of [0, false, 123]) {
  attempt(`override port ${String(port)}`, () => {
    const record: any = new Url();
    record.parseHost = function mine() {
      this.hostname = "mine";
      this.port = port;
    };
    record.parse("http://a:1/b");
    return json(record);
  });
}
attempt("override fields", () => {
  const record: any = new Url();
  record.parseHost = function mine() {
    this.hostname = "mine";
    this.auth = 123;
  };
  record.parse("http://u:p@a:1/b");
  const other: any = new Url();
  other.parseHost = function mine() {
    this.hostname = "mine";
    delete this.protocol;
    delete this.auth;
  };
  other.parse("http://u:p@a:1/b");
  return `${json(record)} ${json(other)}`;
});
attempt("failed parse", () => {
  const record: any = new Url();
  try {
    record.parse("http://[::1]x/");
  } catch (error) {
    return `${(error as Error).message} ${json(record)}`;
  }
  return "no throw";
});
attempt("override parseHost types", () => {
  const record: any = new Url();
  record.parseHost = function mine() {
    this.hostname = 5;
    this.port = 7;
  };
  record.parse("http://a:1/b");
  const other: any = new Url();
  other.parseHost = function mine() {
    this.hostname = "keep";
  };
  other.parse("http://a:1/b");
  return `${json(record)} ${json(other)}`;
});

const build = (host: unknown): any => {
  const record: any = new Url();
  record.host = host;
  return record;
};
const hosts: Array<[string, unknown]> = [
  ["port", "example.com:8080"],
  ["no port", "example.com"],
  ["ipv6", "[::1]:99"],
  ["number", 5],
  ["null", null],
];
for (const [label, host] of hosts) {
  attempt(`host ${label}`, () => {
    const record = build(host);
    record.parseHost();
    return json(record);
  });
}

attempt("protocol only host", () => {
  const record: any = new Url();
  record.parse("foo://a/b");
  return json(record);
});
attempt("retained search", () => {
  const record: any = new Url();
  record.search = "?old";
  record.parse("http://a/b#h");
  return `${json(record)} ${record.path}`;
});
attempt("object query", () => {
  const record: any = new Url();
  record.query = {
    a: "1",
    toString: () => {
      throw new Error("no");
    },
  };
  record.parse("http://a/b#h");
  return `${json(record)} ${record.href}`;
});
attempt("throwing setter", () => {
  const record: any = new Url();
  const seen: string[] = [];
  Object.defineProperty(record, "pathname", {
    set() {
      seen.push("set");
      throw new Error("boom");
    },
    get() {
      return null;
    },
    configurable: true,
  });
  record.format = () => {
    seen.push("format");
    return "fmt";
  };
  try {
    record.parse("http://a/b");
  } catch (error: any) {
    return `${error.name}: ${error.message} ${json(seen)}`;
  }
  return `no throw ${json(seen)}`;
});
attempt("format override", () => {
  const record: any = new Url();
  record.format = () => "custom";
  record.parse("http://a/b");
  return `${json(record)} ${record.href}`;
});
attempt("host only keeps pathname", () => {
  const record: any = new Url();
  record.pathname = "/keep";
  record.parse("http://a");
  return json(record);
});
attempt("host only keeps search", () => {
  const record: any = new Url();
  record.search = "?keep";
  record.parse("http://a");
  return json(record);
});
attempt("reparse clears search", () => {
  const record: any = url.parse("http://a/b?x=1");
  record.parse("http://a/c", true);
  return `${json(record.search)} ${json(record.query)} ${record.href}`;
});
attempt("reparse keeps search", () => {
  const record: any = url.parse("http://a/b?x=1");
  record.parse("http://a/c");
  return `${json(record.search)} ${json(record.query)} ${record.href}`;
});
attempt("parseHost getter", () => {
  const record: any = new Url();
  const seen: string[] = [];
  Object.defineProperty(record, "parseHost", {
    get: function (this: any) {
      seen.push(`${this.protocol}|${this.slashes}|${this.auth}|${this.host}`);
      return function (this: any) {
        this.hostname = "mine";
      };
    },
    configurable: true,
  });
  record.parse("http://u:p@a:1/b");
  return `${seen.join(" ")} ${json(record)} ${typeof record.parseHost}`;
});
attempt("throwing hash getter", () => {
  const record: any = new Url();
  Object.defineProperty(record, "hash", {
    get: () => {
      throw new Error("unexpected");
    },
    configurable: true,
  });
  return `${record.parse("/x") === record} ${record.href} ${record.pathname}`;
});
attempt("plain receiver", () => Url.prototype.parseHost.call({ host: "h:1" }));
attempt("null receiver", () => Url.prototype.parseHost.call(null));
attempt("null parse receiver", () => Url.prototype.parse.call(null, "/x"));
attempt("number argument", () => new Url().parse(5));
