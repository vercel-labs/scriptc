// A method whose result has no conversion back from an untyped value (a
// record type that declares an accessor) keeps its typed result when the
// program could replace the method: directly, through an override and
// through `super`.
interface Page {
  get size(): number;
}

function define(target: any, key: string): void {
  Object.defineProperty(target, key, { get: () => "own" });
}
const handle: Record<string, unknown> = {};
define(handle, "value");
console.log(handle["value"]);

class Rows {
  page(): Page {
    return {
      get size() {
        return 3;
      },
    };
  }
}
class MoreRows extends Rows {
  override page(): Page {
    return {
      get size() {
        return 4;
      },
    };
  }
}
class SameRows extends Rows {
  override page(): Page {
    return super.page();
  }
}
class Single {
  page(): Page {
    return {
      get size() {
        return 5;
      },
    };
  }
}

const double = (p: Page): number => p.size * 2;
for (const rows of [new Rows(), new MoreRows(), new SameRows()] as Rows[]) {
  const page: Page = rows.page();
  console.log(page.size, double(rows.page()));
  (rows as any).extra = 1;
  console.log(rows.page().size);
}
const single = new Single();
console.log(single.page().size, double(single.page()));
