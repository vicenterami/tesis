// «Credencial y baja» de P6 «Configurar» (docs/19 §4, AB, punto 7), en navegadores reales con Playwright, contra la pila de desarrollo. Lo lanza
// `plataforma/pruebas/panel-credencial-e2e.sh`, que crea un sitio con una zona y, por caso (navegador × ancho), un operador técnico y un
// administrador del sitio de descarte; pasa los datos por la ENTRADA ESTÁNDAR (las claves nunca van en la línea de órdenes) y lo borra todo al
// final. Por caso: el administrador da de alta un equipo MQTT de descarte por la API; (1) el operador técnico ve la sección con «Dar de baja»
// desactivado (exige administrador) y «Rotar la credencial» activo; (2) el administrador rota: el primer clic no envía, «Cancelar» devuelve el
// foco, se confirma, la credencial nueva aparece oculta, «Mostrar la clave» la muestra y «Ya la cargué» la quita del DOM, y la base queda con un
// evento `rotacion` y la credencial anterior inactiva; (3) da de baja: el primer clic no envía, la confirmación nombra el equipo, se confirma y
// la pantalla queda con todo desactivado y el aviso dice cuántas credenciales se revocaron; en la base, estado = 'baja'; (4) sin desplazamiento
// horizontal (también con cada confirmación abierta) ni errores de JavaScript ni peticiones fallidas. La clave que devuelve el servidor se guarda
// solo en memoria para comprobar que no está en el DOM mientras está oculta ni después de «Ya la cargué»: nunca se imprime ni se fotografía visible.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { chromium, firefox } from 'playwright';

const { base, navegador: NAV, compose, zona, prefijo, capturas, casos } = JSON.parse(readFileSync(0, 'utf8'));
const motores = { firefox, chromium };
if (!motores[NAV]) { console.log(`FALLA navegador ${NAV}: se admite firefox o chromium`); process.exit(2); }
let fallos = 0;
let clave = null; // la credencial nueva, solo en memoria: nada que se imprima la lleva (ver `ocultar`)
const ocultar = (t) => (typeof clave === 'string' && clave !== '' ? String(t).split(clave).join('(oculta)') : String(t));
const ok = (m) => console.log(`OK    [${NAV}] ${ocultar(m)}`);
const falla = (m) => { fallos++; console.log(`FALLA [${NAV}] ${ocultar(m)}`); };
const comprobar = (cond, m, detalle = '') => (cond ? ok(m) : falla(`${m}${detalle ? `: ${detalle}` : ''}`));
const limpio = (s) => (s ?? '').replace(/\s+/g, ' ').trim();
let paginaActual = null;
const paso = async (nombre, f) => {
  try { await f(); } catch (e) {
    const visto = paginaActual ? ocultar(limpio(await paginaActual.textContent('main').catch(() => ''))).slice(0, 240) : '';
    falla(`${nombre}: se cortó (${ocultar(e instanceof Error ? e.message.split('\n')[0] : String(e))})${visto ? ` · en pantalla: «${visto}»` : ''}`);
  }
};
const exigir = (cond, m) => { if (!cond) throw new Error(`guarda: ${m}`); };

// SQL de SOLO LECTURA contra la base de la pila (como dueño, por el contenedor); rechaza todo lo que no sea un SELECT.
const leer = (sql) => {
  // Tres cerrojos: un solo SELECT sin meta-órdenes de psql (`\`), dentro de una transacción de solo lectura que el propio ayudante abre y cierra.
  exigir(/^\s*select\b/i.test(sql) && !/;/.test(sql) && !sql.includes('\\'), 'solo un SELECT, sin «;» ni meta-órdenes de psql');
  const salida = execFileSync('docker', ['compose', '-f', compose, 'exec', '-T', 'timescaledb', 'psql', '-X', '-U', 'plataforma', '-d', 'plataforma', '-v', 'ON_ERROR_STOP=1', '-tA', '-q', '-F', ' '],
    { input: `BEGIN READ ONLY;\n${sql};\nCOMMIT;\n`, encoding: 'utf8' }).trim();
  return salida.replace(/^BEGIN\s*/, '').replace(/\s*COMMIT$/, '').trim();
};

