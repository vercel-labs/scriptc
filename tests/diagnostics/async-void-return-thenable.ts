// An async function with a void result that returns an object with a callable
// `then` which is not a promise. Node calls that method and settles the
// function's promise through it. Dropping the object, because the result has
// no value, would settle the promise at once and never call `then`, so the
// return is refused by name.
class Flush implements PromiseLike<void> {
  then<R1 = void, R2 = never>(
    onFulfilled?: ((value: void) => R1 | PromiseLike<R1>) | null,
    onRejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return Promise.resolve().then(onFulfilled, onRejected);
  }
}

async function close(): Promise<void> {
  return new Flush();
}

const viaArrow = async (): Promise<void> => new Flush();

const viaConditional = async (dirty: boolean): Promise<void> => (dirty ? new Flush() : undefined);

async function* steps(): AsyncGenerator<number, void> {
  yield 1;
  return new Flush();
}

void close();
void viaArrow();
void viaConditional(true);
void steps();
