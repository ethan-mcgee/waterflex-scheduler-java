#!/usr/bin/env bash
# The portal's image as Compose runs it: web/Dockerfile's image against a throwaway Postgres on its own Docker network.
# The browser tests run `next dev` on the runner, so only this check would notice an image that lacks a tool, a native
# library or a command the portal's containers use. CI runs it on every change ("Portal image"); it also runs on a
# workstation, beside a running stack:
#
#   bash infra/check-web-image.sh [<output directory>] [<image to check instead of building one>]
#
# It runs every command the Compose files give the image (migrations, the client list, the Hurst Water setup, the
# overnight worker, the portal), npm and npx as web/docker provides them, and the demo seed; asks the portal for its
# pages; and checks that the worker and the portal end on Docker's stop signal rather than being killed. What the setup
# wrote goes to rows.txt, so two images can be compared. Everything it starts is removed at the end.
set -euo pipefail
export MSYS_NO_PATHCONV=1

repository=$(cd "$(dirname "$0")/.." && { pwd -W 2> /dev/null || pwd; })
cd "$repository"
out=${1:-"${RUNNER_TEMP:-$repository/.scratch}/web-image-check"}
image=${2:-}
mkdir -p "$out"
name=waterflex-web-image-check-$$
network=$name database=$name-db portal=$name-portal worker=$name-worker
url=postgresql://waterflex:waterflex@$database:5432/waterflex
failures=0

pass() { echo "PASS $*"; }
fail() { echo "FAIL $*"; failures=$((failures + 1)); }
expect() { # <label> <expected> <actual>
  if [ "$2" = "$3" ]; then pass "$1"; else fail "$1: expected $2, got $3"; fi
}
cleanup() {
  for container in "$portal" "$worker" "$database"; do
    docker logs "$container" > "$out/${container#"$name-"}.log" 2>&1 || true
    docker rm --force --volumes "$container" > /dev/null 2>&1 || true
  done
  docker network rm "$network" > /dev/null 2>&1 || true
}
trap cleanup EXIT
# A command in the image, on the check's database. Its output is kept, and shown when it fails.
in_image() { # <label> <command...>
  local label=$1 log
  log=$out/$(tr -cs 'a-zA-Z0-9' '-' <<< "$1").log
  shift
  if docker run --rm --network "$network" -e "DATABASE_URL=$url" -v "$out/import:/import:ro" "$image" "$@" > "$log" 2>&1; then pass "$label"
  else fail "$label"; tail -n 20 "$log"; fi
}
sql() { docker exec "$database" psql -U waterflex -d waterflex -v ON_ERROR_STOP=1 -tA -c "$1"; }

echo "== Building"
docker build --quiet --tag waterflex-scheduler-postgres:web-image-check infra/images/postgres > /dev/null
if [ -z "$image" ]; then
  image=waterflex-scheduler-web:image-check
  docker build --quiet --tag "$image" web > /dev/null
fi
echo "Checking $image"

docker network create "$network" > /dev/null
docker run --detach --name "$database" --network "$network" -e POSTGRES_USER=waterflex -e POSTGRES_PASSWORD=waterflex \
  -e POSTGRES_DB=waterflex waterflex-scheduler-postgres:web-image-check > /dev/null
ready=
for _attempt in $(seq 1 60); do
  # Over TCP: the first start's own setup server answers on the socket only.
  if docker exec "$database" pg_isready -h 127.0.0.1 -U waterflex -d waterflex > /dev/null 2>&1; then ready=1; break; fi
  sleep 1
done
[ -n "$ready" ] || { echo "FAIL the database did not start"; exit 1; }

# Made-up import files in the columns the importers document.
mkdir -p "$out/import"
cat > "$out/import/reason-codes.csv" <<'CSV'
code,label,minutes,buffer_pct,history_count
A1,Filter change,30,0.15,12
A2,Softener service,60,10%,7
B1,Éclair fitting,45,,
CSV
cat > "$out/import/accounts.csv" <<'CSV'
account_number,house_number,street,city,state,postal_code,latitude,longitude,name
1001,100,Main St,Paso Robles,CA,93446,35.6266,-120.691,Zoë Example
1002,200,Grand Ave,Grover Beach,CA,93433,35.1211,-120.6171,Test Person
CSV

