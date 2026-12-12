'use strict';

const state = require('./state.cjs');
const attempt = state.bump();

console.log('throwing module evaluated', attempt);
throw new Error(`boom ${attempt}`);
