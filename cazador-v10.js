/* =========================================================
   App del cazador · acceso, mapa, GPS, jornada, puntos y llenado de bebederos
   ========================================================= */
const $ = id => document.getElementById(id);
const VISTAS = ['codigo', 'consentimiento', 'mapa'];
function mostrar(v) { VISTAS.forEach(x => { $('vista-' + x).hidden = x !== v; }); }

/* ---------- Inicio ---------- */
async function inicio() {
  const { data: { session } } = await sb.auth.getSession();
  const guardado = leerLocal('coto-socio');
  if (!session || !guardado) { mostrar('codigo'); return; }

  let socio = guardado;
  const r = await sb.from('socios').select('nombre,consentimiento').eq('user_id', session.user.id).maybeSingle();
  if (!r.error) {
    if (!r.data) { // el código se desactivó o se usó en otro móvil
      localStorage.removeItem('coto-socio');
      mostrar('codigo');
      $('error-codigo').textContent = 'Tu acceso ya no es válido en este móvil. Vuelve a meter tu código.';
      return;
    }
    socio = { ...guardado, ...r.data };
    guardarLocal('coto-socio', { nombre: socio.nombre });
  }
  if (!socio.consentimiento && !leerLocal('coto-consentimiento-v3')) { mostrar('consentimiento'); return; }
  abrirMapa(socio.nombre);
}

/* ---------- 1. Código ---------- */
$('codigo').addEventListener('input', e => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); $('error-codigo').textContent = ''; });
$('codigo').addEventListener('keydown', e => { if (e.key === 'Enter') $('btn-entrar').click(); });
$('btn-entrar').onclick = async () => {
  const c = $('codigo').value.trim().toUpperCase();
  const btn = $('btn-entrar'), err = $('error-codigo');
  if (c.length !== 6) { err.textContent = 'El código tiene 6 letras o números.'; return; }
  btn.disabled = true; btn.textContent = 'Comprobando…';
  try {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) {
      const { error } = await sb.auth.signInAnonymously();
      if (error) throw error;
    }
    const { data, error } = await sb.rpc('canjear_codigo', { c });
    if (error) throw error;
    if (!data) { err.textContent = 'Código no válido. Revísalo o pídeselo al gestor.'; return; }
    guardarLocal('coto-socio', { nombre: data });
    await inicio();
  } catch (e) {
    console.error(e);
    err.textContent = 'No se pudo conectar. Comprueba la cobertura e inténtalo otra vez.';
  } finally {
    btn.disabled = false; btn.textContent = 'Entrar';
  }
};

/* ---------- 2. Consentimiento ---------- */
$('btn-acepto').onclick = async () => {
  guardarLocal('coto-consentimiento-v3', new Date().toISOString());
  try { await sb.rpc('registrar_consentimiento'); } catch (e) { /* se reintenta más adelante */ }
  inicio();
};
$('btn-no-acepto').onclick = () => {
  $('error-consentimiento').textContent = 'Sin aceptar no puedes usar la app. Si tienes dudas, habla con el gestor del coto.';
};

/* ---------- 3. Mapa ---------- */
let ultimaPrec = 9999;
let map, capas, datos, marcaYo, circuloYo, ultimaPos = null, primeraPos = true, nivelZona = '';

async function abrirMapa(nombre) {
  mostrar('mapa');
  $('saludo').textContent = 'Hola, ' + String(nombre || '').split(' ')[0];
  if (!map) map = crearMapa('mapa', 'topright');
  setTimeout(() => map.invalidateSize(), 60);
  try {
    datos = await cargarDatosCoto();
    $('estado-datos').textContent = datos.sinConexion ? 'Sin conexión · datos guardados' : '';
    try { revsServidor = await cargarRevisiones(); } catch (e) { console.error(e); }
    pintar();
    encuadrar(map, capas);
    pintarLeyenda();
    $('btn-filtro').classList.toggle('activo', tiposOcultos.size > 0);
  } catch (e) {
    console.error(e);
    $('estado-datos').textContent = 'No se pudo cargar el coto';
  }
  pintarCola();
  sincronizarCola();
  encenderGps();
  cargarHoy();
  comprobarEnlace();
}

