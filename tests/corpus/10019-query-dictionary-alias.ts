// @normalize-pid
// A query dictionary is one live object: deleting, rewriting or growing a
// repeated key (a string[] value) through an alias must be visible through
// the original, as in Node. Covered for url.parse's parsed query and
// querystring.parse, through a declared-member interface, a pure index
// signature and Record<>.

import * as querystring from "node:querystring";
import * as url from "node:url";

interface QueryView {
  a?: string | string[];
  [key: string]: string | string[] | undefined;
}

type WideView = { [key: string]: string | string[] | undefined };

const parsed = url.parse("http://example.com/p?a=1&a=2&b=3", true);
const query = parsed.query;
const alias: QueryView = query;
console.log("before", JSON.stringify(query["a"] ?? null));
delete alias["a"];
console.log("deleted", JSON.stringify(query["a"] ?? null), "a" in query);
alias["a"] = ["9", "10"];
console.log("written", JSON.stringify(query["a"] ?? null));
alias["b"] = "4";
console.log("rewritten", JSON.stringify(query["b"] ?? null));
delete alias["b"];
console.log("rewritten-delete", JSON.stringify(query["b"] ?? null), "b" in query);

const wide: WideView = query;
console.log("wide-before", JSON.stringify(query["a"] ?? null));
const grown = wide["a"] as string[];
grown.push("11");
console.log("wide-push", JSON.stringify(query["a"] ?? null));
console.log("wide-identity", wide["a"] === query["a"]);
delete wide["a"];
console.log("wide-deleted", JSON.stringify(query["a"] ?? null), "a" in query);
wide["a"] = ["12"];
console.log("wide-written", JSON.stringify(query["a"] ?? null));

const rec: Record<string, string | string[] | undefined> = parsed.query;
delete rec["a"];
console.log("rec-deleted", JSON.stringify(parsed.query["a"] ?? null), "a" in parsed.query);

const dict = querystring.parse("x=1&x=2&y=3");
const dictAlias: QueryView = dict;
delete dictAlias["x"];
console.log("qs-deleted", JSON.stringify(dict["x"] ?? null), "x" in dict);
dictAlias["x"] = ["7", "8"];
console.log("qs-written", JSON.stringify(dict["x"] ?? null));
dictAlias["y"] = "5";
console.log("qs-rewritten", JSON.stringify(dict["y"] ?? null));
const dictWide: WideView = dict;
console.log("qs-wide-identity", dictWide["x"] === dict["x"]);
(dictWide["x"] as string[]).push("9");
console.log("qs-wide-push", JSON.stringify(dict["x"] ?? null));
