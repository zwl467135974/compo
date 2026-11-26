#!/usr/bin/env bash
# Hand test for .zcode/hooks/think-budget.mjs — the way the ZCode hook runner
# would call it: the hook input on stdin, decision on stdout / by exit code.
# Run: bash .zcode/hooks/test-think-budget.sh
set -u
hook="$(cd "$(dirname "$0")" && pwd)/think-budget.mjs"
project="$(cd "$(dirname "$0")/../.." && pwd)"
export CLAUDE_PROJECT_DIR="$project"

node --check "$hook" || exit 1
rm -f "$TMP"/zcode-think-budget/*.json 2>/dev/null

run() { # run <label> <json-input> <expected: allow|deny>
  local out code
  out="$(printf '%s' "$2" | node "$hook")"; code=$?
  local got=allow
  case "$out" in *'"permissionDecision":"deny"'*) got=deny;; esac
  if [ "$got" = "$3" ] && [ "$code" = 0 ]; then echo "  ok  $1"; else echo "FAIL  $1 (got $got, exit $code)"; echo "$out" | head -c 300; echo; FAILED=1; fi
}
FAILED=0
full='{"hook_event_name":"PreToolUse","tool_name":"Bash","cwd":"'"$project"'","tool_input":{"command":"npm test"}}'
camel='{"toolName":"Bash","toolInput":{"command":"npm run typecheck"}}'
run 'first full run passes (camelCase input)'      "$camel" allow
run 'the same tree, another full run: refused'     "$full" deny
run '…snake_case input parses too, same answer'    "$full" deny
run 'RETRY=1 is the explicit way around'           '{"tool_input":{"command":"RETRY=1 npm test"}}' allow
run 'one test file is never touched'               '{"tool_input":{"command":"npx tsx test/reconcile.test.ts"}}' allow
run 'any other command is never touched'           '{"tool_input":{"command":"git status && npm run build"}}' allow
run 'not JSON at all'                              'garbage' allow
run 'empty input'                                  '' allow

# a change in the tree — a new untracked file — makes the full run legitimate again
marker="$project/.think-budget-probe"
echo probe > "$marker"
run 'a changed tree may run in full'               "$full" allow
rm -f "$marker"

# an unreadable project directory must not block anything
out="$(printf '%s' "$full" | CLAUDE_PROJECT_DIR="$project/no-such-dir" node "$hook")"
case "$out" in *deny*) echo "FAIL  a broken project path blocked a run"; FAILED=1;; *) echo "  ok  a broken project path blocks nothing";; esac

rm -f "$TMP"/zcode-think-budget/*.json 2>/dev/null
[ "$FAILED" = 0 ] && echo "think-budget: all good" || { echo "think-budget: FAILED"; exit 1; }
