// @requires-libnode
// A class instance handed to a Node island answers its methods when the
// island binding is a member of a destructured require, as it does when it
// comes from a named import: `size` and `total` read the island module at
// each use.
const { size, total } = require("method-pkg");

class Point {
  x = 2;
  y = 3;
  label: string;
  constructor(label: string) {
    this.label = label;
  }
  total(): number {
    return this.x * this.y + this.label.length;
  }
}

class Grid {
  cells = [4, 5];
  point(): Point {
    return new Point("grid");
  }
  size(): number {
    let n = 0;
    for (const c of this.cells) n += c;
    return n;
  }
}

const grid = new Grid();
console.log(size(grid), total(grid.point()));
