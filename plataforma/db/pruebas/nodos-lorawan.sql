-- Cifras de los nodos LoRaWAN en servicio (solo lectura): tramas, lecturas por canal con mínimo, mediana y máximo, cuarentena y silencios (docs/16 §113).
\pset format unaligned
\pset fieldsep ' | '
\pset tuples_only on
BEGIN READ ONLY;
\echo == A. Ultimas 24 horas
WITH n AS (SELECT d.id, d.nombre FROM dispositivo d WHERE d.via = 'lorawan' AND d.estado <> 'baja'),
     v AS (SELECT now() - interval '24 hours' AS desde)
SELECT 'ventana (UTC)', to_char((SELECT desde FROM v) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') || ' a ' || to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI')
UNION ALL SELECT 'nodos LoRaWAN en servicio', count(*)::text FROM n
UNION ALL SELECT 'tramas guardadas · ' || n.nombre, count(t.*)::text
  FROM n LEFT JOIN trama t ON t.dispositivo_id = n.id AND t.recibido_en >= (SELECT desde FROM v) GROUP BY n.nombre
UNION ALL SELECT 'tramas en cuarentena (todos)', count(*)::text
  FROM cuarentena q JOIN n ON n.id = q.dispositivo_id WHERE q.recibido_en >= (SELECT desde FROM v)
UNION ALL SELECT 'lecturas · ' || n.nombre || ' · ' || c.magnitud_codigo,
       count(m.*)::text || coalesce(' · mín ' || round(min(m.valor)::numeric, 1) || ' · mediana ' ||
       round((percentile_cont(0.5) WITHIN GROUP (ORDER BY m.valor))::numeric, 1) || ' · máx ' || round(max(m.valor)::numeric, 1), '')
  FROM n JOIN canal c ON c.dispositivo_id = n.id
  LEFT JOIN medicion m ON m.canal_id = c.id AND m.tiempo >= (SELECT desde FROM v)
 GROUP BY n.nombre, c.magnitud_codigo
UNION ALL SELECT 'condiciones sin_comunicacion abiertas · ' || n.nombre, count(k.*)::text || ' (ya cerradas: ' || count(k.cerrada_en)::text || ')'
  FROM n LEFT JOIN condicion k ON k.dispositivo_id = n.id AND k.tipo = 'sin_comunicacion' AND k.abierta_en >= (SELECT desde FROM v)
 GROUP BY n.nombre
ORDER BY 1;
\echo == B. Tramas guardadas por dia (hora de Chile), ultimos 14 dias
SELECT to_char(date_trunc('day', t.recibido_en AT TIME ZONE 'America/Santiago'), 'YYYY-MM-DD'), d.nombre, count(*)
  FROM trama t JOIN dispositivo d ON d.id = t.dispositivo_id
 WHERE d.via = 'lorawan' AND d.estado <> 'baja' AND t.recibido_en >= now() - interval '14 days'
 GROUP BY 1, 2 ORDER BY 1, 2;
\echo == C. Primera y ultima trama guardada de cada nodo (UTC)
SELECT d.nombre, to_char(min(t.recibido_en) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI'), to_char(max(t.recibido_en) AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI'), count(*)
  FROM trama t JOIN dispositivo d ON d.id = t.dispositivo_id
 WHERE d.via = 'lorawan' AND d.estado <> 'baja' GROUP BY d.nombre ORDER BY 1;
COMMIT;
