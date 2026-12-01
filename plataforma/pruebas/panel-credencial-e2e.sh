#!/usr/bin/env bash
# «Credencial y baja» de P6 «Configurar» (docs/19 §4, AB, punto 7), de extremo a extremo en navegadores reales contra la pila de desarrollo. Por
# cada navegador (Chromium y Firefox, los de Playwright) y cada ancho (390 px, teléfono; 1 280 px, escritorio): un operador técnico del sitio de
# descarte ve «Dar de baja» desactivado (exige administrador) y «Rotar la credencial» activo; un administrador del sitio rota la credencial
# (confirmación, «Cancelar», credencial nueva oculta, «Mostrar la clave», «Ya la cargué») y da de baja el equipo (confirmación, aviso con las
# credenciales revocadas), y la base queda con el evento de rotación, la credencial anterior inactiva y el estado «baja»; sin desplazamiento
# horizontal ni errores de JavaScript. El recorrido lo hace backend/panel/e2e/credencial.mjs.
#   bash plataforma/pruebas/panel-credencial-e2e.sh
#   E2E_CAPTURAS=<carpeta> bash plataforma/pruebas/panel-credencial-e2e.sh      (guarda capturas, con la clave siempre oculta; por defecto, ninguna)
#   E2E_NAVEGADORES=chromium bash …                                             (uno solo)
# Salida: 0 todo bien; 1 alguna falla (también si algo quedó en la base o en el broker al salir); 2 uso; 3 OMITIDO (sin backend, sin la ruta de
# credencial o sin los navegadores de Playwright): nunca se cuenta como aprobado. Datos propios y desechables: un sitio cb-NNNNNN con la zona
# «Norte», un equipo MQTT cbNNNNNN-<navegador>-<ancho> por caso (su cliente en el broker local se crea al dar de alta y la baja lo borra) y
# personas @ejemplo.invalid (RFC 2606). La aplicación no puede borrar sitios ni equipos dados de baja; esta limpieza lo hace como dueño de la
# base, al salir, también si algo falla (trap), solo de lo de esta corrida, y cuenta lo que quedó en la base y en el broker: debe ser 0. Las
# claves se generan aquí y viajan por la entrada estándar; ninguna se imprime. No corre la semilla ni toca otras cuentas ni otros sitios.
set -u
set +x
AQUI="$(cd "$(dirname "$0")" && pwd)"
PLAT="$AQUI/.."
PANEL="$PLAT/backend/panel"
API="http://127.0.0.1:3000"
BASE="${E2E_PANEL:-$API}"
. "$AQUI/lib-personas.sh"
sql() { docker compose -f "$PLAT/docker-compose.yml" exec -T timescaledb psql -X -U plataforma -d plataforma -v ON_ERROR_STOP=1 -tA -q "$@"; }

omitir() { echo "OMITIDO $1"; exit 3; }
curl -fs -m 3 "$API/salud" >/dev/null || omitir "el backend no responde en $API (docker compose up -d en plataforma/)"
curl -fs -m 3 "$BASE/panel/" | grep -q '<div id="app">' || omitir "no hay panel en $BASE/panel/ (¿imagen sin construir o pnpm dev sin arrancar?)"
curl -s -m 3 -o /dev/null -w '%{http_code}' -X POST -H 'Content-Type: application/json' -d '{}' "$API/dispositivos/00000000-0000-0000-0000-000000000000/credencial" | grep -q '^401$' \
  || omitir "el backend no tiene POST /dispositivos/{id}/credencial (sin sesión debe responder 401; un 404 es una ruta inexistente)"
NAVS="${E2E_NAVEGADORES:-chromium firefox}"
for n in $NAVS; do case "$n" in chromium|firefox) ;; *) echo "FALLA E2E_NAVEGADORES admite chromium y firefox (recibí «$n»)"; exit 2 ;; esac; done
for n in $NAVS; do
  (cd "$PANEL" && node -e "const fs=require('node:fs');const p=require('playwright')['$n'];if(!p||!fs.existsSync(p.executablePath()))process.exit(1)") 2>/dev/null \
    || omitir "no está el navegador $n de Playwright (cd plataforma/backend/panel && pnpm exec playwright install $n)"
done

nueva_corrida() {
  N=$(date +%s%N | tail -c 7)
  # Un N vacío o torcido ensancharía los patrones LIKE de la limpieza (borraría lo que no es de la corrida): sin 6 dígitos, no se sigue.
  [[ "$N" =~ ^[0-9]{6}$ ]] || { echo "FALLA el identificador de la corrida no son 6 dígitos («$N»); no se crea ni se limpia nada"; exit 1; }
  SA="cb-$N"; P="cb$N"; DOM="-$N@ejemplo.invalid"
}
nueva_corrida
CAPT="${E2E_CAPTURAS:-}"
[ -n "$CAPT" ] && { mkdir -p "$CAPT" && CAPT="$(cd "$CAPT" && pwd)"; }