/* ---------- 📅 Hoy se puede cazar y calendario ---------- */
let tmp = null;
async function cargarHoy() {
  try { tmp = await cargarTemporada(); } catch (e) { console.error(e); return; }
  const hoy = isoLocal(new Date());
  // no se abre sola si ya hay otra ficha abierta (bebedero, pegatina o escáner)
  const ocupado = ['hoja-beb', 'hoja-alta', 'escaner', 'hoja'].some(id => !$(id).hidden);
  if (leerLocal('coto-hoy-visto') !== hoy && !ocupado) { abrirHoy(); guardarLocal('coto-hoy-visto', hoy); }
}
function abrirHoy() {
  if (!tmp) return;
  $('filtro').hidden = true; $('leyenda').hidden = true;
  const ahora = new Date(), dia = diaDeCaza(ahora, tmp), proximos = proximosDias(ahora, tmp, 8);
  const esp = especiesDelDia(ahora, tmp);
  const evPorDia = {}; tmp.eventos.forEach(e => { (evPorDia[e.fecha] = evPorDia[e.fecha] || []).push(e); });
  const hoyIso = isoLocal(ahora);
  const proximoDia = proximos.find(d => d !== hoyIso);
  const cab = dia.si
    ? `<div class="hoy-estado si">✅ Hoy se caza <small>(${esc(dia.motivo)})</small></div>`
    : `<div class="hoy-estado no">⛔ Hoy no se caza<small>${esc(dia.motivo)}${proximoDia ? ' · Próximo día: ' + esc(fechaCorta(proximoDia)) : ''}</small></div>`;
  const filaEsp = e => {
    const est = e.sinFechas ? '<span class="et gris">Fechas sin poner</span>'
      : (e.abierta ? '<span class="et verde">Abierta</span>' : '<span class="et rojo">Cerrada</span>');
    const cupo = textoCupo(e);
    return `<div class="hoy-esp"><span class="hoy-ico">${esc(e.icono)}</span><div><b>${esc(e.nombre)}</b>` +
      `${cupo ? `<small>Cupo: ${esc(cupo)}</small>` : ''}${e.notas ? `<small>${esc(e.notas)}</small>` : ''}</div>${est}</div>`;
  };
  const filaDia = d => `<div class="hoy-dia"><b>${esc(fechaCorta(d))}</b>${d === hoyIso ? ' <span class="et verde">Hoy</span>' : ''}` +
    (evPorDia[d] || []).map(e => `<div class="hoy-ev">${TIPOS_EVENTO[e.tipo]?.icono || '📌'} ${esc(e.titulo)}${e.notas ? ` <small>${esc(e.notas)}</small>` : ''}</div>`).join('') + `</div>`;
  const otrosEv = tmp.eventos.filter(e => e.fecha >= hoyIso && !proximos.includes(e.fecha)).slice(0, 6);
  $('hoy-contenido').innerHTML =
    `<div class="hoy-fecha">${esc(fechaLarga(ahora))}</div>${cab}` +
    (tmp.temporada.aviso ? `<div class="hoy-aviso">📢 ${esc(tmp.temporada.aviso)}</div>` : '') +
    `<h3>${dia.si ? 'Qué se puede cazar hoy' : 'Especies del coto'}</h3>` +
    (esp.length ? esp.map(filaEsp).join('') : '<p>El gestor aún no ha puesto las especies.</p>') +
    `<h3>Próximos días de caza</h3>` + (proximos.length ? proximos.map(filaDia).join('') : '<p>No hay días de caza próximos.</p>') +
    (otrosEv.length ? `<h3>Otros eventos</h3>` + otrosEv.map(e => `<div class="hoy-ev">${TIPOS_EVENTO[e.tipo]?.icono || '📌'} <b>${esc(fechaCorta(e.fecha))}</b> · ${esc(e.titulo)}</div>`).join('') : '') +
    (tmp.sinConexion ? '<p><small>Sin conexión: datos guardados en el móvil.</small></p>' : '');
  $('hoja-hoy').hidden = false;
}
$('btn-hoy').onclick = () => { if ($('hoja-hoy').hidden) abrirHoy(); else $('hoja-hoy').hidden = true; };
$('hoy-cerrar').onclick = () => { $('hoja-hoy').hidden = true; };

function pintarLeyenda() {
  const tiposZona = [...new Set(datos.zonas.map(z => z.tipo))];
  const tiposPunto = [...new Set(datos.puntos.map(p => p.tipo))];
  $('leyenda').innerHTML =
    `<div><span class="cuadro" style="border-color:#FFE14D"></span>Parcelas del coto</div>` +
    tiposZona.map(t => `<div><span class="cuadro" style="border-color:${TIPOS_ZONA[t].color};background:${TIPOS_ZONA[t].color}55"></span>Zona ${TIPOS_ZONA[t].nombre.toLowerCase()}</div>`).join('') +
    tiposPunto.map(t => `<div><span>${TIPOS_PUNTO[t].icono}</span>${TIPOS_PUNTO[t].nombre}</div>`).join('');
}
$('btn-leyenda').onclick = () => { $('leyenda').hidden = !$('leyenda').hidden; };

