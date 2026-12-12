'use strict';
// Checks the classifier against bench/cases.json.
// HONEST NOTE: the labels were written by the author of the classifier, so this measures consistency and regressions,
// not accuracy on tools nobody has seen. Add real tool names from your own servers to cases.json.
const path = require('path');
const { classify } = require('../src/policy');
const cases = require('./cases.json');

function runBench() {
  const rows = []; let ok = 0;
  for (const c of cases) {
    const r = classify(c.tool, c.args);
    const got = c.expect === 'critical' ? (r.critical ? 'critical' : r.level) : r.level;
    const pass = got === c.expect; if (pass) ok++;
    rows.push({ ...c, got, pass });
  }
  const bad = rows.filter(r => !r.pass).map(r => `  MISS ${r.tool} ${JSON.stringify(r.args).slice(0, 50)}: expected ${r.expect}, got ${r.got}`);
  // The property that matters most: a risky call must never be auto-allowed.
  const leaks = rows.filter(r => r.expect !== 'read' && classify(r.tool, r.args).autoAllow);
  const text = [`classifier benchmark: ${ok}/${cases.length} (${(100 * ok / cases.length).toFixed(1)}%)`, `risky calls that would be auto-allowed: ${leaks.length}`, ...bad, '(labels written by the classifier author: see bench/run.js)'].join('\n');
  return { accuracy: ok / cases.length, total: cases.length, leaks: leaks.length, text };
}
module.exports = { runBench };
if (require.main === module) { const r = runBench(); console.log(r.text); process.exit(r.accuracy >= 0.9 && r.leaks === 0 ? 0 : 1); }
