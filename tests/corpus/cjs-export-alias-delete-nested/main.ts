// A nested object two exports share is one object in the adopted module, so
// a required field deleted through it is gone for both names.
import lib from './lib.cjs';

const alias = lib;

export const reexported = alias;

const view = lib as any;
console.log(
  view.config === view.configAgain,
  view.config.flag,
  Object.keys(view.config).join(','),
);
delete view.config.flag;
console.log(view.config.flag, 'flag' in view.config, Object.keys(view.config).join(','));
console.log(view.configAgain.flag, 'flag' in view.configAgain);
console.log(lib.config.label, lib.mode, view.hello());
