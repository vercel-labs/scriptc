process.env.NODE_ENV = "development";
const dev = require("guarded-export");
console.log(typeof dev, dev());
process.env.NODE_ENV = "production";
const prod = require("guarded-export-prod");
console.log(typeof prod, JSON.stringify(prod));
