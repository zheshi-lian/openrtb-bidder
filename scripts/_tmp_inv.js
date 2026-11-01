const fs = require('fs');
const RE = /\b(?:app|router)\.(get|post|put|delete|patch)\(\s*['"`]([^'"`]+)['"`]/g;
const src = fs.readFileSync('server.js', 'utf8');
const m = new Map();
let x;
while ((x = RE.exec(src))) {
  const parts = String(x[2]).split('/').filter(Boolean);
  const k = '/' + parts.slice(0, 2).join('/');
  m.set(k, (m.get(k) || 0) + 1);
}
const arr = [...m.entries()].sort((a, b) => b[1] - a[1]);
let total = 0;
arr.forEach(([k, n]) => { total += n; console.log(String(n).padStart(4) + '  ' + k); });
console.log('--- inline total=' + total + ' groups=' + arr.length);
