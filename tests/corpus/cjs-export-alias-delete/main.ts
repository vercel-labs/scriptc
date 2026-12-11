// A default import of a CommonJS module is the module's own exports object.
// Taking it as a record value (the export below) shares that one object, so
// a delete through an untyped view removes the property for every reader,
// and a later write puts it back at the end of the key order.
import lib from './lib.cjs';

const alias = lib;

export const reexported = alias;

const view = lib as any;
console.log(typeof view.hello, view.hello(), 'hello' in view, Object.keys(view).join(','));
delete view.hello;
console.log(typeof view.hello, 'hello' in view, Object.keys(view).join(','));
console.log(typeof lib.hello, lib.hello);

view.hello = () => 'again';
console.log(typeof view.hello, lib.hello(), 'hello' in view, Object.keys(view).join(','));

delete view['mode'];
console.log(typeof view.mode, 'mode' in view, Object.keys(view).join(','));

view.extra = 1;
console.log(view.extra, Object.keys(view).join(','));
