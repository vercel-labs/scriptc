'use strict';
const anySignals = (value) => AbortSignal.any(value);
const outcome = (fn) => {
  try {
    const signal = fn();
    return `ok ${signal.aborted} ${JSON.stringify(signal.reason)}`;
  } catch (error) {
    return `${error.constructor.name} ${error.code} ${JSON.stringify(error.message)}`;
  }
};

const first = new AbortController();
const second = new AbortController();
function* pair() {
  yield first.signal;
  yield second.signal;
}
const combined = anySignals(pair());
console.log('pair', combined.aborted);
second.abort('second');
console.log('pair second', combined.aborted, combined.reason);
first.abort('first');
console.log('pair first', combined.aborted, combined.reason);

const later = new AbortController();
function* single() {
  yield later.signal;
}
const singleAny = anySignals(single());
let fired = 0;
singleAny.addEventListener('abort', () => fired++);
later.abort('later');
console.log('later', singleAny.aborted, singleAny.reason, fired);

const abortedSource = new AbortController();
abortedSource.abort('was aborted');
function* mixed() {
  yield new AbortController().signal;
  yield abortedSource.signal;
}
console.log('mixed', outcome(() => anySignals(mixed())));

const events = [];
const custom = {
  [Symbol.iterator]() {
    events.push('open');
    let index = 0;
    const values = [new AbortController().signal, new AbortController().signal];
    return {
      next() {
        events.push(`next${index}`);
        return index < values.length
          ? { value: values[index++], done: false }
          : { value: undefined, done: true };
      },
      return() {
        events.push('return');
        return { done: true };
      },
    };
  },
};
console.log('custom', outcome(() => anySignals(custom)), events.join(','));

let getterReads = 0;
const counted = {
  [Symbol.iterator]() {
    let done = false;
    return {
      get next() {
        getterReads++;
        return () => {
          if (done) return { done: true };
          done = true;
          return { value: new AbortController().signal, done: false };
        };
      },
    };
  },
};
console.log('counted', outcome(() => anySignals(counted)), getterReads);

const trace = [];
let closed = false;
function* withBad() {
  try {
    yield new AbortController().signal;
    trace.push('before-bad');
    yield 7;
    trace.push('after-bad');
  } finally {
    closed = true;
    trace.push('finally');
  }
}
console.log('bad generator', outcome(() => anySignals(withBad())));
console.log('bad generator trace', trace.join(','), closed);

let steps = 0;
let closes = 0;
const badIterable = {
  [Symbol.iterator]() {
    return {
      next() {
        steps++;
        if (steps === 1) return { value: new AbortController().signal, done: false };
        if (steps === 2) return { value: 'not a signal', done: false };
        return { value: undefined, done: true };
      },
      return() {
        closes++;
        return { done: true };
      },
    };
  },
};
console.log('bad iterable', outcome(() => anySignals(badIterable)), steps, closes);

console.log('plain object', outcome(() => anySignals({})));
console.log('non-callable', outcome(() => anySignals({ [Symbol.iterator]: 5 })));
console.log(
  'primitive iterator',
  outcome(() => anySignals({ [Symbol.iterator]() { return 5; } })),
);
console.log(
  'non-callable next',
  outcome(() => anySignals({ [Symbol.iterator]() { return { next: 5 }; } })),
);
console.log(
  'primitive result',
  outcome(() => anySignals({ [Symbol.iterator]() { return { next() { return 5; } }; } })),
);
console.log(
  'getter throws',
  outcome(() => anySignals({ get [Symbol.iterator]() { throw new RangeError('method failed'); } })),
);
console.log(
  'next throws',
  outcome(() => anySignals({ [Symbol.iterator]() { return { next() { throw new RangeError('next failed'); } }; } })),
);
console.log(
  'async only',
  outcome(() =>
    anySignals({
      [Symbol.asyncIterator]() {
        return { next() { return Promise.resolve({ done: true, value: undefined }); } };
      },
    }),
  ),
);

const bare = [new AbortController().signal][Symbol.iterator]();
console.log('bare iterator', outcome(() => anySignals(bare)));
const mapKey = new AbortController().signal;
console.log('map keys', outcome(() => anySignals(new Map([[mapKey, 1]]).keys())));
