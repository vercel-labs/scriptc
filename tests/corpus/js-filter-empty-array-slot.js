// A checked-dynamic `.filter()` assigned to a slot whose empty array literal
// gave it the type `never[]`: the slot's mapped element is f64, but the
// receiver is a dynamic array of parsed rows, and every survivor is a row.
// The filter must run on the checked-dynamic tree and keep the rows instead
// of extracting them as numbers ("expected number at $, got array").
'use strict';

function parseRows() {
  var data = [];
  data.push(['a', '1']);
  data.push(['b', '2']);
  return { data: data, errors: [], meta: {} };
}

var results = { data: [], errors: [], meta: {} };
results = parseRows();
results.data = results.data.filter(function (row) {
  return row.length > 0;
});

console.log(results.data.length, results.data[0][0], results.data[1][0]);

// The same shape with no survivors: the empty result is still an array, and
// later pushes keep working.
var again = { data: [], errors: [], meta: {} };
again = parseRows();
again.data = again.data.filter(function (row) {
  return row.length === 0;
});
again.data.push(['c']);
console.log(again.data.length, again.data[0][0]);