/* ---------- ⋮ Elegir qué puntos se ven ---------- */
function repintarPuntos() {
  if (!datos) return;
  pintar();
  pintarCola();
  $('btn-filtro').classList.toggle('activo', tiposOcultos.size > 0);
}
$('btn-filtro').onclick = () => {
  const f = $('filtro');
  if (f.hidden) {
    $('leyenda').hidden = true;
    pintarFiltro($('filtro-lista'), repintarPuntos, t => (datos ? datos.puntos.filter(p => p.tipo === t).length : 0));
  }
  f.hidden = !f.hidden;
};
$('filtro-cerrar').onclick = () => { $('filtro').hidden = true; };

/* ---------- GPS: encendido siempre que la app esté abierta ---------- */
let gpsWatch = null, enJornada = false;
function encenderGps() {
  if (gpsWatch !== null || !('geolocation' in navigator)) return;
  if (!ultimaPos) $('estado-gps').textContent = 'Buscando señal GPS…';
  gpsWatch = navigator.geolocation.watchPosition(nuevaPosicion, errorGps, { enableHighAccuracy: true, maximumAge: 5000, timeout: 30000 });
  $('btn-centrar').hidden = false;
}
function apagarGps() {
  if (gpsWatch !== null) navigator.geolocation.clearWatch(gpsWatch);
  gpsWatch = null;
}

/* ---------- Jornada: compartir posición y pantalla encendida ---------- */
$('btn-jornada').onclick = () => (enJornada ? terminarJornada() : empezarJornada());

function empezarJornada() {
  if (!('geolocation' in navigator)) { $('estado-gps').textContent = 'Este móvil no tiene GPS disponible'; return; }
  const pref = leerLocal('coto-pantalla');
  $('opc-pantalla').checked = pref === null ? true : !!pref;   // por defecto, encendida
  $('hoja-jornada').hidden = false;
}
$('jornada-compartir').onclick = () => iniciarJornada(true);
$('jornada-solo').onclick = () => iniciarJornada(false);
$('jornada-cancelar').onclick = () => { $('hoja-jornada').hidden = true; };

let compartiendo = false, ultimoEnvio = 0, temporizador = null, capaComp = null, nComp = 0, bloqueoPantalla = null;

function iniciarJornada(compartir) {
  $('hoja-jornada').hidden = true;
  enJornada = true; compartiendo = compartir;
  const pantalla = $('opc-pantalla').checked;
  guardarLocal('coto-pantalla', pantalla);
  if (pantalla) pedirPantalla();
  ultimoEnvio = 0; nComp = 0;
  encenderGps();
  const b = $('btn-jornada'); b.textContent = '■ Terminar jornada'; b.classList.add('rojo');
  if (compartiendo) { temporizador = setInterval(refrescarCompaneros, 15000); enviarPosicion(true); refrescarCompaneros(); }
  pintarEstado();
}

async function pedirPantalla() {
  try { if ('wakeLock' in navigator) bloqueoPantalla = await navigator.wakeLock.request('screen'); } catch (e) { bloqueoPantalla = null; }
}

async function enviarPosicion(forzar = false) {
  if (!compartiendo || !ultimaPos) return;
  if (!forzar && Date.now() - ultimoEnvio < 20000) return;
  ultimoEnvio = Date.now();
  try {
    await sb.rpc('compartir_posicion', { p_lat: +ultimaPos[0].toFixed(6), p_lng: +ultimaPos[1].toFixed(6), p_prec: Math.round(ultimaPrec) });
    refrescarCompaneros();
  } catch (e) { ultimoEnvio = 0; }
}

async function refrescarCompaneros() {
  if (!compartiendo) return;
  try {
    const lista = await leerCompaneros();
    nComp = lista.filter(c => !c.soy_yo).length;
    capaComp = pintarCompaneros(map, capaComp, lista);
    pintarEstado();
  } catch (e) { /* sin cobertura: se reintenta en el siguiente ciclo */ }
}

function pintarEstado() {
  const gps = ultimaPos ? `GPS activo · ±${Math.round(ultimaPrec)} m` : (gpsWatch !== null ? 'Buscando señal GPS…' : 'GPS apagado');
  const extra = !enJornada ? '' : (compartiendo ? ` · 👥 ${nComp} ${nComp === 1 ? 'compañero' : 'compañeros'}` : ' · jornada solo para mí');
  $('estado-gps').textContent = gps + extra;
}