const motor = await motores[NAV].launch();
console.log(`navegador: ${NAV} ${motor.version()}`);
const sinDesborde = async (p, donde) => {
  let sobra = 0;
  for (let i = 0; i < 4; i++) {
    sobra = Math.max(sobra, await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth));
    await p.waitForTimeout(150);
  }
  comprobar(sobra <= 0, `${donde}: sin desplazamiento horizontal`, `${sobra} px de más`);
};
const foto = async (p, nombre) => {
  if (!capturas) return;
  await p.mouse.move(0, 0);
  await p.screenshot({ path: `${capturas}/${nombre}-${NAV}-${p.viewportSize().width}.png`, fullPage: true });
};
const iniciar = async (p, c) => {
  await p.goto(`${base}/panel/#/legal`);
  await p.waitForLoadState('networkidle');
  const r = await p.evaluate(async ({ email, temporal, nueva }) => {
    const h = { 'content-type': 'application/json', accept: 'application/json', 'X-Pedido': 'panel' };
    const a = await fetch('/sesion', { method: 'POST', headers: h, body: JSON.stringify({ email, clave: temporal }) });
    await a.text(); // se lee el cuerpo: si no, Chromium lo da por abortado al navegar
    if (!a.ok) return `POST /sesion ${a.status}`;
    const b = await fetch('/sesion/clave', { method: 'POST', headers: h, body: JSON.stringify({ actual: temporal, nueva }) });
    await b.text();
    if (!b.ok) return `POST /sesion/clave ${b.status}`;
    const t = await (await fetch('/terminos')).json();
    const x = await fetch('/terminos/aceptar', { method: 'POST', headers: h, body: JSON.stringify({ version: t.version }) });
    await x.text();
    return x.ok ? 'ok' : `POST /terminos/aceptar ${x.status}`;
  }, c);
  if (r !== 'ok') throw new Error(`no se pudo entrar: ${r}`);
};
// Vigila una página: errores de JavaScript, errores de consola, peticiones que no llegaron y respuestas 4xx/5xx del servidor de la prueba.
const vigilar = (p, errores) => {
  p.on('pageerror', (e) => errores.push(`js: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error') errores.push(`consola: ${m.text().slice(0, 120)}`); });
  p.on('requestfailed', (r) => errores.push(`sin respuesta: ${r.method()} ${new URL(r.url()).pathname}`));
  p.on('response', (r) => { if (r.url().startsWith(base) && r.status() >= 400) errores.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`); });
};
const abrirConfigurar = async (p, id) => {
  await p.goto(`${base}/panel/#/dispositivos/${id}/configurar`);
  await p.reload(); // la sesión se lee al cargar: entrar por la API no la cambia en una página ya abierta (como e2e/exportar.mjs)
  await p.waitForSelector('[data-credencial-baja]');
};
const motivoDe = (p, sel) => p.locator('.boton-envoltura', { has: p.locator(sel) }).locator('[data-motivo-desactivado]');

