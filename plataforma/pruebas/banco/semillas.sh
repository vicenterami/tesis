#!/usr/bin/env bash
# Falsas alarmas de silencio con varias semillas y caídas conocidas (docs/16; RNF-03; 01/12/2026). Solo la pila «banco» (nunca la local).
#   bash plataforma/pruebas/banco/semillas.sh [semilla ...]      (por defecto 1 2 3 4 5 6 7 8 9 10)
# Variables: SALIDA (carpeta de resultados), DISPOSITIVOS (120), DURACION (90), FACTOR (2: intervalo_esperado_s = 2 × periodo, la semántica
# decidida en docs/10 §8.4 punto 23), BARRIDO (5: SUPERVISION_INTERVALO_S del banco), TOLERANCIA (2: segundos tras el fin de la caída).
# Cada semilla: banco NUEVO (apagar → encender), se vuelve a sembrar con esa semilla (periodos, intervalos y caídas dependen de ella),
# una corrida (emulador con --caidas-registro) y la clasificación de backend/src/emulador/silencio.ts. La regla de clasificación está
# escrita ahí, se fijó antes de correr y es la misma en todas las corridas. Una corrida que falla se anota como fallida y NO se repite.
# Los registros de cada paso van a REGISTROS (por defecto una carpeta temporal fuera del repositorio).
# Al terminar, el banco queda apagado. Requiere que el banco esté apagado al empezar (no pisa uno ajeno).
set -u
unset BANCO_COMPOSE_EXTRA                                       # una variante heredada del entorno cambiaría el banco de esta medición
cd "$(dirname "$0")/../.." || exit 1                       # plataforma/
B=pruebas/banco/banco.sh
N="${DISPOSITIVOS:-120}"; D="${DURACION:-90}"; F="${FACTOR:-2}"; BARRIDO="${BARRIDO:-5}"; TOL="${TOLERANCIA:-2}"
for v in "$N" "$D" "$F" "$BARRIDO" "$TOL"; do [[ "$v" =~ ^[0-9]+$ ]] || { echo "FALLA parámetro no numérico: $v"; exit 2; }; done
for s in "$@"; do [[ "$s" =~ ^[0-9]+$ ]] || { echo "FALLA semilla no numérica: $s"; exit 2; }; done
OUT="${SALIDA:-$(pwd)/pruebas/banco/resultados/semillas-silencio-$(date +%Y-%m-%d)}"
REG="${REGISTROS:-$(mktemp -d "${TMPDIR:-/tmp}/semillas-silencio.XXXXXX")}"   # bitácoras de cada paso: traen rutas y direcciones locales; por omisión fuera del repositorio
SEMILLAS=("$@"); [ ${#SEMILLAS[@]} -gt 0 ] || SEMILLAS=(1 2 3 4 5 6 7 8 9 10)
[ -z "$(docker ps -aq --filter label=com.docker.compose.project=banco)" ] || { echo "FALLA ya hay contenedores del proyecto banco: apágalos antes (bash $B apagar)"; exit 1; }
mkdir -p "$OUT" "$REG" || exit 1
psql_() { docker exec -i banco-timescaledb-1 psql -U plataforma -d plataforma -v ON_ERROR_STOP=1 "$@"; }
cli() { (cd backend && pnpm -s exec tsx src/emulador/silencio-cli.ts "$@"); }
trap 'bash $B apagar >/dev/null 2>&1' EXIT
printf '%s\n' "{\"dispositivos\":$N,\"duracion_s\":$D,\"factor_intervalo\":$F,\"barrido_s\":$BARRIDO,\"tolerancia_s\":$TOL,\"semillas\":\"${SEMILLAS[*]}\",\"iniciado\":\"$(date +%Y-%m-%d)\"}" > "$OUT/configuracion.json"
buenas=()
for S in "${SEMILLAS[@]}"; do
  P="$OUT/semilla-$S"; L="$REG/semilla-$S"; fallo=""
  echo "== semilla $S: banco nuevo"
  bash $B apagar > "$L.apagar.log" 2>&1
  { bash $B encender "$N" "$F" > "$L.encender.log" 2>&1 \
    && ( set -o pipefail; (cd backend && pnpm -s exec tsx src/emulador/emulador.ts semilla --dispositivos "$N" --intervalo-factor "$F" --semilla "$S") | psql_ -q > "$L.semilla.log" 2>&1 ) \
    && bash $B correr --dispositivos "$N" --duracion "$D" --semilla "$S" --caidas-registro "$P.caidas.json" > "$L.correr.log" 2>&1 \
    && psql_ -tA -c "SELECT coalesce(json_agg(json_build_object('id', d.id_fisico, 'abierta_en_ms', (extract(epoch FROM k.abierta_en) * 1000)::bigint,
         'cerrada_en_ms', (extract(epoch FROM k.cerrada_en) * 1000)::bigint,
         'silencio_s', (SELECT (e.detalle->>'silencio_s')::int FROM evento e WHERE e.dispositivo_id = k.dispositivo_id AND e.tipo = 'condicion_abierta'
                         AND e.detalle->>'tipo' = 'sin_comunicacion' AND e.ocurrido_en >= k.abierta_en - interval '1 second' ORDER BY e.ocurrido_en LIMIT 1)
       ) ORDER BY k.abierta_en), '[]'::json) FROM condicion k JOIN dispositivo d ON d.id = k.dispositivo_id
       WHERE k.tipo = 'sin_comunicacion' AND d.id_fisico LIKE 'emu-%'" > "$P.alarmas.json" \
    && psql_ -tA -c "SELECT json_object_agg(id_fisico, intervalo_esperado_s) FROM dispositivo WHERE id_fisico LIKE 'emu-%'" > "$P.intervalos.json" \
    && cli corrida --registro "$P.caidas.json" --alarmas "$P.alarmas.json" --intervalos "$P.intervalos.json" --barrido "$BARRIDO" --tolerancia "$TOL" > "$P.resultado.json"
  } 2> "$L.error.log" || fallo="falló un paso (ver $L.*.log)"
  # un resultado vacío o un JSON ilegible también es una corrida fallida: «exit 0» no prueba nada si no revisó nada
  [ -n "$fallo" ] || jq -e '.caidasProgramadas >= 0 and .nodos == '"$N"'' "$P.resultado.json" >/dev/null 2>&1 || fallo="resultado ilegible"
  if [ -n "$fallo" ]; then
    printf '{"semilla":%s,"estado":"fallida","motivo":"%s"}\n' "$S" "$fallo" > "$P.resultado.json"; echo "   FALLIDA: $fallo"
  else
    buenas+=("$P.resultado.json")
    jq -r '"   caídas \(.caidasProgramadas) (exigibles \(.exigibles), grises \(.grises), sub-umbral \(.subUmbral), truncadas \(.truncadas)) · VP \(.vp) · FP \(.fp) · FN \(.fn) · artefacto de fin \(.alarmasDelArtefactoDeFin)"' "$P.resultado.json"
  fi
done
bash $B apagar > /dev/null 2>&1; trap - EXIT
[ ${#buenas[@]} -gt 0 ] && cli resumen "${buenas[@]}" > "$OUT/resumen.json" && jq . "$OUT/resumen.json" | head -60
echo "corridas buenas: ${#buenas[@]} de ${#SEMILLAS[@]} · resultados en $OUT"