echo "== The Compose files' commands"
in_image "npx prisma migrate deploy (schema-migrate)" npx prisma migrate deploy
in_image "npx tsx scripts/seed-client.ts (hurst-water-setup)" \
  npx tsx scripts/seed-client.ts --spec scripts/clients/hurst-water.json --data /import
in_image "the same setup again changes nothing" \
  npx tsx scripts/seed-client.ts --spec scripts/clients/hurst-water.json --data /import
in_image "npx tsx scripts/write-client-list.ts (portal-clients)" npx tsx scripts/write-client-list.ts /tmp/clients.json
{
  sql "select id, name from client order by id"
  sql "select code, name, \"estDurationMin\", \"bufferPct\", \"historyCount\" from service_catalog where \"clientId\" = 'hurst-water' order by code"
  sql "select \"accountNumber\", name, city, lat, lng from account where \"clientId\" = 'hurst-water' order by \"accountNumber\""
  sql "select name, active from technician order by name"
} > "$out/rows.txt"
expect "the setup wrote the reason codes" 3 "$(sql "select count(*) from service_catalog where \"clientId\" = 'hurst-water'")"
expect "the setup wrote the accounts" 2 "$(sql "select count(*) from account where \"clientId\" = 'hurst-water'")"

echo "== Other commands"
in_image "npx prisma db seed" npx prisma db seed
in_image "npm run prebuild (the map worker's copy)" npm run prebuild
in_image "npm run passes arguments on" npm run clients:list -- /tmp/clients.json
in_image "bash is there" bash -c 'exit 0'

echo "== The overnight worker"
docker run --detach --name "$worker" --network "$network" -e "DATABASE_URL=$url" -e SCHEDULER_API_URL=http://127.0.0.1:9 \
  "$image" npm run overnight:worker > /dev/null
beats=0
for _attempt in $(seq 1 30); do
  beats=$(sql 'select count(*) from portal_overnight_worker' 2> /dev/null || echo 0)
  [ "$beats" -ge 1 ] && break
  sleep 1
done
expect "the worker reports that it is alive" 1 "$beats"
docker stop --time 20 "$worker" > /dev/null
expect "the worker ends on Docker's stop signal" 0 "$(docker inspect --format '{{.State.ExitCode}}' "$worker")"

echo "== The portal"
docker run --detach --name "$portal" --network "$network" --publish 127.0.0.1::3000 -e "DATABASE_URL=$url" \
  -e LOCAL_BOOKING_TESTS=true "$image" > /dev/null
address=http://$(docker port "$portal" 3000/tcp | head -n 1)
for _attempt in $(seq 1 60); do
  curl --silent --output /dev/null "$address/" && break
  sleep 1
done
worker_file=$(docker exec "$portal" ls public/maplibre | head -n 1)
for path in / /api/health /branches /dispatch/availability /dispatch/testing /settings /settings/accounts /settings/reason-codes \
  /settings/optimizer /technicians /technicians/time-off /work-orders/archive /work-orders/follow-up /work-orders/optimize \
  /work-orders/outstanding /work-orders/recurring /work-orders/schedule /work-orders/statistics /book "/maplibre/$worker_file"; do
  expect "$path" 200 "$(curl --silent --location --max-time 30 --output "$out/page.html" --write-out '%{http_code}' "$address$path" || true)"
done
started=$SECONDS
docker stop --time 20 "$portal" > /dev/null
if (( SECONDS - started < 15 )); then pass "the portal ends on Docker's stop signal"
else fail "the portal ignored Docker's stop signal"; fi

echo
if (( failures > 0 )); then echo "$failures check(s) failed; logs are in $out"; exit 1; fi
echo "Every check passed"