restos() {
  sql -F ' ' -c "SELECT (SELECT count(*) FROM sitio WHERE codigo = '$SA'), (SELECT count(*) FROM zona z JOIN sitio s ON s.id = z.sitio_id WHERE s.codigo = '$SA'),
    (SELECT count(*) FROM dispositivo WHERE id_fisico LIKE '$P-%'), (SELECT count(*) FROM usuario WHERE email LIKE '%$DOM'),
    (SELECT count(*) FROM evento e WHERE e.detalle::text LIKE '%$P%' OR e.usuario_id IN (SELECT id FROM usuario WHERE email LIKE '%$DOM')),
    (SELECT count(*) FROM sesion se JOIN usuario u ON u.id = se.usuario_id WHERE u.email LIKE '%$DOM'), (SELECT count(*) FROM usuario_sitio us JOIN usuario u ON u.id = us.usuario_id WHERE u.email LIKE '%$DOM'),
    (SELECT count(*) FROM preferencia pr JOIN usuario u ON u.id = pr.usuario_id WHERE u.email LIKE '%$DOM'), (SELECT count(*) FROM acceso WHERE email_intentado LIKE '%$DOM'),
    (SELECT count(*) FROM credencial c JOIN dispositivo d ON d.id = c.dispositivo_id WHERE d.id_fisico LIKE '$P-%'),
    (SELECT count(*) FROM cuarentena WHERE topico LIKE '%$P-%');"
}
CEROS="0 0 0 0 0 0 0 0 0 0 0"
# Los nombres de los clientes de la corrida que siguen en el broker (uno por línea).
clientes_broker() { docker compose -f "$PLAT/docker-compose.yml" exec -T mosquitto sh -c "grep -o '\"username\":[[:space:]]*\"$P-[a-z0-9-]*\"' /mosquitto/data/dynamic-security.json" 2>/dev/null | sed 's/.*"\([^"]*\)"$/\1/'; }
# Clientes de la corrida que quedaron en el broker (solo nombres; el archivo trae huellas que no se leen): se cuentan las apariciones del prefijo.
broker() { docker compose -f "$PLAT/docker-compose.yml" exec -T mosquitto sh -c "grep -o '\"username\":[[:space:]]*\"$P-[a-z0-9-]*\"' /mosquitto/data/dynamic-security.json | wc -l" 2>/dev/null | tr -d '[:space:]'; }

# El identificador tiene que estar libre ANTES de armar la limpieza: si ya hay algo con él, la limpieza lo borraría sin haberlo creado.
libre=""
for intento in 1 2 3 4 5; do
  r=$(restos 2>/dev/null) || { echo "FALLA no se pudo comprobar en la base si el identificador de la corrida está libre"; exit 1; }
  [ "$r" = "$CEROS" ] && { libre=1; break; }
  echo "AVISO el identificador $P ya está en uso en la base ($r): se elige otro"
  nueva_corrida
done
[ -n "$libre" ] || { echo "FALLA no se encontró un identificador de corrida libre en 5 intentos; no se crea ni se limpia nada"; exit 1; }
T=$(mktemp -d "${TMPDIR:-/tmp}/panel-credencial-e2e.XXXXXX") || exit 1

limpiar() {
  # El broker NO se limpia aquí: los clientes del broker los borra la persona, como en panel-cargar-e2e.sh. Un recorrido cortado antes de la
  # baja deja el cliente de su equipo; al salir se nombra cada uno con la orden que lo borra, y la corrida termina en FALLA.
  local c
  for c in $(clientes_broker); do
    [[ "$c" =~ ^$P-[a-z0-9-]+$ ]] || continue
    echo "FALLA quedó el cliente $c en el broker (su equipo no llegó a darse de baja): bórralo con «bash plataforma/pruebas/broker-cliente.sh --borrar $c»"
  done
  sql <<SQL >/dev/null 2>"$T/limpieza.txt" || echo "AVISO no se pudo limpiar todo lo de la corrida $N: $(head -c 300 "$T/limpieza.txt" | tr '\n' ' ')"
BEGIN;
CREATE TEMP TABLE u_e2e AS SELECT id FROM usuario WHERE email LIKE '%$DOM';
CREATE TEMP TABLE d_e2e AS SELECT d.id FROM dispositivo d JOIN zona z ON z.id = d.zona_id JOIN sitio s ON s.id = z.sitio_id WHERE s.codigo = '$SA'
  UNION SELECT id FROM dispositivo WHERE id_fisico LIKE '$P-%';
DELETE FROM medicion WHERE canal_id IN (SELECT id FROM canal WHERE dispositivo_id IN (SELECT id FROM d_e2e));
DELETE FROM trama WHERE dispositivo_id IN (SELECT id FROM d_e2e);
DELETE FROM cuarentena WHERE topico LIKE '%$P-%';
DELETE FROM condicion WHERE dispositivo_id IN (SELECT id FROM d_e2e);
DELETE FROM evento WHERE dispositivo_id IN (SELECT id FROM d_e2e) OR usuario_id IN (SELECT id FROM u_e2e);
DELETE FROM estado_dispositivo WHERE dispositivo_id IN (SELECT id FROM d_e2e);
DELETE FROM credencial WHERE dispositivo_id IN (SELECT id FROM d_e2e);
DELETE FROM regla_umbral WHERE canal_id IN (SELECT id FROM canal WHERE dispositivo_id IN (SELECT id FROM d_e2e));
DELETE FROM canal WHERE dispositivo_id IN (SELECT id FROM d_e2e);
DELETE FROM dispositivo_zona WHERE dispositivo_id IN (SELECT id FROM d_e2e) OR zona_id IN (SELECT z.id FROM zona z JOIN sitio s ON s.id = z.sitio_id WHERE s.codigo = '$SA');
DELETE FROM dispositivo WHERE id IN (SELECT id FROM d_e2e);
DELETE FROM zona WHERE sitio_id IN (SELECT id FROM sitio WHERE codigo = '$SA');
DELETE FROM acceso WHERE email_intentado LIKE '%$DOM' OR usuario_id IN (SELECT id FROM u_e2e);
DELETE FROM sesion WHERE usuario_id IN (SELECT id FROM u_e2e);
DELETE FROM preferencia WHERE usuario_id IN (SELECT id FROM u_e2e);
DELETE FROM usuario_sitio WHERE usuario_id IN (SELECT id FROM u_e2e);
UPDATE usuario SET desactivado_por = NULL WHERE desactivado_por IN (SELECT id FROM u_e2e);
DELETE FROM usuario WHERE id IN (SELECT id FROM u_e2e);
DELETE FROM sitio WHERE codigo = '$SA';
COMMIT;
SQL
  local r b
  r=$(restos 2>/dev/null); b=$(broker)
  echo "lo que quedó de la corrida $N (sitios zonas equipos personas eventos sesiones usuario_sitio preferencias accesos credenciales cuarentena): $r; clientes de la corrida en el broker: ${b:-?}"
  rm -rf "$T"
  { [ "$r" = "$CEROS" ] && [ "${b:-?}" = 0 ]; } || { echo "FALLA quedaron filas o clientes de la corrida $N (base: «$r»; broker: «${b:-?}»)"; exit 1; }
}
trap limpiar EXIT

