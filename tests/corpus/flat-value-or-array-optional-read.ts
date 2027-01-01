// `.flat()` over a `string | string[]` value read from an index-signature
// record. The header-family canonical slot (type-mapper.ts) carries a
// type-level number arm, and a missing key answers undefined; the array
// literal holding the read must accept both, and flat keeps a present
// undefined (it skips holes, not undefined values). The result's element
// union is interned once, so the helper stores and its declared return type
// agree, including for nested value-or-array slots and deeper depths.
interface Grant {
  can: Record<string, string | string[]>;
}

const grants: Grant[] = JSON.parse(
  '[{"can":{"phone/":["read","post"]}},{"can":{"*":"all"}}]',
);
const has = grants.some((grant) =>
  ["read", "post"].every((can) => [grant.can["phone/"]].flat().includes(can)),
);
console.log(has);

const table: Record<string, string | string[]> = { plain: "one", many: ["two", "three"] };
console.log([table["plain"]].flat().join(","), [table["many"]].flat().join(","));
const missing = [table["missing"]].flat();
console.log(missing.length, missing[0] === undefined, JSON.stringify(missing));

// Depth 0 copies; one level flattens the one level there is, and a deeper
// depth has nothing more to flatten.
const words: (string | string[])[] = ["x", ["y", "z"]];
console.log(words.flat(0).length, words.flat(1).join(""), words.flat(2).join(""));

// An array arm whose own element type is a value-or-array union: depth 1
// appends its elements (arrays included), depth 2 flattens those arrays.
const nested: (string | (string | string[])[])[] = ["a", ["b", ["c", "d"]]];
console.log(nested.flat().length, JSON.stringify(nested.flat()));
console.log(JSON.stringify(nested.flat(2)));

// The element union itself carries undefined: flat keeps it in place.
const maybe: (string | string[] | undefined)[] = ["a", undefined, ["b", "c"]];
console.log(JSON.stringify(maybe.flat()));

// flatMap decides per result, and an appended array keeps its present
// undefined element.
console.log([0, 1, 2].flatMap((i) => (i === 0 ? table["plain"] : i === 1 ? table["many"] : [])));
console.log(JSON.stringify(["a", "b"].flatMap((s) => (s === "b" ? [table["missing"]] : s))));
