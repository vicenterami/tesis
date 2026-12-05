#!/usr/bin/env bash
# Las caídas que faltaban de la prueba de recuperación (TT-30), bajo carga y con la persistencia real del broker. Banco desechable;
# no toca la pila.
#   bash plataforma/pruebas/banco/caidas-servidor.sh [--salida DIR] [--registros DIR] [--reps N] [--casos "c1 c2 …"]
# Casos (cada corrida: 20 emulados, periodo 1 s, 60 s, la carga de caidas.sh; la falla empieza a los 15 s):
#   cola-brusco    a los 5 s se pide detener el backend (el broker acumula su cola) y, 10 s después de que termina de detenerse, el broker
#                  muere (SIGKILL); vuelven broker y backend. Lo que tarda la parada se registra: alarga la cola.
#   cola-ordenado  igual, con cierre ordenado del broker (SIGTERM): el control de que la cola guardada al cerrar sí se entrega
#   servidor       broker, backend y base mueren a la vez (SIGKILL), como un corte de energía, y vuelven los tres
#   proxy          los emulados publican por el proxy (MQTT sobre TLS); el proxy muere (SIGKILL), 10 s caído, y vuelve
# Variantes del banco, solo aquí: compose.persistencia.yml (broker con persistence true y el autosave_interval real, en un volumen
# propio) y compose.base-volumen.yml (la base en un volumen propio: en RAM, matarla borraría lo que hay que contar).
# Conteo, por TRAMA, con la regla de broker-persistencia.sh: filas «temperatura» del CSV del emulador con estado publicada o rafaga,
# sin emu-0001 y emu-0002 (reloj roto): enviadas · confirmadas (PUBACK) · guardadas · confirmadas sin guardar (la cifra que importa).
# Una corrida que falla se anota como fallida y NO se repite. Un JSON por corrida y resumen.csv en --salida (sin rutas ni
# direcciones); los registros crudos en --registros, fuera del repositorio.
set -u
YO="$(cd "$(dirname "$0")" && pwd)"
cd "$YO/../.." || exit 1                                  # plataforma/
SAL="$YO/resultados/caidas-servidor-$(date +%F)"; REG=""; REPS=2; CASOS="cola-brusco cola-ordenado servidor proxy"
while [ $# -gt 0 ]; do case "$1" in --salida) SAL="$2"; shift 2;; --registros) REG="$2"; shift 2;; --reps) REPS="$2"; shift 2;; --casos) CASOS="$2"; shift 2;; *) echo "opción desconocida: $1"; exit 2;; esac; done
[ -n "$REG" ] || REG=$(mktemp -d "${TMPDIR:-/tmp}/caidas-servidor.XXXXXX") || exit 1
mkdir -p "$SAL" "$REG" || exit 1
B="bash pruebas/banco/banco.sh"
AUTOSAVE=$(grep -E '^autosave_interval ' mosquitto/config/mosquitto.conf | awk '{print $2}')
[ -n "$AUTOSAVE" ] || { echo "FALLA no encontré el autosave_interval de la configuración real"; exit 1; }
[[ "$REPS" =~ ^[0-9]+$ ]] || { echo "FALLA --reps debe ser un entero"; exit 2; }
[ -z "$(docker ps -aq --filter label=com.docker.compose.project=banco)" ] || { echo "FALLA ya hay contenedores del proyecto banco: apágalos antes (bash pruebas/banco/banco.sh apagar)"; exit 1; }
export BANCO_COMPOSE_EXTRA=pruebas/banco/compose.persistencia.yml BANCO_COMPOSE_EXTRA2=pruebas/banco/compose.base-volumen.yml BANCO_AUTOSAVE="$AUTOSAVE" BANCO_PERSISTENCIA=si
VOLS="banco_datos-broker-prueba banco_datos-base-prueba"
PRIV="${XDG_RUNTIME_DIR:-$HOME/.cache}/plataforma-banco"; CSV="$PRIV/envios.csv"; CERTS="$(pwd)/../privado/certs-desarrollo"
pg() { docker exec -i banco-timescaledb-1 psql -U plataforma -d plataforma -v ON_ERROR_STOP=1 -tA -F, "$@"; }
sano() { [ "$(docker inspect -f '{{.State.Health.Status}}' "banco-$1-1" 2>/dev/null)" = healthy ]; }
esperar_sanos() { local t0=$SECONDS; for _ in $(seq 1 180); do sano timescaledb && sano mosquitto && sano backend && { echo $((SECONDS - t0)); return 0; }; sleep 1; done; echo ">180"; return 1; }
edad_db() { docker exec banco-mosquitto-1 sh -c 'f=/mosquitto/data/mosquitto.db; [ -f $f ] && echo $(( $(date +%s) - $(stat -c %Y $f) )) || echo sin' 2>/dev/null; }
sin_reinicio() { for c in "$@"; do docker update --restart=no "banco-$c-1" > /dev/null; done; }      # sin esto Docker puede levantarlo solo y mezclarse con el start
con_reinicio() { for c in "$@"; do docker update --restart=unless-stopped "banco-$c-1" > /dev/null; done; }
salida_de() { docker inspect -f '{{.State.ExitCode}}' "banco-$1-1" 2>/dev/null; }

corrida() { # caso n
  local caso="$1" n="$2" id="caida-$1-$2" estado=valida motivo="" o="$REG/caida-$1-$2"; mkdir -p "$o"
  echo "== $id"
  sano timescaledb && sano mosquitto && sano backend || { estado=fallida; motivo="precondición: base, broker o backend no sanos"; }
  [ "$caso" != proxy ] || sano proxy || { estado=fallida; motivo="precondición: proxy no sano"; }
  local edad="" salidas="" listo_s="" t_falla_ms="" t_parada_ms="" cola_s=""
  if [ $estado = valida ]; then
    if [ "$caso" = proxy ]; then   # por el proxy: MQTT sobre TLS, confiando en la CA de desarrollo
      ( cd backend && NODE_EXTRA_CA_CERTS="$CERTS/ca.crt" pnpm -s exec tsx src/emulador/emulador.ts correr --url mqtts://localhost:8884 --salida "$CSV" \
          --dispositivos 20 --periodo 1 --jitter 0.1 --duracion 60 ) > "$o/correr.log" 2>&1 & E=$!
    else
      ( cd backend && pnpm -s exec tsx src/emulador/emulador.ts correr --url mqtt://127.0.0.1:1884 --salida "$CSV" \
          --dispositivos 20 --periodo 1 --jitter 0.1 --duracion 60 ) > "$o/correr.log" 2>&1 & E=$!
    fi
    case "$caso" in
      cola-brusco|cola-ordenado)
        sleep 5; sin_reinicio backend mosquitto; t_parada_ms=$(date +%s%3N)
        docker stop banco-backend-1 > /dev/null 2>&1                                              # el broker empieza a acumular
        sleep 10; edad=$(edad_db); t_falla_ms=$(date +%s%3N); cola_s=$(( (t_falla_ms - t_parada_ms) / 1000 ))   # incluye lo que tardó la parada
        if [ "$caso" = cola-ordenado ]; then docker stop banco-mosquitto-1 > /dev/null 2>&1; else docker kill banco-mosquitto-1 > /dev/null 2>&1; fi
        salidas="broker=$(salida_de mosquitto)"
        docker start banco-mosquitto-1 > /dev/null 2>&1; for _ in $(seq 1 60); do sano mosquitto && break; sleep 1; done
        docker start banco-backend-1 > /dev/null 2>&1; con_reinicio backend mosquitto ;;
      servidor)
        sleep 15; edad=$(edad_db); sin_reinicio backend mosquitto timescaledb; t_falla_ms=$(date +%s%3N)
        docker kill banco-mosquitto-1 banco-backend-1 banco-timescaledb-1 > /dev/null 2>&1
        salidas="broker=$(salida_de mosquitto) backend=$(salida_de backend) base=$(salida_de timescaledb)"
        con_reinicio backend mosquitto timescaledb; docker start banco-timescaledb-1 banco-mosquitto-1 banco-backend-1 > /dev/null 2>&1 ;;
      proxy)
        sleep 15; edad=$(edad_db); sin_reinicio proxy; t_falla_ms=$(date +%s%3N)
        docker kill banco-proxy-1 > /dev/null 2>&1; salidas="proxy=$(salida_de proxy)"
        sleep 10; docker start banco-proxy-1 > /dev/null 2>&1; con_reinicio proxy
        for _ in $(seq 1 60); do sano proxy && break; sleep 1; done; sano proxy || { estado=fallida; motivo="el proxy no volvió sano en 60 s"; } ;;
    esac
    listo_s=$(esperar_sanos) || { estado=fallida; motivo="${motivo:+$motivo; }base, broker o backend no volvieron sanos en 180 s"; }
    wait $E || { estado=fallida; motivo="${motivo:+$motivo; }el emulador terminó con error"; }
    cp "$CSV" "$o/envios.csv" 2>/dev/null
    sleep 30
  fi
  local previo=-1 g=0 estables=0
  if [ $estado = valida ]; then
    $B evaluar "$CSV" > "$o/evaluar.log" 2>&1
    for _ in $(seq 1 40); do                               # calma: el conteo no cambia en dos lecturas seguidas
      g=$(pg -c "SELECT count(*) FROM medicion m JOIN canal c ON c.id=m.canal_id JOIN dispositivo d ON d.id=c.dispositivo_id WHERE d.id_fisico LIKE 'emu-%' AND c.magnitud_codigo='temperatura'")
      if [ "$g" = "$previo" ]; then estables=$((estables+1)); [ $estables -ge 2 ] && break; else estables=0; fi
      previo=$g; sleep 5
    done
    [ $estables -ge 2 ] || { estado=fallida; motivo="el conteo de la base no se estabilizó"; }
  fi
  local enviadas=null confirmadas=null guardadas=null conf_sin=null sinconf_guard=null sinconf_sin=null fila
  if [ $estado = valida ]; then
    # Solo lo enviado en ESTA corrida (la base conserva las anteriores: el instante de cada trama es único por dispositivo).
    fila=$(pg -c "
      WITH e AS (SELECT id, tiempo, confirmado_en FROM banco.envio
                  WHERE magnitud='temperatura' AND estado IN ('publicada','rafaga') AND id NOT IN ('emu-0001','emu-0002')),
      c AS (SELECT e.*, EXISTS (SELECT 1 FROM medicion m JOIN canal ca ON ca.id=m.canal_id JOIN dispositivo d ON d.id=ca.dispositivo_id
                                 WHERE d.id_fisico=e.id AND ca.magnitud_codigo='temperatura' AND m.tiempo=e.tiempo) AS gt FROM e)
      SELECT count(*), count(*) FILTER (WHERE confirmado_en IS NOT NULL), count(*) FILTER (WHERE gt),
             count(*) FILTER (WHERE confirmado_en IS NOT NULL AND NOT gt), count(*) FILTER (WHERE confirmado_en IS NULL AND gt),
             count(*) FILTER (WHERE confirmado_en IS NULL AND NOT gt) FROM c") \
      && IFS=, read -r enviadas confirmadas guardadas conf_sin sinconf_guard sinconf_sin <<< "$fila" || { estado=fallida; motivo="no se pudo contar en la base"; }
    pg -c "COPY (SELECT id, round(extract(epoch FROM enviado_en)*1000 - $t_falla_ms) AS enviada_ms_desde_falla,
                       round(extract(epoch FROM confirmado_en)*1000 - $t_falla_ms) AS confirmada_ms_desde_falla
                  FROM banco.envio v WHERE magnitud='temperatura' AND estado IN ('publicada','rafaga') AND id NOT IN ('emu-0001','emu-0002')
                   AND confirmado_en IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM medicion m JOIN canal ca ON ca.id=m.canal_id JOIN dispositivo d ON d.id=ca.dispositivo_id
                                    WHERE d.id_fisico=v.id AND ca.magnitud_codigo='temperatura' AND m.tiempo=v.tiempo)
                  ORDER BY enviado_en) TO STDOUT WITH (FORMAT csv, HEADER true)" > "$o/confirmadas-sin-guardar.csv" 2>/dev/null
    [ "$(wc -l < "$o/confirmadas-sin-guardar.csv")" -gt 1 ] && cp "$o/confirmadas-sin-guardar.csv" "$SAL/$id-confirmadas-sin-guardar.csv"
  fi
  jq -n --arg id "$id" --arg caso "$caso" --argjson n "$n" --arg estado "$estado" --arg motivo "$motivo" --arg autosave "$AUTOSAVE" \
        --argjson env "${enviadas:-null}" --argjson conf "${confirmadas:-null}" --argjson guard "${guardadas:-null}" \
        --argjson cs "${conf_sin:-null}" --argjson scg "${sinconf_guard:-null}" --argjson scs "${sinconf_sin:-null}" \
        --arg edad "$edad" --arg salidas "$salidas" --arg listo "$listo_s" --arg cola "$cola_s" \
        '{corrida:$id, caso:$caso, repeticion:$n, estado:$estado, motivo_si_fallida:$motivo, autosave_interval_s:($autosave|tonumber),
          tramas:{enviadas:$env, confirmadas_puback:$conf, guardadas:$guard, confirmadas_sin_guardar:$cs, sin_puback_pero_guardadas:$scg, sin_puback_y_sin_guardar:$scs},
          falla:{edad_ultimo_guardado_del_broker_s:$edad, codigos_de_salida:$salidas, segundos_hasta_todos_sanos:$listo,
                 segundos_con_el_backend_detenido_antes_de_la_falla:(if $cola=="" then null else ($cola|tonumber) end)}}' > "$SAL/$id.json"
  printf '   %s: enviadas=%s confirmadas=%s guardadas=%s confirmadas_sin_guardar=%s (sin PUBACK: guardadas=%s, sin guardar=%s) · edad del guardado=%s s · %s · %s\n' \
    "$estado" "$enviadas" "$confirmadas" "$guardadas" "$conf_sin" "$sinconf_guard" "$sinconf_sin" "$edad" "$salidas${cola_s:+ · backend detenido $cola_s s antes}" "${motivo:-ok}"
}

