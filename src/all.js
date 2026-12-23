// Author: Minakus
// Loads everything in Node, for the tests and tools. The page uses the script tags in index.html instead.
require('./core.js');
require('./inflate.js');
require('./sql.js');
for (const name of require('fs').readdirSync(`${__dirname}/formats`).sort()) require(`./formats/${name}`);
module.exports = globalThis.bytetour;
