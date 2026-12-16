export class Widget {
  value: number;
  constructor(value: number) {
    this.value = value;
  }
  describe(): string {
    return `widget ${this.value}`;
  }
}

export class Plain {
  value = 2;
}
