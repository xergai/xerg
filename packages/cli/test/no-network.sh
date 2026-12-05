#!/bin/bash
# The CLI with the network itself switched off: scans the fixture repos, lists the graphs, serves every MCP
# tool, exports every format and serves the viewer, where only loopback exists (a network namespace,
# or a container with --network none).
#   test/no-network.sh unshare <xerg.js>            # here, if unprivileged namespaces are allowed
#   test/no-network.sh docker <xerg-xerg-0.1.0.tgz> # in a node:22 container, the tarball installed offline
set -euo pipefail
mode="$1"; target="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
here="$(cd "$(dirname "$0")" && pwd)"
fixtures="$(cd "$here/../../../tests/e2e/fixtures/repos" && pwd)"

# What runs inside: plain sh, so it works in the container too. $XERG is how to run the CLI there.
inside='
set -eu
work=$(mktemp -d); data=$(mktemp -d)
for r in monorepo gitlab-app bitbucket-app; do
  cp -r "$FIXTURES/$r" "$work/$r"
  (cd "$work/$r" && git init -q -b main && git add -A && git -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false commit -q -m x && git remote add origin "git@github.com:acme/$r.git")
done
$XERG scan "$work" --graph acme --data-dir "$data"
$XERG graphs --data-dir "$data" > /dev/null
calls='"'"'{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","clientInfo":{"name":"t","version":"0"}}}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"overview","arguments":{}}}
{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"search","arguments":{"query":"stripe"}}}
{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"get_node","arguments":{"node":"stripe"}}}
{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"impact","arguments":{"node":"stripe"}}}
{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"owners","arguments":{"node":"stripe"}}}
{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"what_changed","arguments":{}}}
{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"where_used","arguments":{"name":"STRIPE"}}}'"'"'
answers=$(printf "%s\n" "$calls" | $XERG mcp --graph acme --data-dir "$data")
n=$(printf "%s\n" "$answers" | grep -c "\"jsonrpc\"")
[ "$n" = 8 ] || { echo "expected 8 answers, got $n"; exit 1; }
if printf "%s\n" "$answers" | grep -q "\"isError\":true"; then echo "a tool failed"; exit 1; fi
$XERG export --graph acme --data-dir "$data" --html "$data/a.html" --json "$data/a.json" --csv "$data/a.csv" --md - > /dev/null
for f in a.html a.json a.csv; do [ -s "$data/$f" ] || { echo "no $f"; exit 1; }; done
$XERG view --no-open --graph acme --data-dir "$data" > "$data/view.out" &
view=$!
trap "kill $view 2>/dev/null || true" EXIT
i=0; until grep -q "k=" "$data/view.out" 2>/dev/null; do i=$((i + 1)); [ $i -lt 100 ] || { echo "xerg view printed no address"; exit 1; }; sleep 0.1; done
url=$(grep -o "http://127.0.0.1:[0-9]*/?k=[A-Za-z0-9_-]*" "$data/view.out")
node -e "fetch(process.argv[1]).then((r) => process.exit(r.status === 200 ? 0 : 1))" "$url" || { echo "the viewer did not answer"; exit 1; }
kill -TERM $view; wait $view || true
echo "No network: scanned 3 repos, answered every MCP tool, exported every format and served the viewer."
'

case "$mode" in
  unshare)
    # A new namespace's loopback starts down; the viewer needs it (with python3 where ip isn't installed).
    lo_up='command -v ip >/dev/null && ip link set lo up || python3 -c "import fcntl, socket, struct; s = socket.socket(); f = struct.unpack_from(\"16xH\", fcntl.ioctl(s, 0x8913, struct.pack(\"16s24x\", b\"lo\")))[0]; fcntl.ioctl(s, 0x8914, struct.pack(\"16sH22x\", b\"lo\", f | 1))"'
    unshare -rn env FIXTURES="$fixtures" XERG="node $target" sh -c "$lo_up || exit 1
$inside" ;;
  docker)
    docker run --rm --network none -v "$target:/pkg/xerg.tgz:ro" -v "$fixtures:/fixtures:ro" -e FIXTURES=/fixtures -e XERG=xerg node:22 \
      sh -c "npm install -g /pkg/xerg.tgz --offline --no-audit --no-fund --loglevel=error || exit 1
$inside" ;;
  *) echo "Usage: $0 unshare <xerg.js> | docker <tarball>"; exit 2 ;;
esac