/* Al volver a la app (pantalla desbloqueada o vuelta desde otra app): GPS y envío al momento */
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !map || $('vista-mapa').hidden) return;
  encenderGps();
  if (enJornada) {
    if (leerLocal('coto-pantalla')) pedirPantalla();
    enviarPosicion(true);
    refrescarCompaneros();
  }
});

function terminarJornada() {
  if (temporizador) { clearInterval(temporizador); temporizador = null; }
  if (compartiendo) sb.rpc('dejar_de_compartir').then(() => {}, () => {});
  enJornada = false; compartiendo = false;
  if (capaComp) { map.removeLayer(capaComp); capaComp = null; }
  if (bloqueoPantalla) { bloqueoPantalla.release().catch(() => {}); bloqueoPantalla = null; }
  const b = $('btn-jornada'); b.textContent = '▶ Empezar jornada'; b.classList.remove('rojo');
  pintarEstado();   // el GPS sigue encendido mientras la app esté abierta
}

function nuevaPosicion(p) {
  const ll = [p.coords.latitude, p.coords.longitude], prec = p.coords.accuracy || 0;
  ultimaPos = ll; ultimaPrec = prec;
  if (!marcaYo) {
    circuloYo = L.circle(ll, { radius: prec, color: '#1F6FEB', weight: 1, fillOpacity: .12, interactive: false }).addTo(map);
    marcaYo = L.circleMarker(ll, { radius: 10, color: '#fff', weight: 3, fillColor: '#1F6FEB', fillOpacity: 1 }).addTo(map);
  } else {
    marcaYo.setLatLng(ll); circuloYo.setLatLng(ll).setRadius(prec);
  }
  if (primeraPos) { map.setView(ll, Math.max(map.getZoom(), 16)); primeraPos = false; }
  pintarEstado();
  enviarPosicion();
  comprobarZona(p.coords.longitude, p.coords.latitude);
  if (bebAbierto) pintarDistancia();
}

function errorGps(e) {
  if (e.code === 1) {
    apagarGps();
    $('btn-centrar').hidden = true;
    $('estado-gps').textContent = 'Has bloqueado el GPS. Actívalo en los ajustes del navegador.';
  } else {
    $('estado-gps').textContent = 'Sin señal GPS. Sigo buscando…';
  }
}

$('btn-centrar').onclick = () => { if (ultimaPos) map.setView(ultimaPos, Math.max(map.getZoom(), 16)); };

/* ---------- Aviso de zonas ---------- */
function comprobarZona(lng, lat) {
  if (!datos) return;
  const pt = turf.point([lng, lat]);
  const dentro = g => { try { return turf.booleanPointInPolygon(pt, g); } catch (e) { return false; } };
  const zonaDe = tipo => datos.zonas.find(z => z.tipo === tipo && dentro(z.geom));
  let nivel = '', texto = '';
  const zp = zonaDe('prohibida'), zs = zonaDe('seguridad');
  if (zp) { nivel = 'prohibida'; texto = '⛔ ZONA PROHIBIDA' + (zp.nombre ? ' · ' + zp.nombre : ''); }
  else if (zs) { nivel = 'seguridad'; texto = '⚠️ ZONA DE SEGURIDAD' + (zs.nombre ? ' · ' + zs.nombre : ''); }
  else if (datos.parcelas.length && !datos.parcelas.some(p => dentro(p.geom))) { nivel = 'fuera'; texto = 'Estás FUERA del coto'; }

  const a = $('alerta');
  a.hidden = !nivel;
  a.textContent = texto;
  a.classList.toggle('aviso', nivel !== 'prohibida');
  if (nivel && nivel !== nivelZona && navigator.vibrate) navigator.vibrate(nivel === 'prohibida' ? [500, 200, 500, 200, 500] : [300, 150, 300]);
  nivelZona = nivel;
}

/* ---------- Marcar punto aquí ---------- */
let posMarca = null, tipoMarca = null, numeroMarca = null;
$('hoja-tipos').innerHTML = Object.entries(TIPOS_PUNTO).map(([k, t]) => `<button class="tipo" data-tipo="${k}"><span>${t.icono}</span>${t.nombre}</button>`).join('');

