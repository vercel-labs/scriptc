// A static field update through a subclass name creates the subclass's own
// property, as JavaScript does: the declaring class keeps its value, and a
// later read through the subclass or a class below it answers that property.
class Base {
  static count = 1;
  static neg = 5;
}
class Sub extends Base {}

console.log(Sub.count++, Sub.count, Base.count);
console.log(++Sub.count, Sub.count, Base.count);
console.log(--Sub.neg, Sub.neg, Base.neg);
console.log(Sub.neg--, Sub.neg, Base.neg);

class Mid extends Base {}
class Leaf extends Mid {}
console.log(Leaf.count++, Leaf.count, Mid.count, Base.count);
console.log(Mid.count++, Leaf.count++, Leaf.count);

const alias = Sub;
console.log(alias.count++, alias.count, Sub.count);

Base.count = 10;
console.log(Sub.count, Mid.count, Leaf.count, Base.count);

function grow(): void {
  for (let i = 0; i < 3; i++) Leaf.neg++;
}
grow();
console.log(Leaf.neg, Mid.neg, Base.neg, Sub.neg);

class Owner {
  static total = 1;
}
class Hub extends Owner {}
class ChildHub extends Hub {}
Hub.total++;
const childHub = new ChildHub();
console.log(Hub.total, (childHub.constructor as typeof Hub).total, Owner.total);

class Top {
  static total = 1;
}
class Middle extends Top {}
class Bottom extends Middle {
  static viaSuper(): number {
    return super.total;
  }
}
Middle.total++;
console.log(Bottom.viaSuper(), Middle.total, Top.total);
