#!/usr/bin/env bash
#
# Redeploy della Edge Function "emergenze" su Supabase via Management API.
# Supporta più file (core.ts, dispatch.ts, channel.ts, channels/*.ts, index.ts).
# Non richiede la Supabase CLI: usa curl + un Personal Access Token.
#
# USO:   ./scripts/deploy.sh
# REQUISITI in .env (gitignorato): SUPABASE_ACCESS_TOKEN (sbp_...).
#   Per lo smoke test servono anche SUPABASE_URL e SUPABASE_SERVICE_KEY.
# Variabili opzionali: SUPABASE_PROJECT_REF, SKIP_SMOKE=1
#
set -euo pipefail

PROJECT_REF="${SUPABASE_PROJECT_REF:-pfzfegfaagzeupopqaqj}"
FUNC="emergenze"
cd "$(dirname "$0")/.."
[ -f .env ] && { set -a; . ./.env; set +a; }

if [ -z "${SUPABASE_ACCESS_TOKEN:-}" ]; then
  echo "✗ Manca SUPABASE_ACCESS_TOKEN (in .env o in ambiente)." >&2; exit 1
fi

DIR="supabase/functions/${FUNC}"
[ -f "$DIR/index.ts" ] || { echo "✗ Non trovo $DIR/index.ts" >&2; exit 1; }

# Costruisce un -F file=@... per ogni .ts, con filename = path relativo alla funzione.
FILE_ARGS=()
while IFS= read -r f; do
  rel="${f#"$DIR"/}"
  FILE_ARGS+=(-F "file=@${f};filename=${rel};type=application/typescript")
done < <(find "$DIR" -name '*.ts' -type f | sort)
echo "→ Deploy '${FUNC}' (${#FILE_ARGS[@]} file) sul progetto ${PROJECT_REF} ..."
printf '   • %s\n' $(find "$DIR" -name '*.ts' -type f | sed "s#$DIR/##" | sort)

RESP=$(curl -s -X POST "https://api.supabase.com/v1/projects/${PROJECT_REF}/functions/deploy?slug=${FUNC}" \
  -H "Authorization: Bearer ${SUPABASE_ACCESS_TOKEN}" \
  -F 'metadata={"name":"'"${FUNC}"'","entrypoint_path":"index.ts","verify_jwt":true};type=application/json' \
  "${FILE_ARGS[@]}")

VER=$(printf '%s' "$RESP" | python3 -c "import sys,json
try:
    d=json.load(sys.stdin); print(d.get('version','') if d.get('status')=='ACTIVE' else '')
except Exception: print('')")
if [ -z "$VER" ]; then
  echo "✗ Deploy fallito. Risposta:" >&2; echo "$RESP" | head -c 900 >&2; echo >&2; exit 1
fi
echo "✓ Deploy ok — versione ${VER} ACTIVE."

if [ "${SKIP_SMOKE:-0}" = "1" ]; then exit 0; fi
if [ -n "${SUPABASE_URL:-}" ] && [ -n "${SUPABASE_SERVICE_KEY:-}" ]; then
  echo "→ Selftest (nessun invio)..."
  curl -s -X POST "${SUPABASE_URL}/functions/v1/${FUNC}?mode=selftest" \
    -H "Authorization: Bearer ${SUPABASE_SERVICE_KEY}" -H "Content-Type: application/json" -d '{}' | head -c 500; echo
fi