for (const c of casos) {
  const A = c.ancho;
  const idFisico = `${prefijo}-${NAV.slice(0, 2)}-${A}`;
  const nombre = `Nodo e2e credencial ${prefijo} ${NAV.slice(0, 2)} ${A}`;
  const errOp = [];
  const errAd = [];
  let id = null;

  // ── Alta del equipo de descarte, por la API, con la sesión del administrador ──
  const ctxAd = await motor.newContext({ viewport: { width: A, height: 900 }, locale: 'es-CL' });
  const pa = await ctxAd.newPage();
  paginaActual = pa;
  await paso(`${A} px: entrar como administrador del sitio y dar de alta el equipo de descarte`, async () => {
    await iniciar(pa, c.admin);
    const r = await pa.evaluate(async ({ idFisico, nombre, zona }) => {
      const x = await fetch('/dispositivos', {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', 'X-Pedido': 'panel' },
        body: JSON.stringify({ id_fisico: idFisico, nombre, zona_id: zona, via: 'mqtt', formato: 'senml', intervalo_esperado_s: 60, canales: [{ magnitud: 'temperatura' }] }),
      });
      if (x.status !== 201) return { error: `POST /dispositivos ${x.status}` };
      return { id: (await x.json()).id }; // la credencial de alta no se lee ni se guarda
    }, { idFisico, nombre, zona });
    exigir(r.id && /^[0-9a-f-]{36}$/.test(r.id), `el alta del equipo falló (${r.error ?? 'sin id'})`);
    id = r.id;
    ok(`${A} px: equipo MQTT de descarte dado de alta (${idFisico})`);
    // El conteo del broker que usa la limpieza del guion tiene que VER al cliente recién creado: si no, «0 clientes» al salir no probaría nada.
    const enBroker = execFileSync('docker', ['compose', '-f', compose, 'exec', '-T', 'mosquitto', 'sh', '-c',
      `grep -o '"username":[[:space:]]*"${prefijo}-[a-z0-9-]*"' /mosquitto/data/dynamic-security.json | wc -l`], { encoding: 'utf8' }).trim();
    comprobar(Number(enBroker) >= 1, `${A} px: el conteo del broker ve los clientes de la corrida (${enBroker})`, 'el conteo del broker no ve los clientes de la corrida');
  });
  if (id === null) { await ctxAd.close(); continue; }

  // ── (1) Operador técnico ──
  const ctxOp = await motor.newContext({ viewport: { width: A, height: 900 }, locale: 'es-CL' });
  const po = await ctxOp.newPage();
  paginaActual = po;
  await paso(`${A} px: operador técnico`, async () => {
    await iniciar(po, c.operador);
    vigilar(po, errOp);
    await abrirConfigurar(po, id);
    comprobar(limpio(await po.textContent('[data-credencial-baja] h3')) === 'Credencial y baja', `${A} px: operador: existe la sección «Credencial y baja»`);
    comprobar(await po.locator('[data-dar-de-baja]').isDisabled(), `${A} px: operador: «Dar de baja» está desactivado`);
    const m = limpio(await motivoDe(po, '[data-dar-de-baja]').textContent());
    comprobar(/administrador/.test(m) && /operador técnico no puede/.test(m), `${A} px: operador: el motivo dice que exige administrador`, m);
    comprobar(await po.locator('[data-rotar]').isEnabled(), `${A} px: operador: «Rotar la credencial» está activo`);
    await sinDesborde(po, `${A} px, operador`);
  });
  comprobar(errOp.length === 0, `${A} px: operador: sin errores de JavaScript ni peticiones fallidas`, errOp.join(' | '));
  await ctxOp.close();

  // ── (2) Administrador: rotar ──
  paginaActual = pa;
  clave = null; // solo en memoria: se compara con el DOM, nunca se imprime
  let alClave; // el manejador de la respuesta lo llama cuando ya leyó la clave: el DOM puede aparecer antes de que termine `r.json()`
  const claveLeida = new Promise((r) => { alClave = r; });
  const envios = { rotar: 0, baja: 0 };
  await paso(`${A} px: administrador, rotar la credencial`, async () => {
    pa.on('response', async (r) => {
      const q = r.request();
      if (q.method() === 'POST' && new URL(r.url()).pathname === `/dispositivos/${id}/credencial`) {
        envios.rotar++;
        if (r.status() === 200 || r.status() === 201) { try { clave = (await r.json()).conexion?.credencial ?? null; } catch { /* sin cuerpo */ } }
        alClave();
      }
      if (q.method() === 'DELETE' && new URL(r.url()).pathname === `/dispositivos/${id}`) envios.baja++;
    });
    vigilar(pa, errAd);
    await abrirConfigurar(pa, id);
    comprobar(await pa.locator('[data-rotar]').isEnabled() && await pa.locator('[data-dar-de-baja]').isEnabled(), `${A} px: administrador: «Rotar la credencial» y «Dar de baja» activos`);
    await sinDesborde(pa, `${A} px, sección en reposo`);
    await foto(pa, 'credencial-reposo');

    await pa.click('[data-rotar]');
    await pa.waitForSelector('[data-confirmar-rotar-aviso]');
    await pa.waitForTimeout(500);
    const t = limpio(await pa.textContent('[data-confirmar-rotar-aviso]'));
    comprobar(t.includes(nombre) && t.includes('Esto no se deshace'), `${A} px: la confirmación de rotar nombra el equipo y dice que no se deshace`, t.slice(0, 160));
    comprobar(envios.rotar === 0, `${A} px: el primer clic en «Rotar la credencial» no envía nada`);
    await sinDesborde(pa, `${A} px, confirmación de rotar abierta`);
    await foto(pa, 'credencial-confirmar-rotar');

    await pa.click('[data-cancelar-rotar]');
    await pa.waitForSelector('[data-confirmar-rotar-aviso]', { state: 'detached' });
    await pa.waitForFunction(() => document.activeElement?.hasAttribute('data-rotar'), null, { timeout: 3000 }).catch(() => undefined);
    comprobar(await pa.evaluate(() => document.activeElement?.hasAttribute('data-rotar') === true), `${A} px: «Cancelar» cierra la confirmación y el foco vuelve a «Rotar la credencial»`);
    comprobar(envios.rotar === 0, `${A} px: «Cancelar» tampoco envía`);

    await pa.click('[data-rotar]');
    await pa.waitForSelector('[data-confirmar-rotar]');
    await pa.click('[data-confirmar-rotar]');
    await pa.waitForSelector('[data-credencial-nueva]');
    await pa.waitForSelector('[data-credencial-nueva] [data-credencial]');
    await Promise.race([claveLeida, new Promise((r) => setTimeout(r, 5000))]);
    exigir(typeof clave === 'string' && clave.length >= 16, 'no se pudo leer la credencial nueva de la respuesta de la API');
    comprobar(envios.rotar === 1, `${A} px: al confirmar se envía una sola rotación`, String(envios.rotar));
    const oculta = limpio(await pa.textContent('[data-credencial-nueva] [data-credencial]'));
    const cuerpoOculto = await pa.textContent('body');
    comprobar(/^•+$/.test(oculta) && !cuerpoOculto.includes(clave), `${A} px: la credencial nueva aparece oculta por omisión (la clave no está en el DOM)`);
    comprobar(limpio(await pa.textContent('[data-credencial-nueva]')).includes('No se vuelve a mostrar'), `${A} px: la credencial nueva avisa que no se vuelve a mostrar`);
    await sinDesborde(pa, `${A} px, credencial nueva`);
    await foto(pa, 'credencial-nueva-oculta'); // con la clave OCULTA

    await pa.click('[data-ver-credencial]');
    await pa.waitForFunction((x) => document.querySelector('[data-credencial-nueva] [data-credencial]')?.textContent?.trim() === x, clave, { timeout: 3000 }).catch(() => undefined);
    const visible = limpio(await pa.textContent('[data-credencial-nueva] [data-credencial]'));
    comprobar(visible === clave && (await pa.locator('[data-ver-credencial]').textContent()).includes('Ocultar la clave'), `${A} px: «Mostrar la clave» muestra la clave y el botón pasa a «Ocultar la clave»`);
    await sinDesborde(pa, `${A} px, credencial nueva con la clave visible`);
    await pa.click('[data-ver-credencial]');
    await pa.waitForFunction(() => /^•+$/.test(document.querySelector('[data-credencial-nueva] [data-credencial]')?.textContent?.trim() ?? ''), null, { timeout: 3000 }).catch(() => undefined);
    comprobar(/^•+$/.test(limpio(await pa.textContent('[data-credencial-nueva] [data-credencial]'))) && !(await pa.evaluate(() => document.body.textContent)).includes(clave)
      && (await pa.locator('[data-ver-credencial]').textContent()).includes('Mostrar la clave'), `${A} px: «Ocultar la clave» vuelve el campo a puntos y la clave no está en el DOM`);

    await pa.click('[data-ya-la-cargue]');
    await pa.waitForSelector('[data-credencial-nueva]', { state: 'detached' });
    comprobar(!(await pa.textContent('body')).includes(clave), `${A} px: «Ya la cargué» quita la credencial del DOM (la clave ya no está en la página)`);
    comprobar(await pa.evaluate(() => document.activeElement?.hasAttribute('data-rotar') === true), `${A} px: tras «Ya la cargué» el foco vuelve a «Rotar la credencial»`);
    clave = null;

    // De fondo, en la base (solo lectura): un evento `rotacion` de ese equipo y la credencial anterior inactiva.
    const ev = leer(`SELECT count(*) FROM evento WHERE dispositivo_id = '${id}' AND tipo = 'rotacion'`);
    const cr = leer(`SELECT count(*) || ' ' || count(*) FILTER (WHERE activa) || ' ' || count(*) FILTER (WHERE NOT activa) FROM credencial WHERE dispositivo_id = '${id}'`);
    comprobar(ev === '1', `${A} px: en la base quedó un evento «rotacion» del equipo`, `eventos ${ev}`);
    comprobar(cr === '2 1 1', `${A} px: en la base, la credencial anterior quedó inactiva y hay una sola activa (total, activas, inactivas)`, cr);
    await foto(pa, 'credencial-tras-ya-la-cargue');
  });

  // ── (3) Administrador: dar de baja ──
  await paso(`${A} px: administrador, dar de baja`, async () => {
    await pa.click('[data-dar-de-baja]');
    await pa.waitForSelector('[data-confirmar-baja-aviso]');
    await pa.waitForTimeout(500);
    const t = limpio(await pa.textContent('[data-confirmar-baja-aviso]'));
    comprobar(t.includes(nombre) && t.includes('No se puede deshacer'), `${A} px: la confirmación de baja nombra el equipo y dice que no se puede deshacer`, t.slice(0, 160));
    comprobar(envios.baja === 0, `${A} px: el primer clic en «Dar de baja» no envía nada`);
    await sinDesborde(pa, `${A} px, confirmación de baja abierta`);
    await foto(pa, 'credencial-confirmar-baja');

    await pa.click('[data-confirmar-baja]');
    await pa.waitForFunction(() => /quedó dado de baja/.test(document.querySelector('[data-aviso-credencial]')?.textContent ?? ''), null, { timeout: 15000 });
    comprobar(envios.baja === 1, `${A} px: al confirmar se envía una sola baja`, String(envios.baja));
    const av = limpio(await pa.textContent('[data-aviso-credencial]'));
    comprobar(av.includes(nombre) && /Se revocó 1 credencial/.test(av), `${A} px: el aviso dice que quedó dado de baja y cuántas credenciales se revocaron (1)`, av.slice(0, 200));
    await pa.waitForSelector('[data-dar-de-baja]:disabled');
    const mb = limpio(await motivoDe(pa, '[data-dar-de-baja]').textContent());
    const mr = limpio(await motivoDe(pa, '[data-rotar]').textContent());
    comprobar(await pa.locator('[data-rotar]').isDisabled() && mr === 'está dado de baja', `${A} px: «Rotar la credencial» queda desactivado: «está dado de baja»`, mr);
    comprobar(mb === 'ya está dado de baja', `${A} px: «Dar de baja» queda desactivado: «ya está dado de baja»`, mb);
    comprobar((await pa.locator('[data-confirmar-baja-aviso]').count()) === 0, `${A} px: la confirmación se cerró`);
    await sinDesborde(pa, `${A} px, equipo dado de baja`);
    await foto(pa, 'credencial-baja-final');

    const est = leer(`SELECT estado FROM dispositivo WHERE id = '${id}'`);
    const act = leer(`SELECT count(*) FROM credencial WHERE dispositivo_id = '${id}' AND activa`);
    const evb = leer(`SELECT count(*) FROM evento WHERE dispositivo_id = '${id}' AND tipo = 'baja'`);
    comprobar(est === 'baja' && act === '0' && evb === '1', `${A} px: en la base, estado = 'baja', sin credenciales activas y un evento «baja»`, `${est} ${act} ${evb}`);
  });
  comprobar(errAd.length === 0, `${A} px: administrador: sin errores de JavaScript ni peticiones fallidas`, errAd.join(' | '));
  await ctxAd.close();
}
await motor.close();
process.exit(fallos === 0 ? 0 : 1);
