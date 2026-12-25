// Primitive intersections whose object parts are type-only markers ride the
// primitive representation, whatever the markers hold: values of any type,
// class instance types, accessors, and index signatures. The first section
// covers brands, the second optional metadata. Each flows through records, classes, arrays,
// tuples, maps, sets, unions, promises, and callbacks.

// ── Brands: at least one member is required, so a plain primitive is not
// assignable and a value needs a cast. ──

type Brand<B> = string & { brand: B };
// One required member makes the whole type a brand.
type Tagged<Base, Tag, T> = Base & { tag: Tag; title?: T; examples?: T[] };
// Every member is required.
type Measured<Base, Unit, Range> = Base & { unit: Unit; range: Range };

type UserId = Brand<"UserId">;
type Version = Brand<number>;
type Shape = Brand<{ kind: string; parts: number[] }>;
type Count = number & { value: number };
type Slug = Tagged<string, string, number>;
type Meters = Measured<number, string, { min: number; max: number }>;
type Serial = bigint & { source: string };
type Enabled = boolean & { reason: string };
// A class instance type is a brand too: its private member keeps two brands
// apart, and a primitive cannot hold the member.
class AccountBrand {
  private readonly account = true;
}
class LengthUnit {
  readonly symbol = "m";
}
type AccountId = string & AccountBrand;
type Length = number & LengthUnit;
// An accessor or an index signature cannot exist on a primitive either.
type Reading = number & { get unit(): string };
type Lookup = string & { [key: string]: number };

// The annotations are the check: each one fails to type-check if the plain
// primitive's assignability changes.
type Accepts<Target, Value> = Value extends Target ? true : false;
const userIdAcceptsString: Accepts<UserId, string> = false;
const slugAcceptsString: Accepts<Slug, string> = false;
const metersAcceptsNumber: Accepts<Meters, number> = false;
const accountIdAcceptsString: Accepts<AccountId, string> = false;
console.log(userIdAcceptsString, slugAcceptsString, metersAcceptsNumber, accountIdAcceptsString);

interface Part {
  id: UserId;
  slug: Slug;
  width: Meters;
  count?: Count;
}
class Holder {
  shape: Shape;
  constructor(shape: Shape) {
    this.shape = shape;
  }
}
function brandParam(value: Slug): number {
  return value.length;
}
function brandReturn(text: string): Version {
  return text as Version;
}
async function brandPromise(text: string): Promise<UserId> {
  return text as UserId;
}
function brandCallback(value: Meters, use: (value: Meters) => number): number {
  return use(value);
}
function brandGeneric<T extends Brand<unknown>>(values: T[]): T {
  return values[0];
}

const parts: Part[] = [
  { id: "ada" as UserId, slug: "a-b" as Slug, width: 2.5 as Meters, count: 2 as Count },
  { id: "bob" as UserId, slug: "c" as Slug, width: 4 as Meters },
];
const brandPair: [Slug, Count] = ["left" as Slug, 3 as Count];
const partBySlug: Map<Slug, Part> = new Map(parts.map((part) => [part.slug, part]));
const userById: Map<string, UserId> = new Map([["first", "ada" as UserId]]);
const userIds: Set<UserId> = new Set(["ada" as UserId]);
const counts: Set<Count> = new Set([1 as Count, 1 as Count]);
const lengths: Map<AccountId, Length> = new Map([["acc-1" as AccountId, 3 as Length]]);
const accountIds: Set<AccountId> = new Set(["acc-1" as AccountId]);
const readings: Set<Reading> = new Set([4 as Reading]);
const lookups: Lookup[] = ["k=v" as Lookup];
const brandUnion: Version | number = parts.length > 1 ? ("v2" as Version) : 0;
const brandNullable: Shape | null = "s" as Shape;
const serial: Serial = 10n as Serial;
const enabled: Enabled = true as Enabled;