function abrirHoja() {
  tipoMarca = null; posMarca = null;
  $('hoja-nombre').value = ''; $('hoja-error').textContent = '';
  document.querySelectorAll('#hoja-tipos .tipo').forEach(b => b.classList.remove('elegido'));
  $('hoja-guardar').disabled = true;
  $('hoja').hidden = false;
  if (ultimaPos && ultimaPrec <= 30) { posMarca = { lat: ultimaPos[0], lng: ultimaPos[1], prec: ultimaPrec }; pintarPosHoja(); return; }
  $('hoja-pos').textContent = '📡 Buscando tu posición…';
  navigator.geolocation.getCurrentPosition(p => {
    posMarca = { lat: p.coords.latitude, lng: p.coords.longitude, prec: p.coords.accuracy || 0 };
    pintarPosHoja();
  }, e => {
    $('hoja-pos').textContent = e.code === 1 ? '⚠️ Has bloqueado el GPS. Actívalo en los ajustes del navegador.' : '⚠️ No encuentro señal GPS. Muévete a un sitio despejado e inténtalo otra vez.';
  }, { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 });
}
function pintarPosHoja() {
  const p = Math.round(posMarca.prec);
  $('hoja-pos').textContent = `📍 Posición encontrada · precisión ±${p} m` + (p > 30 ? ' (poco precisa: espera un poco o muévete a un claro)' : '');
  $('hoja-guardar').disabled = !tipoMarca;
}
function cerrarHoja() { $('hoja').hidden = true; numeroMarca = null; $('hoja-titulo').textContent = '📍 Marcar punto aquí'; }

$('btn-marcar').onclick = abrirHoja;
$('hoja-cancelar').onclick = cerrarHoja;
$('hoja-tipos').addEventListener('click', e => {
  const b = e.target.closest('.tipo'); if (!b) return;
  tipoMarca = b.dataset.tipo;
  document.querySelectorAll('#hoja-tipos .tipo').forEach(x => x.classList.toggle('elegido', x === b));
  $('hoja-guardar').disabled = !posMarca;
});
$('hoja-guardar').onclick = async () => {
  const b = $('hoja-guardar'); b.disabled = true; b.textContent = 'Guardando…';
  const punto = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    tipo: tipoMarca, nombre: $('hoja-nombre').value.trim(),
    lat: +posMarca.lat.toFixed(7), lng: +posMarca.lng.toFixed(7), hora: new Date().toISOString()
  };
  if (numeroMarca && tipoMarca === 'bebedero') punto.numero = numeroMarca;
  try {
    if (!navigator.onLine) { encolar(punto); return; }
    const r = await enviarPunto(punto);
    if (r.red) { encolar(punto); return; }
    if (r.error) throw r.error;
    cerrarHoja();
    aviso(r.data === 'aprobado' ? '✅ Punto guardado en el mapa' : '✅ Enviado al gestor. Aparecerá cuando lo apruebe.');
    if (r.data === 'aprobado') await refrescarCoto();
  } catch (e) {
    console.error(e);
    $('hoja-error').textContent = 'No se pudo guardar el punto. Inténtalo otra vez.';
  } finally { b.textContent = 'Guardar punto'; b.disabled = !(tipoMarca && posMarca); }
};

/* ---------- Puntos sin cobertura: se guardan en el móvil y se envían solos ---------- */
const CLAVE_COLA = 'coto-cola-puntos';
const leerCola = () => leerLocal(CLAVE_COLA) || [];
let capaCola = null, enviando = false;

