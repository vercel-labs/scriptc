// Every use of a require binding's member over an esbuild getter table:
// heritage clauses, reads and calls, and destructuring.
'use strict';
const table = require("./table.cjs");
const tcm = require("./tcm.cjs");
const live = require("./live.cjs");

class ViaTable extends table.BaseClient {
  constructor() {
    super("table");
  }
}
class ViaToCommonJS extends tcm.BaseClient {
  constructor() {
    super("tcm");
  }
}
console.log(new ViaTable().hello());
console.log(new ViaToCommonJS().hello());
console.log(typeof table.BaseClient, table.VERSION, table.greet("pal"));

const wrapped = require("./index.cjs");
class ViaReexport extends wrapped.BaseClient {
  constructor() {
    super("reexport");
  }
}
console.log(new ViaReexport().hello(), wrapped.VERSION);

const direct = new table.BaseClient("direct");
console.log(direct.hello(), direct instanceof table.BaseClient, direct instanceof tcm.BaseClient);

const { BaseClient, greet } = require("./table.cjs");
class ViaDestructured extends BaseClient {
  constructor() {
    super("destructured");
  }
}
console.log(new ViaDestructured().hello(), greet("plain"));

const { count, ...rest } = require("./live.cjs");
console.log(count, rest.label, typeof rest.bump, rest.metaTag);

console.log(live.count, live.label, live.metaTag);
live.bump();
console.log(live.count, live.label, live.metaTag);
console.log(live.bump === live.bump);
