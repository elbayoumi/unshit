echo "== node --test"; node --test 2>&1 | grep -E '^# (tests|pass|fail)'
for c in tsconfig.js.json tsconfig.ts.json; do echo "== tsc $c"; npx tsc -p $c 2>&1 | grep -c 'error TS'; done
echo "== tsd"; npx tsd 2>&1 | tail -3; echo "tsd exit=$?"
