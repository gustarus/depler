#!/usr/bin/env bash
# Explicit integration test on a disposable Docker network. No host ports.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(mktemp -d)
id="depler-cache-$$-$RANDOM"
tag="$id:check"
builders=()
cleanup() {
  set +e
  for builder in "${builders[@]}"; do docker buildx rm "$builder" >/dev/null; done
  docker rm -f "$id" "$id-base" >/dev/null 2>&1
  docker network rm "$id" >/dev/null
  docker image rm "$tag" >/dev/null 2>&1
  rm -rf -- "$tmp"
}
trap cleanup EXIT
docker network create "$id" >/dev/null
docker run -d --name "$id" --network "$id" --network-alias registry registry:2 >/dev/null
docker create --name "$id-base" alpine:3.20 >/dev/null
docker export "$id-base" > "$tmp/rootfs.tar"
cat > "$tmp/buildkit.toml" <<'EOF'
[registry."registry:5000"]
  http = true
EOF
cat > "$tmp/Dockerfile" <<'EOF'
FROM scratch AS dependencies
ADD rootfs.tar /
COPY lockfile /lockfile
RUN cat /proc/sys/kernel/random/uuid > /dependency
FROM dependencies AS tested
COPY source /source
RUN test "$(cat /source)" = pass && cat /proc/sys/kernel/random/uuid > /tested
FROM scratch AS runtime
COPY --from=tested /dependency /dependency
COPY --from=tested /tested /tested
EOF
cat > "$tmp/depler.json" <<'EOF'
{
  "build": {"cache": {"enabled": true, "ref": "registry:5000/test:buildcache"}},
  "image": {"pull": false}
}
EOF
echo 1 > "$tmp/lockfile"
echo pass > "$tmp/source"
new_builder() {
  export BUILDX_BUILDER="$id-$1"
  builders+=("$BUILDX_BUILDER")
  docker buildx create --driver docker-container --name "$BUILDX_BUILDER" \
    --driver-opt "network=$id" --buildkitd-config "$tmp/buildkit.toml"
}
build() {
  node "$root/dist/index.js" build --with-tests --tag "$tag" --config "$tmp/depler.json" "$@" "$tmp"
}
layers() {
  local result
  result=$(docker image inspect --format "{{index .RootFS.Layers $1}}" "$tag") || exit 1
  [[ "$result" = sha256:* ]] || exit 1
  echo "$result"
}
new_builder first
build
deps=$(layers 0)
tests=$(layers 1)
new_builder second
build
warm_deps=$(layers 0)
warm_tests=$(layers 1)
test "$warm_deps" = "$deps" || { echo "Cache miss for unchanged dependencies" >&2; exit 1; }
test "$warm_tests" != "$tests" || { echo "Test layer was reused" >&2; exit 1; }
echo 2 > "$tmp/lockfile"
build
rebuilt=$(layers 0)
test "$rebuilt" != "$deps" || { echo "Image still contains old dependencies" >&2; exit 1; }
echo fail > "$tmp/source"
if build > "$tmp/failure.log" 2>&1; then
  echo 'A failing test produced an image' >&2
  exit 1
fi
grep -q 'exit code: 1' "$tmp/failure.log"
echo pass > "$tmp/source"
deps=$(layers 0)
build --no-cache
rebuilt=$(layers 0)
test "$rebuilt" != "$deps" || { echo "Image still contains old dependencies" >&2; exit 1; }
echo 'Verified registry reuse, required tests, lockfile changes and clean builds'
