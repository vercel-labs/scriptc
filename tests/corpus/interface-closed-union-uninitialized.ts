// @exit: 1
// A declared field with no initializer holds undefined until assigned. The
// native union storage must answer Node's member-read TypeError when the
// field is read first, not misread the empty slot as a class arm.
interface Op {
  run(): number;
}

class A implements Op {
  run(): number {
    return 1;
  }
}

class Holder {
  op!: Op;
}

const holder = new Holder();
holder.op.run();
