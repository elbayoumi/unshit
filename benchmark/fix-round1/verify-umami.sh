echo "== vitest"; npx vitest run 2>&1 | grep -E 'Test Files|Tests |FAIL' | sort | uniq
echo "== tsc"; npx tsc --noEmit -p tsconfig.json 2>&1 | grep 'error TS' | sed -E 's/\([0-9]+,[0-9]+\)//' | sort | shasum | cut -c1-12
npx tsc --noEmit -p tsconfig.json 2>&1 | grep -c 'error TS'
