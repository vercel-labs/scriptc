// Node copies the VALUE at the table statement: the later reassignment of
// the local binding is invisible to the importer.
let flag = false;
module.exports = { flag };
flag = true;
