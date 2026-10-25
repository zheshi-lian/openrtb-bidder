'use strict';
const fs = require('fs'), vm = require('vm');
const html = fs.readFileSync('public/ops_console.html', 'utf8');
const blocks = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]);
let bad = 0;
blocks.forEach((code, i) => { try { new vm.Script(code, { filename: 'ops_console.html#block' + i }); } catch (e) { bad++; console.log('[FAIL] block ' + i + ': ' + e.message); } });
console.log(bad ? ('FAIL blocks=' + bad) : ('SYNTAX_OK blocks=' + blocks.length));
