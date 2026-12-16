class Base {
  value(): number {
    return 1;
  }
}

class Child extends Base {}

function helper(): number {
  return new Child().value();
}

export const callback = helper;
export const marker = 1;