function esErrorDeRed(e) {
  const m = String((e && (e.message || e.details)) || e || '');
  return /fetch|network|load failed|timeout|tiempo|offline|conex/i.test(m);
}
/* Envía un punto. Devuelve {data} si va bien, {red:true} si no hay señal, {error} si el servidor lo rechaza */
async function enviarPunto(p) {
  try {
    const args = { p_tipo: p.tipo, p_nombre: p.nombre, p_lat: p.lat, p_lng: p.lng };
    if (p.numero) args.p_numero = p.numero;
    const llamada = sb.rpc('marcar_punto', args);
    const limite = new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 12000));
    const { data, error } = await Promise.race([llamada, limite]);
    if (error) return esErrorDeRed(error) ? { red: true } : { error };
    return { data };
  } catch (e) { return esErrorDeRed(e) ? { red: true } : { error: e }; }
}
function encolar(p) {
  const cola = leerCola(); cola.push(p); guardarLocal(CLAVE_COLA, cola);
  cerrarHoja();
  aviso('📴 Sin cobertura: punto guardado en el móvil. Se enviará solo cuando haya señal.');
  pintarCola();
}
function pintarCola() {
  if (!map) return;
  const cola = leerCola();
  if (capaCola) map.removeLayer(capaCola);
  capaCola = L.featureGroup();
  cola.forEach(p => {
    if (tiposOcultos.has(p.tipo)) return;
    const t = TIPOS_PUNTO[p.tipo] || TIPOS_PUNTO.otro;
    L.marker([p.lat, p.lng], { icon: iconoPunto(p.tipo), opacity: .55 })
      .bindPopup(`<b>${esc(t.nombre)}</b> ⏳ pendiente de enviar${p.nombre ? '<br>' + esc(p.nombre) : ''}<br><small>Marcado ${new Date(p.hora).toLocaleString('es-ES', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</small>`)
      .addTo(capaCola);
  });
  capaCola.addTo(map);
  const nr = leerColaRev().length, partes = [];
  if (cola.length) partes.push(`${cola.length} ${cola.length === 1 ? 'punto' : 'puntos'}`);
  if (nr) partes.push(`${nr} ${nr === 1 ? 'revisión' : 'revisiones'}`);
  $('cola-info').textContent = partes.length ? `⏳ ${partes.join(' y ')} por enviar` : '';
}
async function sincronizarCola() {
  if (enviando || !navigator.onLine) return;
  sincronizarRevisiones();
  let cola = leerCola(); if (!cola.length) return;
  enviando = true;
  let ok = 0, pendientes = 0;
  try {
    for (const p of cola) {
      const r = await enviarPunto(p);
      if (r.red) break;
      if (r.error) {
        console.error(r.error);
        if (/ya está dada de alta/.test(r.error.message || '')) {   // otra persona ya dio de alta esa pegatina: se descarta
          aviso('⚠️ ' + r.error.message); cola = leerCola().filter(x => x.id !== p.id); guardarLocal(CLAVE_COLA, cola); continue;
        }
        break;
      }
      ok++;
      if (r.data === 'pendiente') pendientes++;
      cola = leerCola().filter(x => x.id !== p.id); guardarLocal(CLAVE_COLA, cola);
    }
  } finally { enviando = false; }
  if (ok) {
    aviso(`📶 ${ok} ${ok === 1 ? 'punto enviado' : 'puntos enviados'}` + (pendientes ? ` (${pendientes === 1 ? 'espera' : 'esperan'} la aprobación del gestor)` : ''));
    await refrescarCoto();
  }
  pintarCola();
}
async function refrescarCoto() {
  try {
    datos = await cargarDatosCoto();
    try { revsServidor = await cargarRevisiones(); } catch (e) {}
    pintar(); pintarLeyenda();
  } catch (e) {}
}
window.addEventListener('online', sincronizarCola);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sincronizarCola(); });
setInterval(sincronizarCola, 30000);

function aviso(txt) {
  const a = $('toast'); a.textContent = txt; a.hidden = false;
  clearTimeout(aviso.t); aviso.t = setTimeout(() => { a.hidden = true; }, 4000);
}


/* =========================================================
   💧 Control de llenado de bebederos con pegatinas QR
   ========================================================= */
let revsServidor = [];
const CLAVE_COLA_REV = 'coto-cola-revisiones';
const leerColaRev = () => leerLocal(CLAVE_COLA_REV) || [];
/* Lo del servidor + lo apuntado sin cobertura, para que el mapa lo refleje al momento */
const todasRevisiones = () => revsServidor.concat(leerColaRev().map(r => ({ punto_id: r.punto_id, estado: r.estado, fecha: r.hora, local: true })));

function opcionesMapa() {
  return { popupParcelas: true, infoPunto: pt => (pt.tipo === 'bebedero' ? infoBebedero(pt) : null) };
}
function pintar() { capas = pintarCoto(map, datos, capas, opcionesMapa()); }

function infoBebedero(pt) {
  const e = estadoBebedero(pt, todasRevisiones());
  return {
    icono: iconoBebedero(pt.numero, e.color),
    html: `<div class="beb-estado"><span class="beb-punto" style="background:${COLOR_LLENADO[e.color]}"></span>${esc(e.texto)}</div>` +
      (e.ultima ? `<div class="beb-sub">Última vez: ${ESTADOS_LLENADO[e.ultima.estado].nombre.toLowerCase()} ${haceTexto(e.ultima.fecha)}</div>` : '') +
      (pt.numero && pt.estado !== 'pendiente' ? `<button class="mini" data-revisar="${pt.numero}">💧 Apuntar llenado</button>` : '')
  };
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-revisar]'); if (!b) return;
  map.closePopup(); abrirBebedero(+b.dataset.revisar);
});

