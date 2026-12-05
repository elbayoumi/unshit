#!/bin/bash
# usage: kill.sh <delay-seconds>
R=${R:-$PWD}; D=$1; K=$R/kill-$D; rm -rf $K; cp -a $R/base-umami $K; cd $K
$R/unshit fix . --apply > $R/kill-$D.log 2>&1 & pid=$!
sleep $D; kill -9 $pid 2>/dev/null; pkill -9 -P $pid 2>/dev/null; sleep 1
git status --porcelain | grep -v '^?? \.unshit' > $R/kill-$D.dirty
odd=0; for f in $(git diff --name-only); do [ -f "$f" ] || continue; h=$(shasum < $f | cut -d' ' -f1); [ "$h" = "$(shasum < $R/run-umami/$f 2>/dev/null | cut -d' ' -f1)" ] || odd=$((odd+1)); done
echo "delay=$D changed=$(git diff --name-only | wc -l) deleted=$(git ls-files -d | wc -l) not_final_state=$odd stray=$(git status --porcelain | grep -E '^\?\? ' | grep -v '\.unshit' | wc -l)" > $R/kill-$D.summary
$R/unshit fix . --apply > $R/kill-$D.rerun 2>&1
echo "tsc_errors=$(npx tsc --noEmit -p tsconfig.json 2>\&1 | grep -c 'error TS')" >> $R/kill-$D.summary
echo "after_rerun_diff_vs_final: $(diff -rq --exclude=node_modules --exclude=.git --exclude=.unshit $K $R/run-umami 2>&1 | wc -l)" >> $R/kill-$D.summary
