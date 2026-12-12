'use strict';
const os = require('os');
const path = require('path');
// Where Mergen Gate keeps its receipts, pins and daemon info. MERGEN_GATE_HOME overrides (tests, portable installs).
const home = () => process.env.MERGEN_GATE_HOME || path.join(os.homedir(), '.mergen-gate');
module.exports = { home, receiptsFile: () => path.join(home(), 'receipts.jsonl'), pinsFile: () => path.join(home(), 'pins.json'), daemonFile: () => path.join(home(), 'daemon.json') };