/* ---------- 📷 Escáner de pegatinas ---------- */
let streamEsc = null, bucleEsc = null, lienzoEsc = null;
async function abrirEscaner() {
  $('escaner').hidden = false; $('esc-error').textContent = ''; $('esc-num').value = '';
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    $('esc-error').textContent = 'Este móvil no deja usar la cámara desde la app. Escribe el número de la pegatina.'; return;
  }
  try {
    streamEsc = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    const v = $('esc-video'); v.srcObject = streamEsc; await v.play();
    leerFotograma();
  } catch (e) {
    console.error(e);
    $('esc-error').textContent = e && e.name === 'NotAllowedError'
      ? 'Has bloqueado la cámara. Permítela en los ajustes del navegador o escribe el número de la pegatina.'
      : 'No se pudo abrir la cámara. Escribe el número de la pegatina.';
  }
}
function leerFotograma() {
  if (!streamEsc) return;
  const v = $('esc-video');
  if (v.readyState >= 2 && v.videoWidth && typeof jsQR === 'function') {
    lienzoEsc = lienzoEsc || document.createElement('canvas');
    const w = Math.min(640, v.videoWidth), h = Math.round(v.videoHeight * w / v.videoWidth);
    lienzoEsc.width = w; lienzoEsc.height = h;
    const ctx = lienzoEsc.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(v, 0, 0, w, h);
    const r = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' });
    const n = r && numeroDeQR(r.data);
    if (n) { if (navigator.vibrate) navigator.vibrate(80); cerrarEscaner(); abrirBebedero(n); return; }
  }
  bucleEsc = setTimeout(leerFotograma, 180);
}
function cerrarEscaner() {
  clearTimeout(bucleEsc);
  if (streamEsc) streamEsc.getTracks().forEach(t => t.stop());
  streamEsc = null; $('escaner').hidden = true;
}
$('btn-escanear').onclick = abrirEscaner;
$('esc-cerrar').onclick = cerrarEscaner;
$('esc-abrir').onclick = () => {
  const n = parseInt($('esc-num').value, 10);
  if (!n) { $('esc-error').textContent = 'Escribe el número que pone en la pegatina.'; return; }
  cerrarEscaner(); abrirBebedero(n);
};
$('esc-num').addEventListener('keydown', e => { if (e.key === 'Enter') $('esc-abrir').click(); });

/* ---------- Ficha del bebedero: apuntar cómo estaba ---------- */
let bebAbierto = null;
function abrirBebedero(numero) {
  if (!datos) return;
  const pt = datos.puntos.find(p => p.tipo === 'bebedero' && p.numero === numero);
  $('filtro').hidden = true; $('leyenda').hidden = true; $('hoja-hoy').hidden = true;
  if (!pt) { abrirAlta(numero); return; }
  bebAbierto = pt;
  const e = estadoBebedero(pt, todasRevisiones());
  $('beb-titulo').textContent = `💧 Bebedero nº ${pt.numero}`;
  $('beb-nombre').textContent = pt.nombre || '';
  $('beb-estado').innerHTML = `<span class="beb-punto" style="background:${COLOR_LLENADO[e.color]}"></span>${esc(e.texto)}`;
  $('beb-ultima').textContent = e.ultima
    ? `Última vez: ${ESTADOS_LLENADO[e.ultima.estado].nombre.toLowerCase()} ${haceTexto(e.ultima.fecha)}${e.ultima.local ? ' (sin enviar)' : ''}`
    : 'Nadie ha apuntado nada todavía.';
  $('beb-dura').textContent = e.dur.propia
    ? `Lleno suele aguantar ≈ ${diasTexto(e.dur.dias)} (según ${e.dur.n} ${e.dur.n === 1 ? 'vez' : 'veces'}).`
    : `Aún no sé cuánto aguanta: de momento calculo ${DIAS_POR_DEFECTO} días.`;
  pintarDistancia();
  $('beb-error').textContent = '';
  $('hoja-beb').hidden = false;
}
function pintarDistancia() {
  if (!bebAbierto) return;
  if (!ultimaPos) { $('beb-dist').textContent = '📡 Buscando tu posición…'; $('beb-dist').className = ''; return; }
  const d = metrosEntre(ultimaPos[0], ultimaPos[1], bebAbierto.lat, bebAbierto.lng);
  const lejos = d > 100;
  $('beb-dist').textContent = lejos
    ? `⚠️ Estás a ${d >= 1000 ? (d / 1000).toLocaleString('es-ES', { maximumFractionDigits: 1 }) + ' km' : d + ' m'} del bebedero. Se guardará igual, pero el gestor verá que lo apuntaste lejos.`
    : `📍 Estás junto al bebedero (${d} m)`;
  $('beb-dist').className = lejos ? 'beb-lejos' : 'beb-cerca';
}
$('beb-cancelar').onclick = () => { $('hoja-beb').hidden = true; bebAbierto = null; };
$('beb-ver').onclick = () => {
  const pt = bebAbierto; $('hoja-beb').hidden = true; bebAbierto = null;
  if (pt) map.setView([pt.lat, pt.lng], 18);
};
$('beb-botones').addEventListener('click', async e => {
  const b = e.target.closest('[data-estado]'); if (!b || !bebAbierto) return;
  const pt = bebAbierto, estado = b.dataset.estado;
  const rev = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), punto_id: pt.id, numero: pt.numero, estado, hora: new Date().toISOString() };
  if (ultimaPos) { rev.lat = +ultimaPos[0].toFixed(7); rev.lng = +ultimaPos[1].toFixed(7); }
  document.querySelectorAll('#beb-botones button').forEach(x => { x.disabled = true; });
  let r = { red: true };
  if (navigator.onLine) r = await enviarRevision(rev);
  document.querySelectorAll('#beb-botones button').forEach(x => { x.disabled = false; });
  if (r.error) { $('beb-error').textContent = 'No se pudo guardar: ' + (r.error.message || r.error); return; }
  $('hoja-beb').hidden = true; bebAbierto = null;
  if (r.red) {
    const cola = leerColaRev(); cola.push(rev); guardarLocal(CLAVE_COLA_REV, cola);
    aviso(`📴 Sin cobertura: guardado en el móvil. Bebedero nº ${pt.numero}: ${ESTADOS_LLENADO[estado].nombre.toLowerCase()}.`);
  } else {
    revsServidor.push({ punto_id: pt.id, estado, fecha: rev.hora });
    aviso(`✅ Bebedero nº ${pt.numero}: ${ESTADOS_LLENADO[estado].nombre.toLowerCase()}`);
  }
  pintar(); pintarCola();
});

