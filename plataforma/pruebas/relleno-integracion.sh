#!/usr/bin/env bash
# Prueba de integración de «rellenar una magnitud desde las tramas retenidas» (docs/10 §8.4 punto 73 (vi) y (vii); docs/19 §4 AB, punto 4),
# contra una base REAL y desechable:
#   bash plataforma/pruebas/relleno-integracion.sh
# Qué hace: levanta una base DESECHABLE con la imagen de la base de la plataforma, SIN RED (--network none), con los datos en memoria y TODAS
# las migraciones de db/init (copiadas a una carpeta temporal, montada solo lectura; conexión por el socket Unix de una carpeta temporal propia,
# sin publicar puertos); compila el backend y corre backend/integracion/relleno.ts con tsx: las tramas entran por el pipeline real
# (RecepcionService), el relleno se pide por POST /dispositivos/{id}/canales y se comprueba contra la base (sin duplicar, sin efectos
# laterales, con tope y continuación, EXPLAIN y tiempo medido). No toca la pila en marcha. Al salir (bien, mal o con Ctrl+C) borra el
# contenedor y las carpetas temporales. Termina con «relleno-integracion: N de N comprobaciones» y sale 1 si algo falla.
set -uo pipefail
cd "$(dirname "$0")/.."                       # plataforma/

IMAGEN="${RELLENO_IMAGEN:-}"
if [ -z "$IMAGEN" ]; then
  # Solo se lee la imagen del contenedor de la base en marcha (docker inspect); no se usa ni se modifica.
  cid=$(docker ps -q --filter "label=com.docker.compose.service=timescaledb" | head -1)
  [ -n "$cid" ] && IMAGEN=$(docker inspect --format '{{.Image}}' "$cid")
  if [ -z "$IMAGEN" ] || ! docker image inspect "$IMAGEN" >/dev/null 2>&1; then
    IMAGEN=$(docker build -q db/imagen) || { echo "FALLA no pude construir la imagen de la base (db/imagen)"; exit 1; }
  fi
fi
NOMBRE="${RELLENO_INTEGRACION_PREFIJO:-relleno-integracion}-$$"
TRABAJO=$(mktemp -d "${TMPDIR:-/tmp}/relleno-integracion.XXXXXX") || { echo "FALLA no pude crear la carpeta de trabajo"; exit 1; }
SOCK=$(mktemp -d /tmp/rl-sock.XXXXXX) || { echo "FALLA no pude crear la carpeta del socket"; rm -rf "$TRABAJO"; exit 1; }
limpiar() { docker stop -t 15 "$NOMBRE" >/dev/null 2>&1; docker rm -f -v "$NOMBRE" >/dev/null 2>&1; rm -rf "$TRABAJO" "$SOCK" 2>/dev/null; }
trap limpiar EXIT
mkdir -p "$TRABAJO/init" && chmod 703 "$SOCK"
cp db/init/*.sql "$TRABAJO/init/"
n_mig=$(ls db/init/*.sql | wc -l)
[ "$n_mig" -ge 31 ] || { echo "FALLA se esperaban al menos 31 migraciones en db/init (hay $n_mig)"; exit 1; }
CLAVE_DUENO=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')
CLAVE_APP=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')

docker run -d --rm --label proposito=relleno-integracion --name "$NOMBRE" --network none --tmpfs /var/lib/postgresql/data:size=512m --shm-size=256m \
  -e POSTGRES_USER=plataforma -e POSTGRES_DB=plataforma -e POSTGRES_PASSWORD="$CLAVE_DUENO" \
  -v "$TRABAJO/init:/docker-entrypoint-initdb.d:ro" -v "$SOCK:/sock" \
  "$IMAGEN" postgres -c timescaledb.max_background_workers=0 -c timescaledb.telemetry_level=off -c unix_socket_directories=/var/run/postgresql,/sock >/dev/null \
  || { echo "FALLA no pude levantar la base desechable"; exit 1; }
psql_() { docker exec -i "$NOMBRE" psql -X -q -v ON_ERROR_STOP=1 -U plataforma -d plataforma "$@"; }
# La imagen arranca, aplica las migraciones y reinicia una vez: se espera a que responda tres veces seguidas y a que exista lo de la última.
seguidas=0
for _ in $(seq 1 120); do
  if psql_ -tAc "SELECT 1 FROM magnitud WHERE codigo = 'snr' AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'preferencia' AND column_name = 'magnitudes_ocultas')" 2>/dev/null | grep -q 1; then seguidas=$((seguidas + 1)); else seguidas=0; fi
  [ "$seguidas" -ge 3 ] && break
  sleep 1
done
[ "$seguidas" -ge 3 ] || { echo "FALLA la base desechable no respondió en 120 s"; docker logs --tail 20 "$NOMBRE" 2>&1 | sed 's/^/      /'; exit 1; }
printf "ALTER ROLE plataforma_app PASSWORD '%s';\n" "$CLAVE_APP" | psql_ || { echo "FALLA no pude fijar la clave del rol de la aplicación"; exit 1; }
echo "OK    base desechable con las $n_mig migraciones de db/init"

(
  cd backend
  pnpm build >/dev/null || { echo "FALLA no pude compilar el backend (pnpm build)"; exit 1; }
  [ -S "$SOCK/.s.PGSQL.5432" ] || { echo "FALLA no está el socket de la base desechable en $SOCK"; exit 1; }
  RELLENO_DB_SOCKET="$SOCK" RELLENO_CLAVE_APP="$CLAVE_APP" pnpm exec tsx integracion/relleno.ts
)
