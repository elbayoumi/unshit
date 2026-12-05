import { readdirSync, readFileSync } from 'node:fs';
for (const f of readdirSync('src')) if (readFileSync('src/' + f, 'utf8').includes('BROKEN')) process.exit(1);