async function enviarRevision(r) {
  try {
    const llamada = sb.rpc('registrar_revision', { p_punto: r.punto_id, p_estado: r.estado, p_hora: r.hora, p_lat: r.lat ?? null, p_lng: r.lng ?? null });
    const limite = new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 12000));
    const { data, error } = await Promise.race([llamada, limite]);
    if (error) return esErrorDeRed(error) ? { red: true } : { error };
    return { data };
  } catch (e) { return esErrorDeRed(e) ? { red: true } : { error: e }; }
}
let enviandoRev = false;
async function sincronizarRevisiones() {
  if (enviandoRev || !navigator.onLine) return;
  let cola = leerColaRev(); if (!cola.length) return;
  enviandoRev = true; let ok = 0;
  try {
    for (const r of cola) {
      const res = await enviarRevision(r);
      if (res.red) break;
      if (res.error && !/ya no existe/.test(res.error.message || '')) { console.error(res.error); break; }
      ok++;
      cola = leerColaRev().filter(x => x.id !== r.id); guardarLocal(CLAVE_COLA_REV, cola);
    }
  } finally { enviandoRev = false; }
  if (ok) { aviso(`📶 ${ok} ${ok === 1 ? 'revisión enviada' : 'revisiones enviadas'}`); await refrescarCoto(); }
  pintarCola();
}

/* ---------- Pegatina que aún no es de ningún bebedero: alta en el sitio ---------- */
function abrirAlta(numero) {
  $('alta-titulo').textContent = `🏷️ Pegatina nº ${numero}`;
  $('hoja-alta').hidden = false;
  $('alta-crear').onclick = () => {
    $('hoja-alta').hidden = true;
    abrirHoja();
    numeroMarca = numero; tipoMarca = 'bebedero';
    $('hoja-titulo').textContent = `💧 Alta del bebedero nº ${numero}`;
    document.querySelectorAll('#hoja-tipos .tipo').forEach(x => x.classList.toggle('elegido', x.dataset.tipo === 'bebedero'));
    $('hoja-guardar').disabled = !posMarca;
  };
}
$('alta-cancelar').onclick = () => { $('hoja-alta').hidden = true; };

/* ---------- Enlace de la pegatina abierto con la cámara del móvil (app.html#b214) ---------- */
function comprobarEnlace() {
  const m = location.hash.match(/^#b(\d{1,5})$/i);
  if (!m || !datos) return;
  history.replaceState(null, '', location.pathname + location.search);
  abrirBebedero(+m[1]);
}
window.addEventListener('hashchange', comprobarEnlace);

/* ---------- Arranque ---------- */
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw2.js').catch(() => {});
inicio().catch(e => { console.error(e); mostrar('codigo'); });
