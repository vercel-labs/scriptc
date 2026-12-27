// A class instance viewed through `Record<string, any>` (or an `any` binding)
// denotes the instance: its fields, accessors and methods answer through the
// class, an assignment through the view runs the setter, and a computed
// destructuring reads the member by the runtime's own lookup.
class Window {
  #width = 640;
  label = "win";

  get width(): number {
    return this.#width;
  }

  set width(value: number) {
    this.#width = value;
  }

  resize(delta: number): number {
    this.#width += delta;
    return this.#width;
  }
}

const win = new Window();
const view = win as unknown as Record<string, any>;
console.log("identity", view === win);
console.log("fields", view.label, view.width);
console.log("method", view.resize(10), win.width);
view.width = 800;
console.log("setter", win.width);
console.log("missing", view.nope);

const key = "label";
const { [key]: label, width } = win as any;
console.log("computed", label, width);

const anyWin: any = win;
const { [key]: viaAny } = anyWin;
console.log("any source", viaAny, anyWin.label);

const plain = { name: "n", count: 2 };
const plainView = plain as unknown as Record<string, any>;
const plainKey = "count";
const { [plainKey]: count } = plain as any;
console.log("plain", plainView.name, plainView.count, count);

const list = [3, 4];
const listView = list as unknown as Record<string, any>;
console.log("array", listView.length, listView[1]);