# ── Datos: el sitio de las personas con la zona «Norte» ──
ZONA=$(sql <<SQL
WITH s AS (INSERT INTO sitio (nombre, codigo, zona_horaria) VALUES ('Prueba e2e de credencial $N', '$SA', 'America/Santiago') RETURNING id),
     z AS (INSERT INTO zona (sitio_id, nombre) SELECT s.id, 'Norte' FROM s RETURNING id)
SELECT id FROM z;
SQL
)
[[ "$ZONA" =~ ^[0-9a-f-]{36}$ ]] || { echo "FALLA no se pudieron crear los datos de prueba ($ZONA)"; exit 1; }
echo "datos de prueba: sitio $SA con una zona; equipos $P-*; personas *$DOM; panel en $BASE"

fallos=0; total_ok=0; total=0
for n in $NAVS; do
  lineas=""
  for ancho in 390 1280; do
    for rol in operador administrador; do
      email="cr-${rol:0:2}-$n-$ancho$DOM"; tmp=$(clave_temporal); nueva=$(clave_temporal)$(clave_temporal)
      persona_temporal "Credencial e2e" "$email" "$SA" "$rol" <<<"$tmp" >/dev/null || { echo "FALLA no se pudo crear $email"; exit 1; }
      lineas+="$ancho"$'\t'"$rol"$'\t'"$email"$'\t'"$tmp"$'\t'"$nueva"$'\n'
    done
  done
  entrada=$(python3 -I -c '
import json, sys
base, nav, compose, zona, pref, capt = sys.argv[1:7]
por = {}
for l in sys.stdin.read().splitlines():
    if not l: continue
    ancho, rol, email, tmp, nueva = l.split("\t")
    por.setdefault(int(ancho), {})[rol] = {"email": email, "temporal": tmp, "nueva": nueva}
casos = [{"ancho": a, "operador": v["operador"], "admin": v["administrador"]} for a, v in por.items()]
print(json.dumps({"base": base, "navegador": nav, "compose": compose, "zona": zona, "prefijo": pref, "capturas": capt or None, "casos": casos}))
' "$BASE" "$n" "$PLAT/docker-compose.yml" "$ZONA" "$P" "$CAPT" <<<"$lineas")
  unset lineas tmp nueva
  (cd "$PANEL" && node e2e/credencial.mjs <<<"$entrada") > "$T/$n.txt" 2>&1; r=$?
  unset entrada
  cat "$T/$n.txt"
  [ "$r" = 0 ] || fallos=$((fallos+1))
  total_ok=$((total_ok + $(grep -c '^OK ' "$T/$n.txt"))); total=$((total + $(grep -cE '^(OK|FALLA) ' "$T/$n.txt")))
done
[ -n "$CAPT" ] && echo "capturas: $CAPT"
echo
if [ "$fallos" = 0 ] && [ "$total" -gt 0 ]; then echo "TODO OK ($total_ok de $total comprobaciones de credencial y baja, en: $NAVS)"; else echo "FALLA $((total - total_ok)) de $total comprobaciones de credencial y baja"; exit 1; fi
