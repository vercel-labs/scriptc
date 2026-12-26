type Handler = () => number;

const handlers: Handler[] = [];

export function on(handler: Handler): void {
  handlers.push(handler);
}

export function dispatch(): number {
  return handlers[0]!();
}
