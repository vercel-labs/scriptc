'use strict';
const ah = require('async_hooks');

const ids = new Map();
const befores = new Map();
let promiseInit = 0;
let promiseInitThenable = 0;
const hook = ah.createHook({
  before(id) {
    befores.set(id, (befores.get(id) || 0) + 1);
  },
  init(id, type, trigger, resource) {
    if (type === 'Timeout' || type === 'Immediate' || type === 'TickObject') ids.set(resource, id);
    if (type === 'PROMISE') {
      promiseInit++;
      if (resource && typeof resource.then === 'function') promiseInitThenable++;
    }
  },
});
hook.enable();

const id = () => ah.executionAsyncId();

process.nextTick(() => {
  const ticked = ah.executionAsyncResource();
  console.log(
    'tick:',
    ids.get(ticked) === id(),
    Object.keys(ticked).sort().join(','),
    typeof ticked.callback,
    typeof ticked.args,
  );
  setTimeout(() => {
    const timer = ah.executionAsyncResource();
    console.log('timer:', ids.has(timer), ids.get(timer) === id(), typeof timer);
    console.log('timer stable:', ah.executionAsyncResource() === timer);
    setImmediate(() => {
      const immediate = ah.executionAsyncResource();
      console.log('immediate:', ids.has(immediate), ids.get(immediate) === id(), typeof immediate);
      hop();
    });
  }, 1);
});

async function hop() {
  const before = id();
  const first = ah.executionAsyncResource();
  await 1;
  const second = ah.executionAsyncResource();
  await 2;
  const third = ah.executionAsyncResource();
  await 3;
  const fourth = ah.executionAsyncResource();
  console.log(
    'hop:',
    id() !== before,
    second !== first,
    third !== second,
    fourth !== third,
    typeof fourth.then,
    fourth instanceof Promise,
  );
  await realPromise();
}

async function realPromise() {
  const before = id();
  await new Promise((resolve) => setTimeout(resolve, 1));
  const resource = ah.executionAsyncResource();
  console.log(
    'awaited:',
    id() !== before,
    typeof resource.then,
    resource instanceof Promise,
    befores.get(id()),
  );
  hook.disable();
  console.log('promise init resources:', promiseInit > 0, promiseInit === promiseInitThenable);
}
