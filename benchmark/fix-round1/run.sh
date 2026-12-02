#!/bin/bash
# usage: run.sh <name> ; verify commands from verify-<name>.sh (run in project dir)
set -u
N=$1; R=${R:-$PWD}; P=$R/run-$N; O=$R/out-$N; U=$R/unshit
rm -rf "$P" "$O"; mkdir -p "$O"; cp -a "$R/base-$N" "$P"; cd "$P"
git rev-parse --short HEAD > "$O/commit.txt"
git status --porcelain | grep -v '^?? \.unshit' > "$O/dirty-before.txt"
tree() { find . \( -name node_modules -o -name .git -o -name .unshit \) -prune -o -type f -print0 | sort -z | xargs -0 shasum 2>/dev/null | shasum | cut -d' ' -f1; }
bash "$R/verify-$N.sh" > "$O/verify-before.txt" 2>&1
h0=$(tree)
{ time "$U" fix . > "$O/preview.txt" 2>&1; } 2> "$O/preview-time.txt"; echo "exit=$?" >> "$O/preview-time.txt"
h1=$(tree); echo "tree_unchanged_after_preview=$([ $h0 = $h1 ] && echo yes || echo NO)" > "$O/checks.txt"
{ time "$U" fix . --apply > "$O/apply.txt" 2>&1; } 2> "$O/apply-time.txt"; echo "exit=$?" >> "$O/apply-time.txt"
git status --porcelain | grep -v '^?? \.unshit' > "$O/dirty-after.txt"
git diff --stat > "$O/diffstat.txt"; git diff > "$O/apply.diff"
bash "$R/verify-$N.sh" > "$O/verify-after.txt" 2>&1
{ time "$U" fix . > "$O/rerun-preview.txt" 2>&1; } 2> /dev/null
h2=$(tree)
"$U" fix . --apply > "$O/rerun-apply.txt" 2>&1; h3=$(tree)
echo "rerun_apply_changed_tree=$([ $h2 = $h3 ] && echo no || echo YES)" >> "$O/checks.txt"
echo done > "$O/DONE"
