// A class that extends a generic instantiation writes its own static through a
// dynamic class value: the write's target classes are found from the chain
// isSubclassOf follows, which includes the generic family.
class Box<T> {
  static count = 0;
}

class Named extends Box<string> {
  static count = 1;
}

const C: any = Box;
C.count = 3;
const D: any = Named;
D.count = 4;

console.log(Box.count, Named.count);
