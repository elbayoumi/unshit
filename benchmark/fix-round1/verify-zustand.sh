echo "== vitest"; npx vitest run 2>&1 | grep -E 'Test Files|Tests ' 
echo "== tsc"; npx tsc --noEmit -p tsconfig.json 2>&1 | grep -c 'error TS'
