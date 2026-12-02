#!/usr/bin/env bash
# El broker reiniciado CON y SIN persistencia, bajo carga (docs/16 §11 midió solo «sin»: 84 perdidas). Banco desechable; no toca la pila.
#   bash plataforma/pruebas/banco/broker-persistencia.sh [--salida DIR] [--registros DIR] [--reps N]
# Qué hace (el procedimiento completo y la regla de conteo están en docs/16, sección de esta medición):
#   · Banco A (BANCO_PERSISTENCIA=si): N corridas «ordenado» (docker stop = SIGTERM) y N «brusco» (docker kill = SIGKILL), alternadas.
#   · Banco B (control, BANCO_PERSISTENCIA=no): una corrida de cada caso, mismo procedimiento.
#   · Cada corrida: 20 emulados, periodo 1 s, 60 s (la carga de caidas.sh); a los 15 s se para el broker y se vuelve a levantar.
# Variante mínima del banco: compose.persistencia.yml (volumen propio en vez de tmpfs, persistence true con el autosave_interval de la
# configuración real) activada por BANCO_COMPOSE_EXTRA; banco.sh sin esa variable es el de siempre.
# Conteo, por TRAMA (un mensaje MQTT = dos lecturas), sobre las filas «temperatura» del CSV del emulador con estado publicada o rafaga,
# sin emu-0001 y emu-0002 (reloj roto: su marca se descarta y no se puede cruzar por tiempo):
#   enviadas · confirmadas (PUBACK recibido) · guardadas (fila en medicion) · confirmadas sin guardar (la cifra que importa).
# Una corrida que falla se anota como fallida y NO se repite. Resultados: un JSON por corrida y resumen.csv en --salida (sin rutas ni
# direcciones); los registros crudos (CSV de envíos, salidas, perdidas) en --registros, fuera del repositorio.
set -u
YO="$(cd "$(dirname "$0")" && pwd)"
cd "$YO/../.." || exit 1                                  # plataforma/
SAL="$YO/resultados/broker-persistencia-2026-12-01"; REG=""; REPS=3
while [ $# -gt 0 ]; do case "$1" in --salida) SAL="$2"; shift 2;; --registros) REG="$2"; shift 2;; --reps) REPS="$2"; shift 2;; *) echo "opción desconocida: $1"; exit 2;; esac; done
[ -n "$REG" ] || REG=$(mktemp -d "${TMPDIR:-/tmp}/broker-persistencia.XXXXXX") || exit 1
mkdir -p "$SAL" "$REG" || exit 1
B="bash pruebas/banco/banco.sh"
IMG=$(grep -oE 'eclipse-mosquitto:[^ ]+@sha256:[0-9a-f]{64}' docker-compose.yml | head -1)
AUTOSAVE=$(grep -E '^autosave_interval ' mosquitto/config/mosquitto.conf | awk '{print $2}')
[ -n "$IMG" ] && [ -n "$AUTOSAVE" ] || { echo "FALLA no encontré la imagen o el autosave_interval de la configuración real"; exit 1; }
[[ "$REPS" =~ ^[0-9]+$ ]] || { echo "FALLA --reps debe ser un entero"; exit 2; }
[ -z "$(docker ps -aq --filter label=com.docker.compose.project=banco)" ] || { echo "FALLA ya hay contenedores del proyecto banco: apágalos antes (bash pruebas/banco/banco.sh apagar)"; exit 1; }   # no pisa un banco ajeno
export BANCO_COMPOSE_EXTRA=pruebas/banco/compose.persistencia.yml BANCO_AUTOSAVE="$AUTOSAVE"
VOL=banco_datos-broker-prueba
PRIV="${XDG_RUNTIME_DIR:-$HOME/.cache}/plataforma-banco"; CSV="$PRIV/envios.csv"
pg() { docker exec -i banco-timescaledb-1 psql -U plataforma -d plataforma -v ON_ERROR_STOP=1 -tA -F, "$@"; }
ahora() { date +%s; }
sano() { [ "$(docker inspect -f '{{.State.Health.Status}}' "banco-$1-1" 2>/dev/null)" = healthy ]; }
esperar_sano() { local t0=$SECONDS; for _ in $(seq 1 120); do sano mosquitto && sano backend && { echo $((SECONDS - t0)); return 0; }; sleep 1; done; echo ">120"; return 1; }
# Edad (s) del último guardado de mosquitto.db dentro del contenedor en marcha; «sin» si aún no existe.
edad_db() { docker exec banco-mosquitto-1 sh -c 'f=/mosquitto/data/mosquitto.db; [ -f $f ] && echo $(( $(date +%s) - $(stat -c %Y $f) )) || echo sin' 2>/dev/null; }
# Tamaño y edad del archivo con el broker PARADO, desde un contenedor desechable con el volumen en solo lectura y sin el entrypoint (que hace chown).
db_parado() { docker run --rm --entrypoint sh -v "$VOL":/d:ro "$IMG" -c 'f=/d/mosquitto.db; [ -f $f ] && echo "$(stat -c %s $f) $(( $(date +%s) - $(stat -c %Y $f) ))" || echo "sin sin"' 2>/dev/null; }

corrida() { # modo(si|no) caso(ordenado|brusco) n
  local modo="$1" caso="$2" n="$3" id="persistencia-$1-$2-$3" estado=valida motivo=""
  local o="$REG/$id"; mkdir -p "$o"
  echo "== $id"
  sano mosquitto && sano backend || { estado=fallida; motivo="precondición: broker o backend no sanos"; }
  local edad_antes_falla="" db_tam_parado="" db_edad_parado="" rc_codigo="" parada_s="" listo_s="" t_falla_ms=""
  if [ $estado = valida ]; then
    $B correr --dispositivos 20 --periodo 1 --jitter 0.1 --duracion 60 > "$o/correr.log" 2>&1 & local E=$!
    sleep 15
    edad_antes_falla=$(edad_db)
    docker update --restart=no banco-mosquitto-1 > /dev/null    # el broker del banco es desechable: sin esto, tras un kill Docker lo levanta solo y se mezcla con el start de abajo
    t_falla_ms=$(date +%s%3N); local t0=$SECONDS
    if [ "$caso" = ordenado ]; then docker stop banco-mosquitto-1 > /dev/null 2>&1; else docker kill banco-mosquitto-1 > /dev/null 2>&1; fi
    parada_s=$((SECONDS - t0))
    rc_codigo=$(docker inspect -f '{{.State.ExitCode}}' banco-mosquitto-1)
    read -r db_tam_parado db_edad_parado <<< "$(db_parado)"
    docker start banco-mosquitto-1 > /dev/null 2>&1; docker update --restart=unless-stopped banco-mosquitto-1 > /dev/null
    listo_s=$(esperar_sano) || { estado=fallida; motivo="el broker o el backend no volvieron sanos en 120 s"; }
    wait $E || { estado=fallida; motivo="${motivo:+$motivo; }el emulador terminó con error"; }
    cp "$CSV" "$o/envios.csv" 2>/dev/null
    sleep 30
  fi
  local guardadas_prev=-1 g=0 estables=0
  if [ $estado = valida ]; then
    $B evaluar "$CSV" > "$o/evaluar.log" 2>&1                                    # carga banco.envio
    for _ in $(seq 1 40); do                                                     # calma: el conteo no cambia en dos lecturas seguidas
      g=$(pg -c "SELECT count(*) FROM medicion m JOIN canal c ON c.id=m.canal_id JOIN dispositivo d ON d.id=c.dispositivo_id WHERE d.id_fisico LIKE 'emu-%' AND c.magnitud_codigo='temperatura'")
      if [ "$g" = "$guardadas_prev" ]; then estables=$((estables+1)); [ $estables -ge 2 ] && break; else estables=0; fi
      guardadas_prev=$g; sleep 5
    done
    [ $estables -ge 2 ] || { estado=fallida; motivo="el conteo de la base no se estabilizó"; }
  fi
  local enviadas=null confirmadas=null guardadas=null conf_sin=null sinconf_guard=null sinconf_sin=null mitad=null resumen=null perdidas_n=0
  if [ $estado = valida ] || [ -s "$o/envios.csv" ]; then
    local fila
    fila=$(pg -c "
      WITH e AS (SELECT id, tiempo, estado, enviado_en, confirmado_en FROM banco.envio
                  WHERE magnitud='temperatura' AND estado IN ('publicada','rafaga') AND id NOT IN ('emu-0001','emu-0002')),
      c AS (SELECT e.*,
              EXISTS (SELECT 1 FROM medicion m JOIN canal ca ON ca.id=m.canal_id JOIN dispositivo d ON d.id=ca.dispositivo_id
                       WHERE d.id_fisico=e.id AND ca.magnitud_codigo='temperatura' AND m.tiempo=e.tiempo) AS gt,
              EXISTS (SELECT 1 FROM medicion m JOIN canal ca ON ca.id=m.canal_id JOIN dispositivo d ON d.id=ca.dispositivo_id
                       WHERE d.id_fisico=e.id AND ca.magnitud_codigo='humedad' AND m.tiempo=e.tiempo) AS gh
              FROM e)
      SELECT count(*), count(*) FILTER (WHERE confirmado_en IS NOT NULL), count(*) FILTER (WHERE gt),
             count(*) FILTER (WHERE confirmado_en IS NOT NULL AND NOT gt), count(*) FILTER (WHERE confirmado_en IS NULL AND gt),
             count(*) FILTER (WHERE confirmado_en IS NULL AND NOT gt), count(*) FILTER (WHERE gt <> gh) FROM c") \
      && IFS=, read -r enviadas confirmadas guardadas conf_sin sinconf_guard sinconf_sin mitad <<< "$fila"
    # Las confirmadas sin guardar, con su tiempo relativo a la falla (ms): cuándo salieron y cuándo las confirmó el broker.
    pg -c "COPY (SELECT id, round(extract(epoch FROM enviado_en)*1000 - $t_falla_ms) AS enviada_ms_desde_falla,
                       round(extract(epoch FROM confirmado_en)*1000 - $t_falla_ms) AS confirmada_ms_desde_falla, estado
                  FROM banco.envio v WHERE magnitud='temperatura' AND estado IN ('publicada','rafaga') AND id NOT IN ('emu-0001','emu-0002')
                   AND confirmado_en IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM medicion m JOIN canal ca ON ca.id=m.canal_id JOIN dispositivo d ON d.id=ca.dispositivo_id
                                    WHERE d.id_fisico=v.id AND ca.magnitud_codigo='temperatura' AND m.tiempo=v.tiempo)
                  ORDER BY enviado_en) TO STDOUT WITH (FORMAT csv, HEADER true)" > "$o/confirmadas-sin-guardar.csv" 2>/dev/null
    perdidas_n=$(( $(wc -l < "$o/confirmadas-sin-guardar.csv") - 1 ))
    resumen=$(head -c 2000 "$o/correr.log" | grep -m1 '^{' || echo null)
  fi
  [ $estado = valida ] && [ "$perdidas_n" -lt 0 ] && perdidas_n=0
  jq -n --arg id "$id" --arg modo "$modo" --arg caso "$caso" --argjson n "$n" --arg estado "$estado" --arg motivo "$motivo" \
        --arg senal "$([ "$caso" = ordenado ] && echo SIGTERM || echo SIGKILL)" --arg autosave "$AUTOSAVE" \
        --argjson env "${enviadas:-null}" --argjson conf "${confirmadas:-null}" --argjson guard "${guardadas:-null}" \
        --argjson cs "${conf_sin:-null}" --argjson scg "${sinconf_guard:-null}" --argjson scs "${sinconf_sin:-null}" --argjson mitad "${mitad:-null}" \
        --arg edad "$edad_antes_falla" --arg exitc "$rc_codigo" --arg parada "$parada_s" --arg listo "$listo_s" \
        --arg dbt "$db_tam_parado" --arg dbe "$db_edad_parado" --argjson emu "$(echo "$resumen" | jq -c "del(.csv)")" \
        '{corrida:$id, broker_persistencia:($modo=="si"), autosave_interval_s:(if $modo=="si" then ($autosave|tonumber) else null end), caso:$caso, senal:$senal, repeticion:$n,
          estado:$estado, motivo_si_fallida:$motivo,
          tramas:{enviadas:$env, confirmadas_puback:$conf, guardadas:$guard, confirmadas_sin_guardar:$cs, sin_puback_pero_guardadas:$scg, sin_puback_y_sin_guardar:$scs, con_una_sola_lectura_guardada:$mitad},
          falla:{edad_ultimo_guardado_antes_s:$edad, codigo_de_salida_del_broker:$exitc, segundos_en_parar:$parada, segundos_hasta_sano:$listo,
                 mosquitto_db_con_el_broker_parado_bytes:$dbt, mosquitto_db_edad_con_el_broker_parado_s:$dbe},
          emulador:$emu}' > "$SAL/$id.json"
  printf '   %s: enviadas=%s confirmadas=%s guardadas=%s confirmadas_sin_guardar=%s (sin PUBACK y guardadas=%s, sin PUBACK y sin guardar=%s) · %s\n' \
    "$estado" "$enviadas" "$confirmadas" "$guardadas" "$conf_sin" "$sinconf_guard" "$sinconf_sin" "${motivo:-ok}"
}

