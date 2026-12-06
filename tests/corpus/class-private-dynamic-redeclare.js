// A subclass's private field is a distinct lexical slot even when it spells
// the base class's private name the same way. Dynamic method dispatch must
// read that subclass slot after checking the receiver's brand.
class A {
  #props;
  constructor(props) { this.#props = props; }
}
class B extends A {
  #props;
  constructor() {
    super({ base: 1 });
    this.#props = { own: 2 };
  }
  read() { return this.#props.own; }
}
console.log(new B()["read"]());