E=""
cierre() { [ -z "$E" ] || kill "$E" 2>/dev/null; $B apagar > /dev/null 2>&1; for v in $VOLS; do docker volume rm "$v" > /dev/null 2>&1; done; rm -f "$CSV"; }
trap cierre EXIT                                           # si se corta a la mitad, el banco y sus volúmenes no quedan arriba
for v in $VOLS; do docker volume rm "$v" > /dev/null 2>&1 || true; done    # volúmenes propios de esta prueba: nacen vacíos
echo "== encender banco (broker con persistencia, autosave $AUTOSAVE s; base en volumen)"
$B encender 20 2 > "$REG/encender.log" 2>&1 || { echo "FALLA encender (ver registros en $REG)"; exit 1; }
esperar_sanos > /dev/null || { echo "FALLA base, broker o backend no sanos"; exit 1; }
echo "   configuración efectiva del broker: $(docker exec banco-mosquitto-1 sh -c 'grep -E "^(persistence|autosave_interval)" /tmp/m.conf' | tr '\n' ' ')"
echo "   datos de la base en: $(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Type}}{{end}}{{end}}' banco-timescaledb-1)"
t_ok=$(date +%s); echo "   esperando el primer guardado del broker posterior a la sesión del backend (hasta $((AUTOSAVE * 2 + 60)) s)…"
guardo=no
for _ in $(seq 1 $((AUTOSAVE * 2 + 60))); do
  m=$(docker exec banco-mosquitto-1 sh -c 'f=/mosquitto/data/mosquitto.db; [ -f $f ] && stat -c %Y $f || echo 0' 2>/dev/null)
  [ "${m:-0}" -gt "$t_ok" ] && { guardo=si; break; }; sleep 1