console.log(brandParam("abc" as Slug), brandReturn("v1").toUpperCase(), parts[0].id.length);
console.log(parts.map((part) => part.slug.split("-").length + part.width).join(","), parts[1].count);
console.log(brandPair[0].slice(1), brandPair[1] + 1, new Holder("sq" as Shape).shape.length);
console.log(partBySlug.get("c" as Slug)?.id.toUpperCase(), partBySlug.has("d" as Slug));
console.log(userById.get("first")?.length, [...userIds].join(","));
console.log(userIds.has("ada" as UserId), userIds.has("bob" as UserId), counts.has(1 as Count), counts.size);
console.log(typeof brandUnion === "string" ? brandUnion.length : brandUnion, brandNullable?.length);
console.log(serial * 2n, enabled ? "on" : "off", brandCallback(3 as Meters, (value) => value * 2));
console.log(brandGeneric(["x" as UserId]), JSON.stringify(parts[0]));
console.log(lengths.get("acc-1" as AccountId)! * 2, [...lengths.keys()][0].length, accountIds.has("acc-1" as AccountId));
console.log(readings.has(4 as Reading), [...readings][0] / 2, lookups[0].split("=").length);
brandPromise("eve").then((id) => console.log(id.length, id));

// ── Metadata: every member is optional, so the plain primitive is
// assignable without a cast. ──

type Metadata<T> = string & { metadata?: T };
type Described<Base, T, U> = Base & { title?: T; examples?: U[]; check?: (value: Base) => boolean };
declare const formatName: unique symbol;
declare const formatParams: unique symbol;
interface Format<Name extends string, Params extends object> {
  readonly [formatName]?: Name;
  readonly [formatParams]?: Params;
}
class Rule {
  min = 1;
}
interface Node {
  next?: Node;
  tags: string[];
}

type Label = Metadata<string>;
type Checked = Metadata<(value: string) => boolean>;
type Ruled = Metadata<Rule>;
type Linked = Metadata<Node>;
type Loose = Metadata<unknown>;
type Title = Described<string, string, string>;
type Age = Described<number, { text: string }, number>;
type Email = string & Format<"email", { pattern: { source: string } }>;
type Big = bigint & { metadata?: string };
type Flag = boolean & { metadata?: string };

const labelAcceptsString: Accepts<Label, string> = true;
const titleAcceptsString: Accepts<Title, string> = true;
const ageAcceptsNumber: Accepts<Age, number> = true;
const emailAcceptsString: Accepts<Email, string> = true;
console.log(labelAcceptsString, titleAcceptsString, ageAcceptsNumber, emailAcceptsString);

interface Person {
  title: Title;
  age: Age;
  email: Email;
  label?: Label;
}
class Badge {
  label: Label;
  constructor(label: Label) {
    this.label = label;
  }
}
function metadataParam(value: Label): number {
  return value.length;
}
function metadataReturn(title: Title, age: Age): Title {
  return title + ":" + age;
}
async function metadataPromise(text: string): Promise<Checked> {
  return text;
}
function metadataCallback(value: Ruled, use: (value: Ruled) => string): string {
  return use(value);
}
function metadataGeneric<T extends Metadata<unknown>>(values: T[]): T {
  return values[0];
}

const people: Person[] = [
  { title: "first", age: 30, email: "ada@example.com", label: "one" },
  { title: "second", age: 41, email: "bob@example.com" },
];
const links: Linked[] = ["x", "yy"];
const metadataPair: [Label, Age] = ["right", 5];
const personByEmail: Map<Email, Person> = new Map(people.map((person) => [person.email, person]));
const labelByKey: Map<string, Label> = new Map([["k", "value"]]);
const labels: Set<Label> = new Set(["a" as Label]);
const ages: Set<Age> = new Set([30, 41, 30]);
const metadataUnion: Loose | number = links.length > 1 ? "text" : 0;
const metadataNullable: Ruled | null = "rule";
const big: Big = 10n;
const flag: Flag = true;

console.log(metadataParam("abc"), metadataReturn("plain", 7), metadataReturn("a", 1).length);
console.log(people.map((person) => person.title.length + person.age).join(","), people[1].label);
console.log(metadataPair[0].slice(1), metadataPair[1] + 1, new Badge("gold").label.length);
console.log(personByEmail.get("bob@example.com")?.title.toUpperCase(), personByEmail.has("eve"));
console.log(labelByKey.get("k")?.length, links[1].length, people[0].email.indexOf("@"));
console.log(labels.has("a" as Label), labels.has("b"), ages.has(41), ages.size);
console.log(typeof metadataUnion === "string" ? metadataUnion.length : metadataUnion, metadataNullable?.length);
console.log(big * 2n, flag ? "on" : "off", metadataCallback("rule", (value) => value + "!"));
console.log(metadataGeneric(links), JSON.stringify(people[0]));
metadataPromise("done").then((value) => console.log(value.length, value));