banco() { # modo
  export BANCO_PERSISTENCIA="$1"
  docker volume rm "$VOL" > /dev/null 2>&1 || true                                # volumen propio de esta prueba: nace vacío cada vez
  echo "== encender banco (persistencia=$1, autosave $AUTOSAVE s)"
  $B encender 20 2 > "$REG/encender-$1.log" 2>&1 || { echo "FALLA encender (ver registros)"; return 1; }
  esperar_sano > /dev/null || { echo "FALLA broker o backend no sanos"; return 1; }
  docker exec banco-mosquitto-1 sh -c 'grep -E "^(persistence|autosave_interval)" /tmp/m.conf' > "$REG/conf-efectiva-$1.txt" 2>&1
  echo "   configuración efectiva del broker: $(tr '\n' ' ' < "$REG/conf-efectiva-$1.txt")"
  if [ "$1" = si ]; then
    local t_ok; t_ok=$(ahora); echo "   esperando el primer guardado posterior a la sesión del backend (hasta $((AUTOSAVE * 2 + 60)) s)…"
    for _ in $(seq 1 $((AUTOSAVE * 2 + 60))); do
      local m; m=$(docker exec banco-mosquitto-1 sh -c 'f=/mosquitto/data/mosquitto.db; [ -f $f ] && stat -c %Y $f || echo 0' 2>/dev/null)
      [ "${m:-0}" -gt "$t_ok" ] && return 0; sleep 1
    done
    echo "FALLA el broker no guardó mosquitto.db en el plazo"; return 1
  fi
}
cierre() { $B apagar > /dev/null 2>&1; docker volume rm "$VOL" > /dev/null 2>&1; }
trap cierre EXIT                                    # si se corta a la mitad (Ctrl-C), el banco y su volumen no quedan arriba