done
[ $guardo = si ] || { echo "FALLA el broker no guardó mosquitto.db en el plazo"; exit 1; }
for caso in $CASOS; do
  if [ "$caso" = proxy ]; then
    echo "== levantar el proxy del banco"; $B proxy > "$REG/proxy.log" 2>&1 || echo "   aviso: «banco.sh proxy» terminó con fallas (ver registros); las corridas por el proxy exigen que esté sano"
  fi
  for k in $(seq 1 "$REPS"); do corrida "$caso" "$k"; done
done
{ echo "corrida,caso,repeticion,estado,enviadas,confirmadas,guardadas,confirmadas_sin_guardar,sin_puback_guardadas,sin_puback_sin_guardar,edad_ultimo_guardado_s,codigos_de_salida"
  for f in "$SAL"/caida-*.json; do jq -r '[.corrida,.caso,.repeticion,.estado,.tramas.enviadas,.tramas.confirmadas_puback,.tramas.guardadas,.tramas.confirmadas_sin_guardar,.tramas.sin_puback_pero_guardadas,.tramas.sin_puback_y_sin_guardar,.falla.edad_ultimo_guardado_del_broker_s,.falla.codigos_de_salida]|@csv' "$f"; done; } > "$SAL/resumen.csv"
echo "resumen en $SAL/resumen.csv · registros en $REG"
