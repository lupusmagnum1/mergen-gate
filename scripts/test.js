'use strict';
// `node --test "glob"` only works on Node 21+, so list the files ourselves (works on Node 18+).
const fs = require('fs'); const path = require('path'); const { spawnSync } = require('child_process');
const dir = path.join(__dirname, '..', 'test');
const files = fs.readdirSync(dir).filter(f => f.endsWith('.test.js')).map(f => path.join(dir, f));
process.exit(spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' }).status || 0);
