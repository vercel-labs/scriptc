const P = URLPattern;

function construct(C: typeof URLPattern, pattern: string): URLPattern {
  return new C(pattern);
}

function isInstance(value: unknown, C: typeof URLPattern): boolean {
  return value instanceof C;
}

const pattern = construct(P, "https://example.com/books/:id");
console.log("pathname", pattern.pathname);
console.log("test", pattern.test("https://example.com/books/42"), pattern.test("https://example.com/authors/42"));
console.log("identity", P === URLPattern, typeof P, P.name, P.length);
console.log(
  "instanceof",
  pattern instanceof URLPattern,
  pattern instanceof P,
  isInstance(pattern, P),
  isInstance({}, P),
  isInstance("/books/1", P),
);

const based = new P("/books/:id", "https://example.com");
console.log("base", based.pathname, based.test("https://example.com/books/7"));

const upper = "https://example.com/BOOKS/3";
const lower = "https://example.com/books/3";
for (const ignoreCase of [false, true]) {
  const options = new P({ pathname: "/books/:id" }, { ignoreCase });
  console.log("options", ignoreCase, options.test(upper), options.test(lower));
  const three = new P("/books/:id", "https://example.com", { ignoreCase });
  console.log("three", ignoreCase, three.test(upper), three.test(lower));
}

const grouped = new P({ pathname: "/:id(\\d+)" });
console.log("groups", grouped.hasRegExpGroups, JSON.stringify(grouped.exec("https://example.com/12")?.pathname?.groups));

const table = { Ctor: URLPattern };
console.log("table", new table.Ctor("https://example.com/table").pathname);

const list = [URLPattern];
console.log("list", new list[0]("https://example.com/list").pathname);

try {
  const callable: any = P;
  callable("https://example.com");
} catch (error) {
  console.log("call", (error as Error).name, (error as Error).message);
}

try {
  new P("!@@@");
} catch (error) {
  console.log("bad", (error as Error).name, (error as Error).message);
}