cd "$YO/../.." || exit 1
if banco si; then
  for k in $(seq 1 "$REPS"); do corrida si ordenado "$k"; corrida si brusco "$k"; done
else echo "banco con persistencia no disponible: corridas no hechas" ; fi
cierre
if banco no; then corrida no ordenado 1; corrida no brusco 1; else echo "banco de control no disponible: corridas no hechas"; fi
cierre
# resumen.csv desde los JSON (una fila por corrida)
{ echo "corrida,persistencia,caso,repeticion,estado,enviadas,confirmadas,guardadas,confirmadas_sin_guardar,sin_puback_guardadas,sin_puback_sin_guardar,edad_ultimo_guardado_s,codigo_salida"
  for f in "$SAL"/persistencia-*.json; do jq -r '[.corrida,.broker_persistencia,.caso,.repeticion,.estado,.tramas.enviadas,.tramas.confirmadas_puback,.tramas.guardadas,.tramas.confirmadas_sin_guardar,.tramas.sin_puback_pero_guardadas,.tramas.sin_puback_y_sin_guardar,.falla.edad_ultimo_guardado_antes_s,.falla.codigo_de_salida_del_broker]|@csv' "$f"; done; } > "$SAL/resumen.csv"
echo "resumen en $SAL/resumen.csv · registros en $REG"
