let counter: number = 5;

export class Widget {
  value(): number {
    counter++;
    return counter;
  }
}

export function widgetValue(): number {
  return counter;
}
