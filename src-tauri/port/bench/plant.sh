# plant.sh <file> <old> <new> <compare script> <count>: plant one bug, run one comparison, always restore.
set -u; F=$1; K=$(mktemp); cp "$F" "$K"; trap 'cp "$K" "$F"; touch "$F"; rm -f "$K"; (cd src-tauri && PATH=$HOME/.cargo/bin:$PATH cargo build -q -p liteplus-server --example compare)' EXIT
python3 - "$F" "$2" "$3" <<'PY'
import sys; p,a,b=sys.argv[1:]; s=open(p).read(); assert s.count(a)==1,(a,s.count(a)); open(p,'w').write(s.replace(a,b))
PY
(cd src-tauri && PATH=$HOME/.cargo/bin:$PATH cargo build -q -p liteplus-server --example compare 2>&1 | grep -E "^error")
echo "planted [$2 -> $3]: $(TZ=UTC nice npx tsx "$4" src-tauri/target/debug/examples/compare 7 "$5" | tail -1 | grep -oE 'differ \{[^}]*\}')"
