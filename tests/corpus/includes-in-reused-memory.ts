// A list of objects whose memory held numbers before: where a reference takes
// half of an array's slot, the other half still holds a part of a number, and
// a search must not compare it.
class Unit {
  id: number;
  constructor(id: number) {
    this.id = id;
  }
}

const all: Unit[] = [];
for (let i = 0; i < 12; i++) all.push(new Unit(i));

let checked = 0;
let missed = 0;
let noise = 0;
for (let round = 0; round < 200; round++) {
  const numbers: number[] = [];
  for (let i = 0; i < 16; i++) numbers.push(-1.5 - i * round);
  noise += numbers.length;
  const near = all.filter((unit) => unit.id % 2 === round % 2);
  for (const unit of near) {
    checked++;
    if (!near.includes(unit) || near.indexOf(unit) < 0) missed++;
  }
  for (const unit of all) if (unit.id % 2 !== round % 2 && near.includes(unit)) missed++;
}
console.log("objects", checked, "missed", missed, "numbers", noise);
