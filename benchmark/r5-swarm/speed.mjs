import { writeFileSync } from 'node:fs';
import { R, makeRepo, resetRepo, git, run } from './lib.mjs';
const dir = `${R}/speed`; makeRepo(dir, 8); const base = git(dir, 'rev-parse', 'HEAD').trim();
const planFile = `${R}/plan-speed.json`; writeFileSync(planFile, '{}');
const res = { 1: [], 8: [] };
for (let rep = 0; rep < 5; rep++) {
  for (const c of rep % 2 ? [8, 1] : [1, 8]) {
    resetRepo(dir, base);
    const r = await run(dir, ['fix', '.', '--swarm', '--apply', '--concurrency', String(c), '--max-files', '8'], { STUB_PLAN: planFile, STUB_DELAY_MS: '2000' });
    const applied = /(\d+) applied/.exec(r.out)?.[1];
    res[c].push({ ms: r.ms, applied: Number(applied), code: r.code }); console.log(`rep${rep} c=${c} ${r.ms}ms applied=${applied}`);
  }
}
const med = (a) => a.map((x) => x.ms).sort((x, y) => x - y)[Math.floor(a.length / 2)];
const out = { raw: res, medianSerial: med(res[1]), medianParallel: med(res[8]), speedup: med(res[1]) / med(res[8]) };
writeFileSync(`${R}/speed.json`, JSON.stringify(out, null, 1)); console.log(out.medianSerial, out.medianParallel, out.speedup.toFixed(2));
