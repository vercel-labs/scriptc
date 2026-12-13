'use strict';
process.noDeprecation = true;
const url = require('node:url');

const fields = (record) => {
  const out = {};
  for (const key of Object.keys(record)) out[key] = record[key];
  return JSON.stringify(out);
};
const attempt = (label, fn) => {
  try {
    const value = fn();
    console.log(`${label} ${value === undefined ? 'undefined' : String(value)}`);
  } catch (error) {
    console.log(`${label} ${error.name}: ${error.message}`);
  }
};

const bases = [
  'http://a/b/c/d;p?q',
  'http://user:pw@host.example:81/dir/file?x#y',
  'file:///a/b/c',
  'mailto:local1@domain1',
  '/absolute/path',
];
const references = ['', 'g', './g', '/g', '//g', '?y', '#s', '../..', 'http://other/x'];
for (const base of bases) {
  const record = url.parse(base);
  for (const reference of references) {
    console.log(`resolve ${JSON.stringify(base)} ${JSON.stringify(reference)} ${record.resolve(reference)}`);
  }
}

const plain = new url.Url();
plain.protocol = 'http:';
plain.host = 'a';
plain.hostname = 'a';
plain.pathname = '/b';
console.log(`plain ${JSON.stringify(plain.resolve('../c'))}`);

attempt('overridden resolveObject', () => {
  const record = url.parse('http://a/b');
  record.resolveObject = () => ({ format: () => 'overridden' });
  return record.resolve('/c');
});
attempt('overridden format', () => {
  const record = url.parse('http://a/b');
  const original = record.resolveObject;
  record.resolveObject = function mine(relative) {
    const resolved = original.call(this, relative);
    resolved.format = () => 'formatted';
    return resolved;
  };
  return record.resolve('/c');
});

const cases = [
  ['empty href', 'http://a/b#zz', { href: '' }],
  ['slashed relative', 'http://a/b', { slashes: true, host: 'other', pathname: '/x' }],
  ['protocol change', 'http://a/b', { protocol: 'file:', pathname: '/x' }],
  ['opaque pathname', 'mailto:a@b', { pathname: 'c@d' }],
  ['inherited auth', 'http://u:p@a/b/c', { pathname: '/d' }],
  ['fields', 'http://a/b', { host: 'c', hostname: 'c', port: '9', search: '?s', query: 's' }],
  ['search only', 'http://a/b/c?old#f', { search: '?new' }],
  ['undefined search', 'http://a/b/c?old', { search: undefined }],
];
for (const [label, source, relative] of cases) {
  attempt(`resolveObject ${label}`, () => fields(url.parse(source).resolveObject(relative)));
}

attempt('relative hash getter', () => {
  let reads = 0;
  const relative = {
    get hash() {
      reads++;
      return '#g';
    },
    pathname: '/d',
  };
  return `${fields(url.parse('http://a/b').resolveObject(relative))} ${reads}`;
});
attempt('relative search getter', () => {
  let reads = 0;
  const relative = {
    get search() {
      reads++;
      return '?new';
    },
  };
  return `${fields(url.parse('http://a/b/c?old').resolveObject(relative))} ${reads}`;
});
attempt('throwing relative hash', () => {
  let protocolReads = 0;
  const relative = {
    get hash() {
      throw new Error('hash failed');
    },
    get protocol() {
      protocolReads++;
      return 'http:';
    },
  };
  try {
    url.parse('http://a/b').resolveObject(relative);
  } catch (error) {
    return `${error.message} ${protocolReads}`;
  }
  return 'no throw';
});
attempt('relative slashes first', () => {
  const order = [];
  const relative = {
    get slashes() {
      order.push('slashes');
      return true;
    },
    get protocol() {
      order.push('protocol');
      return null;
    },
  };
  return `${fields(url.parse('http://a/b').resolveObject(relative))} ${order.join(',')}`;
});
attempt('object host', () => {
  const source = url.parse('mailto:local1@domain1');
  source.host = {
    toString() {
      throw new Error('coerced');
    },
  };
  return fields(source.resolveObject({ pathname: '/x' }));
});
attempt('throwing relative host', () => {
  let later = 0;
  const relative = {
    get host() {
      throw new Error('host failed');
    },
    get port() {
      later++;
      return null;
    },
  };
  try {
    url.parse('http://a/b').resolveObject(relative);
  } catch (error) {
    return `${error.message} ${later}`;
  }
  return 'no throw';
});
attempt('throwing third search', () => {
  let reads = 0;
  const relative = {
    get search() {
      reads++;
      if (reads === 3) throw new Error('third');
      return '?s';
    },
  };
  try {
    url.parse('http://a/b/c').resolveObject(relative);
  } catch (error) {
    return `${error.message} ${reads}`;
  }
  return 'no throw';
});
attempt('query only one char', () => {
  const source = url.parse('mailto:a');
  const first = source.resolveObject({ search: '?y' });
  const second = source.resolveObject({ search: '?z' });
  return `${fields(first)} ${fields(second)}`;
});
attempt('copied format', () => {
  const source = url.parse('http://a/b');
  source.format = () => 'copied';
  return fields(source.resolveObject({ pathname: '/c' }));
});
attempt('numeric host search', () => {
  const source = url.parse('mailto:local1@domain1');
  source.host = 5;
  return fields(source.resolveObject({ search: '?x' }));
});
attempt('numeric source host', () => {
  const source = url.parse('mailto:local1@domain1');
  source.host = 5;
  return fields(source.resolveObject({ pathname: '/x' }));
});

const hash = url.parse('http://a/b#zz').resolveObject({ pathname: '/d' });
console.log(`hash ${Object.getOwnPropertyDescriptor(hash, 'hash').value === undefined} ${fields(hash)}`);

attempt('static falsy', () => `${url.resolveObject('', '/x')} ${url.resolveObject(null, '/x')}`);
attempt('static source', () => fields(url.resolveObject('http://a/b/c', '../d')));
attempt('static url source', () => {
  const source = url.parse('http://example.test/a');
  const resolved = url.resolveObject(source, '/b');
  return `${resolved instanceof url.Url} ${resolved.href} ${source.href}`;
});
attempt('static number relative', () => fields(url.resolveObject('http://a/b', 5)));
attempt('static null relative', () => url.resolveObject('http://a/b', null));
attempt('static number source', () => url.resolveObject(5, '/x'));
attempt('number argument', () => url.parse('http://a/b').resolve(5));
attempt('object argument', () => fields(url.parse('http://a/b').resolveObject({ pathname: '/d' })));
attempt('no argument', () => url.parse('http://a/').resolveObject());
attempt('plain receiver', () =>
  fields(url.Url.prototype.resolveObject.call({ protocol: 'http:', host: 'a', hostname: 'a', pathname: '/b' }, '/c')));
attempt('null receiver', () => fields(url.Url.prototype.resolveObject.call(null, '/c')));
