/* =========================================================
   Panel del gestor · socios, parcelas, zonas, puntos, temporada y bebederos
   ========================================================= */
const $ = id => document.getElementById(id);
let map, capas, datos = { parcelas: [], zonas: [], puntos: [] }, socios = [], modoPunto = false, revisiones = [];

function log(txt, cls = '') { const d = document.createElement('div'); d.className = cls; d.textContent = txt; $('registro').prepend(d); }
function fallo(e, que) { console.error(e); alert(`No se pudo ${que}.\n\n${e.message || e}`); }

/* ---------- Acceso ---------- */
async function inicio() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return verAcceso();
  const { data, error } = await sb.from('gestores').select('user_id').eq('user_id', session.user.id).maybeSingle();
  if (error || !data) {
    await sb.auth.signOut();
    return verAcceso('Esta cuenta no tiene permiso de gestor.');
  }
  verPanel();
}
function verAcceso(msg = '') {
  document.body.classList.remove('panel');
  $('acceso-gestor').hidden = false; $('lateral').hidden = true; $('mapa-panel').hidden = true;
  $('error-acceso').textContent = msg;
}
$('btn-acceder').onclick = async () => {
  const b = $('btn-acceder'); b.disabled = true;
  const { error } = await sb.auth.signInWithPassword({ email: $('email').value.trim(), password: $('clave').value });
  b.disabled = false;
  if (error) { $('error-acceso').textContent = 'Email o contraseña incorrectos.'; return; }
  inicio();
};
$('clave').addEventListener('keydown', e => { if (e.key === 'Enter') $('btn-acceder').click(); });
$('btn-salir').onclick = async () => { await sb.auth.signOut(); location.reload(); };

async function verPanel() {
  document.body.classList.add('panel');
  $('acceso-gestor').hidden = true; $('lateral').hidden = false; $('mapa-panel').hidden = false;
  if (!map) prepararMapa();
  setTimeout(() => map.invalidateSize(), 60);
  await recargarSocios();
  await recargarCoto(true);
  recargarTemporada();
  refrescarCampo();
  if (!verPanel.t) verPanel.t = setInterval(refrescarCampo, 15000);
}

/* ---------- Mapa ---------- */
function prepararMapa() {
  map = crearMapa('mapa-panel');
  L.drawLocal.draw.handlers.polygon.tooltip = { start: 'Pulsa para empezar la zona.', cont: 'Pulsa para añadir esquinas.', end: 'Pulsa en el primer punto para cerrar.' };
  map.on(L.Draw.Event.CREATED, async e => {
    const geom = e.layer.toGeoJSON().geometry;
    const { error } = await sb.from('zonas').insert({ tipo: $('zona-tipo').value, nombre: $('zona-nombre').value.trim(), geom });
    if (error) return fallo(error, 'guardar la zona');
    $('zona-nombre').value = '';
    recargarCoto();
  });
  map.on('click', e => { if (modoPunto) anadirPunto(e.latlng); });
}

/* Añade un punto donde se hizo clic (también si se pulsa encima de una parcela o zona) */
let ultimoClic = 0;
async function anadirPunto(latlng) {
  if (Date.now() - ultimoClic < 400) return;
  ultimoClic = Date.now();
  const { error } = await sb.from('puntos').insert({
    tipo: $('punto-tipo').value, nombre: $('punto-nombre').value.trim(), nota: $('punto-nota').value.trim() || null,
    lat: +latlng.lat.toFixed(7), lng: +latlng.lng.toFixed(7)
  });
  if (error) return fallo(error, 'guardar el punto');
  $('punto-nombre').value = ''; $('punto-nota').value = '';
  recargarCoto();
}

const opcionesMapa = () => ({ popupParcelas: true, borrarZona: true, borrarPunto: true, aprobarPunto: true, moverPuntos: moverPunto,
  infoPunto: pt => (pt.tipo === 'bebedero' ? infoBebederoPanel(pt) : null) });
function pintarMapa() { capas = pintarCoto(map, datos, capas, opcionesMapa()); }

async function recargarCoto(encuadre = false) {
  try { datos = await cargarDatosCoto(); } catch (e) { return fallo(e, 'cargar los datos del coto'); }
  try { revisiones = await cargarRevisiones(); } catch (e) { console.error(e); revisiones = []; }
  pintarMapa();
  pintarFiltro($('filtro-panel'), pintarMapa, t => datos.puntos.filter(x => x.tipo === t).length);
  if (encuadre) encuadrar(map, capas);
  [capas.parcelas, capas.zonas].forEach(g => g.on('click', e => {
    if (!modoPunto) return;
    setTimeout(() => map.closePopup(), 0);
    anadirPunto(e.latlng);
  }));
  pintarListas();
  pintarBebederos();
}

async function moverPunto(pt, ll) {
  const { error } = await sb.from('puntos').update({ lat: +ll.lat.toFixed(7), lng: +ll.lng.toFixed(7) }).eq('id', pt.id);
  if (error) fallo(error, 'mover el punto');
  recargarCoto();
}

/* ---------- Listas ---------- */
function pintarListas() {
  const totalHa = datos.parcelas.reduce((s, p) => s + Number(p.ha || 0), 0);
  $('n-parcelas').textContent = datos.parcelas.length ? `${datos.parcelas.length} · ${fmtHa(totalHa)} ha` : 'ninguna';
  $('n-zonas').textContent = datos.zonas.length || '';
  const pendientes = datos.puntos.filter(p => p.estado === 'pendiente').length;
  $('n-puntos').textContent = (datos.puntos.length || '') + (pendientes ? ` · ⏳ ${pendientes} por aprobar` : '');

  $('lista-zonas').innerHTML = datos.zonas.map(z => {
    const t = TIPOS_ZONA[z.tipo];
    const ha = turf.area(turf.feature(z.geom)) / 1e4;
    return `<div class="item"><div><span class="cuadro" style="display:inline-block;vertical-align:middle;border-color:${t.color};background:${t.color}55"></span>
      <b>${t.nombre}</b> ${esc(z.nombre)}<div class="sub">${fmtHa(ha)} ha</div></div>
      <div class="acc"><button class="mini claro" data-ver-zona="${z.id}">Ver</button><button class="mini peligro" style="margin:0" data-borrar-zona="${z.id}">Borrar</button></div></div>`;
  }).join('') || '<p class="ayuda">Aún no hay zonas.</p>';

  const quien = id => (socios.find(s => s.id === id) || {}).nombre || 'un socio';
  const ordenados = [...datos.puntos].sort((a, b) => (a.estado === 'pendiente' ? 0 : 1) - (b.estado === 'pendiente' ? 0 : 1));
  $('lista-puntos').innerHTML = ordenados.map(p => {
    const t = TIPOS_PUNTO[p.tipo], pend = p.estado === 'pendiente';
    return `<div class="item"${pend ? ' style="background:#FFF6E0"' : ''}><div>${t.icono} <b>${t.nombre}${p.numero ? ' nº ' + p.numero : ''}</b> ${esc(p.nombre)}
      ${pend ? `<div class="sub">⏳ Pendiente · marcado por ${esc(quien(p.creado_por))}</div>` : ''}${p.nota ? `<div class="sub">${esc(p.nota)}</div>` : ''}</div>
      <div class="acc">${pend ? `<button class="mini" data-aprobar-punto="${p.id}">Aprobar</button>` : ''}<button class="mini claro" data-ver-punto="${p.id}">Ver</button><button class="mini peligro" style="margin:0" data-borrar-punto="${p.id}">Borrar</button></div></div>`;
  }).join('') || '<p class="ayuda">Aún no hay puntos.</p>';
}

/* Botones de las listas y de los globos del mapa */
document.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset;
  if (d.verZona) { const z = datos.zonas.find(x => x.id === d.verZona); map.fitBounds(L.geoJSON(z.geom).getBounds(), { maxZoom: 17 }); }
  if (d.verPunto) { const p = datos.puntos.find(x => x.id === d.verPunto); map.setView([p.lat, p.lng], 17); }
  if (d.borrarZona && confirm('¿Borrar esta zona?')) {
    const { error } = await sb.from('zonas').delete().eq('id', d.borrarZona);
    if (error) return fallo(error, 'borrar la zona');
    map.closePopup(); recargarCoto();
  }
  if (d.aprobarPunto) {
    const { error } = await sb.from('puntos').update({ estado: 'aprobado' }).eq('id', d.aprobarPunto);
    if (error) return fallo(error, 'aprobar el punto');
    map.closePopup(); recargarCoto();
  }
  if (d.borrarPunto && confirm('¿Borrar este punto?')) {
    const { error } = await sb.from('puntos').delete().eq('id', d.borrarPunto);
    if (error) return fallo(error, 'borrar el punto');
    map.closePopup(); recargarCoto();
  }
});

/* ---------- Zonas y puntos ---------- */
$('zona-tipo').innerHTML = Object.entries(TIPOS_ZONA).map(([k, t]) => `<option value="${k}">${t.nombre}</option>`).join('');
$('punto-tipo').innerHTML = Object.entries(TIPOS_PUNTO).map(([k, t]) => `<option value="${k}">${t.icono} ${t.nombre}</option>`).join('');

$('btn-zona').onclick = () => {
  alternarModoPunto(false);
  const color = TIPOS_ZONA[$('zona-tipo').value].color;
  new L.Draw.Polygon(map, { showArea: false, allowIntersection: false, shapeOptions: { color, weight: 3, fillColor: color, fillOpacity: .28 } }).enable();
};

function alternarModoPunto(v = !modoPunto) {
  modoPunto = v;
  $('btn-punto').classList.toggle('modo-activo', v);
  $('btn-punto').textContent = v ? '✓ Terminar de añadir puntos' : 'Añadir puntos: pulsa en el mapa';
  $('ayuda-punto').textContent = v
    ? 'Haz clic en el mapa en cada sitio donde quieras un punto. Puedes cambiar el tipo entre uno y otro. Cuando acabes, pulsa «Terminar».'
    : 'Puedes arrastrar un punto para moverlo.';
  $('mapa-panel').style.cursor = v ? 'crosshair' : '';
}
$('btn-punto').onclick = () => alternarModoPunto();

/* ---------- Parcelas ---------- */
$('btn-catastro').onclick = async () => {
  const b = $('btn-catastro'); b.disabled = true;
  let ok = 0;
  for (const [pol, par] of PARCELAS_COTO.lista) {
    try {
      const p = await descargarParcela(pol, par);
      const { error } = await sb.from('parcelas').upsert(p);
      if (error) throw error;
      ok++; log(`✓ ${p.nombre} · ${fmtHa(p.ha)} ha`, 'ok');
    } catch (e) {
      log(`✗ Pol. ${pol} Parc. ${par}: ${e instanceof TypeError ? 'no se pudo conectar con el Catastro' : e.message}`, 'mal');
    }
  }
  log(`Cargadas ${ok} de ${PARCELAS_COTO.lista.length} parcelas.`, ok === PARCELAS_COTO.lista.length ? 'ok' : 'mal');
  b.disabled = false;
  recargarCoto(true);
};

$('btn-archivo').onclick = () => $('archivo').click();
$('archivo').onchange = async () => {
  const f = $('archivo').files[0]; $('archivo').value = '';
  if (!f) return;
  try {
    const lista = parcelasDeArchivo(JSON.parse(await f.text()));
    if (!lista.length) throw new Error('El archivo no tiene parcelas.');
    const { error } = await sb.from('parcelas').upsert(lista);
    if (error) throw error;
    log(`✓ ${lista.length} parcelas importadas de ${f.name}`, 'ok');
    recargarCoto(true);
  } catch (e) { log('✗ ' + e.message, 'mal'); }
};

/* ---------- Socios ---------- */
const LETRAS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const nuevoCodigo = () => Array.from(crypto.getRandomValues(new Uint32Array(6)), n => LETRAS[n % LETRAS.length]).join('');
const urlApp = () => new URL('app.html', location.href).href;

async function recargarSocios() {
  const { data, error } = await sb.from('socios').select('*').order('creado');
  if (error) return fallo(error, 'cargar los socios');
  socios = data;
  $('n-socios').textContent = socios.length || '';
  $('lista-socios').innerHTML = socios.map(s => `
    <div class="item"><div><b>${esc(s.nombre)}</b>
      <div class="sub">${esc(s.telefono || 'sin teléfono')} · <span class="codigo">${esc(s.codigo)}</span>
      · ${s.user_id ? '<span class="ok">✓ dentro de la app</span>' : 'pendiente de entrar'}</div></div>
      <div class="acc">
        <button class="mini" data-whatsapp="${s.id}" ${s.telefono ? '' : 'disabled'}>WhatsApp</button>
        <button class="mini claro" data-codigo="${s.id}">Nuevo código</button>
        <button class="mini peligro" style="margin:0" data-borrar-socio="${s.id}">✕</button>
      </div></div>`).join('') || '<p class="ayuda">Aún no hay socios.</p>';
}

$('btn-socio').onclick = async () => {
  const nombre = $('socio-nombre').value.trim(), telefono = $('socio-tel').value.replace(/\s/g, '');
  if (!nombre) return alert('Escribe el nombre del socio.');
  const { error } = await sb.from('socios').insert({ nombre, telefono: telefono || null, codigo: nuevoCodigo() });
  if (error) return fallo(error, 'añadir el socio');
  $('socio-nombre').value = ''; $('socio-tel').value = '';
  recargarSocios();
};

$('lista-socios').addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  const s = socios.find(x => x.id === (b.dataset.whatsapp || b.dataset.codigo || b.dataset.borrarSocio));
  if (!s) return;
  if (b.dataset.whatsapp) {
    let tel = s.telefono.replace(/\D/g, ''); if (tel.length === 9) tel = '34' + tel;
    const txt = `Hola ${s.nombre.split(' ')[0]}, ya puedes usar Cotea, la app del Coto Juan Cano.\n\n` +
      `1. Abre este enlace en el móvil: ${urlApp()}\n2. Mete tu código: ${s.codigo}\n` +
      `3. Para tenerla como una app: en Android, menú ⋮ > «Añadir a pantalla de inicio». En iPhone, desde Safari, botón Compartir > «Añadir a pantalla de inicio».`;
    window.open(`https://wa.me/${tel}?text=${encodeURIComponent(txt)}`, '_blank');
  }
  if (b.dataset.codigo && confirm(`¿Dar un código nuevo a ${s.nombre}? Su móvil tendrá que volver a entrar.`)) {
    const { error } = await sb.from('socios').update({ codigo: nuevoCodigo(), user_id: null }).eq('id', s.id);
    if (error) return fallo(error, 'cambiar el código');
    recargarSocios();
  }
  if (b.dataset.borrarSocio && confirm(`¿Borrar a ${s.nombre} y su acceso? No se puede deshacer.`)) {
    const { error } = await sb.from('socios').delete().eq('id', s.id);
    if (error) return fallo(error, 'borrar el socio');
    recargarSocios();
  }
});

/* ---------- En el campo ahora ---------- */
let capaCampo = null;
async function refrescarCampo() {
  try {
    const lista = await leerCompaneros();
    capaCampo = pintarCompaneros(map, capaCampo, lista, { incluirmeYo: true });
    $('n-campo').textContent = lista.length ? lista.length : '';
    $('lista-campo').innerHTML = lista.length ? lista.map(c => `<div class="item"><div>
      <span style="display:inline-block;width:14px;height:14px;border-radius:50%;background:${c.color};vertical-align:middle"></span>
      <b>${esc(c.nombre)}</b><div class="sub">${haceCuanto(c.actualizado)}</div></div>
      <div class="acc"><button class="mini claro" data-ver-socio="${c.lat},${c.lng}">Ver</button></div></div>`).join('')
      : '<p class="ayuda">Nadie está compartiendo su posición ahora mismo.</p>';
  } catch (e) { console.error(e); }
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-ver-socio]'); if (!b) return;
  const [la, ln] = b.dataset.verSocio.split(',').map(Number); map.setView([la, ln], 17);
});

document.addEventListener('keydown', e => { if (e.key === 'Escape' && modoPunto) alternarModoPunto(false); });

inicio().catch(e => { console.error(e); verAcceso('No se pudo conectar con la base de datos.'); });

/* =========================================================
   Fase 2 · Temporada, especies y calendario
   ========================================================= */
let tmpG = null;
const ORDEN_DIAS = [1, 2, 3, 4, 5, 6, 0];

async function recargarTemporada() {
  try { tmpG = await cargarTemporada(); } catch (e) { return fallo(e, 'cargar la temporada'); }
  pintarTemporada(); pintarEspecies(); pintarEventos();
}

function pintarTemporada() {
  const t = tmpG.temporada;
  $('t-nombre').value = t.nombre || ''; $('t-inicio').value = t.inicio || ''; $('t-fin').value = t.fin || '';
  $('t-aviso').value = t.aviso || '';
  $('t-dias').innerHTML = ORDEN_DIAS.map(d => `<label class="chip"><input type="checkbox" data-dia="${d}"${(t.dias_semana || []).includes(d) ? ' checked' : ''}> ${DIAS_SEMANA[d].slice(0, 3)}</label>`).join('');
  pintarFestivos();
}
function pintarFestivos() {
  const f = [...(tmpG.temporada.festivos || [])].sort();
  $('t-festivos').innerHTML = f.map(d => `<span class="chip">${esc(fechaCorta(d))} <button type="button" class="icon" data-quitar-festivo="${d}" aria-label="Quitar festivo">✕</button></span>`).join('') || '<span class="ayuda">Sin festivos.</span>';
}
$('t-festivos').addEventListener('click', e => {
  const b = e.target.closest('[data-quitar-festivo]'); if (!b) return;
  tmpG.temporada.festivos = (tmpG.temporada.festivos || []).filter(d => d !== b.dataset.quitarFestivo); pintarFestivos();
});
$('t-add-festivo').onclick = () => {
  const v = $('t-festivo').value; if (!v) return;
  const f = new Set(tmpG.temporada.festivos || []); f.add(v); tmpG.temporada.festivos = [...f]; $('t-festivo').value = ''; pintarFestivos();
};
$('t-guardar').onclick = async () => {
  const dias = [...document.querySelectorAll('#t-dias input:checked')].map(i => +i.dataset.dia);
  const fila = { id: 1, nombre: $('t-nombre').value.trim() || 'Temporada', inicio: $('t-inicio').value || null, fin: $('t-fin').value || null,
    dias_semana: dias, festivos: tmpG.temporada.festivos || [], aviso: $('t-aviso').value.trim() || null };
  const { error } = await sb.from('temporada').upsert(fila);
  if (error) return fallo(error, 'guardar la temporada');
  avisoOk('t-ok'); recargarTemporada();
};

function pintarEspecies() {
  $('lista-especies').innerHTML = tmpG.especies.map(e => `
    <div class="esp" data-id="${e.id}">
      <div class="esp-cab"><label><input type="checkbox" data-k="activa"${e.activa ? ' checked' : ''}> <span style="font-size:20px">${esc(e.icono)}</span> <b>${esc(e.nombre)}</b></label>
        <button class="mini peligro" style="margin:0" data-borrar-especie="${e.id}">✕</button></div>
      <div class="fila"><div><label>Desde</label><input type="date" data-k="desde" value="${e.desde || ''}"></div><div><label>Hasta</label><input type="date" data-k="hasta" value="${e.hasta || ''}"></div></div>
      <div class="fila"><div><label>Cupo por día</label><input type="number" min="0" data-k="cupo_jornada" value="${e.cupo_jornada ?? ''}"></div><div><label>Cupo temporada</label><input type="number" min="0" data-k="cupo_temporada" value="${e.cupo_temporada ?? ''}"></div></div>
      <label>Notas (modalidad, sexo…)</label><input data-k="notas" value="${esc(e.notas || '')}">
      <div class="botones"><button class="mini" data-guardar-especie="${e.id}">Guardar</button><span class="ok" data-ok="${e.id}" hidden>✓ Guardado</span></div>
    </div>`).join('') || '<p class="ayuda">Sin especies.</p>';
}
$('lista-especies').addEventListener('click', async e => {
  const g = e.target.closest('[data-guardar-especie]'), b = e.target.closest('[data-borrar-especie]');
  if (g) {
    const row = g.closest('.esp'), v = k => row.querySelector(`[data-k="${k}"]`);
    const num = k => (v(k).value === '' ? null : +v(k).value);
    const { error } = await sb.from('especies').update({ activa: v('activa').checked, desde: v('desde').value || null, hasta: v('hasta').value || null,
      cupo_jornada: num('cupo_jornada'), cupo_temporada: num('cupo_temporada'), notas: v('notas').value.trim() || null }).eq('id', row.dataset.id);
    if (error) return fallo(error, 'guardar la especie');
    const ok = row.querySelector('[data-ok]'); ok.hidden = false; setTimeout(() => { ok.hidden = true; }, 2000);
    tmpG = await cargarTemporada();
  }
  if (b && confirm('¿Quitar esta especie del coto?')) {
    const { error } = await sb.from('especies').delete().eq('id', b.dataset.borrarEspecie);
    if (error) return fallo(error, 'quitar la especie');
    recargarTemporada();
  }
});
$('esp-add').onclick = async () => {
  const nombre = $('esp-nombre').value.trim(); if (!nombre) return alert('Escribe el nombre de la especie.');
  const { error } = await sb.from('especies').insert({ nombre, icono: $('esp-icono').value.trim() || '🎯', orden: tmpG.especies.length + 1 });
  if (error) return fallo(error, 'añadir la especie');
  $('esp-nombre').value = ''; $('esp-icono').value = ''; recargarTemporada();
};

function pintarEventos() {
  const hoy = isoLocal(new Date());
  const ev = tmpG.eventos.filter(e => e.fecha >= hoy);
  $('lista-eventos').innerHTML = ev.map(e => `<div class="item"><div>${TIPOS_EVENTO[e.tipo]?.icono || '📌'} <b>${esc(fechaCorta(e.fecha))}</b> · ${esc(e.titulo)}${e.notas ? `<div class="sub">${esc(e.notas)}</div>` : ''}</div>
    <div class="acc"><button class="mini peligro" style="margin:0" data-borrar-evento="${e.id}">✕</button></div></div>`).join('') || '<p class="ayuda">No hay eventos próximos.</p>';
}
$('ev-tipo').innerHTML = Object.entries(TIPOS_EVENTO).map(([k, t]) => `<option value="${k}">${t.icono} ${t.nombre}</option>`).join('');
$('ev-add').onclick = async () => {
  const fecha = $('ev-fecha').value, titulo = $('ev-titulo').value.trim();
  if (!fecha || !titulo) return alert('Pon la fecha y el título del evento.');
  const { error } = await sb.from('eventos').insert({ fecha, tipo: $('ev-tipo').value, titulo, notas: $('ev-notas').value.trim() || null });
  if (error) return fallo(error, 'añadir el evento');
  $('ev-titulo').value = ''; $('ev-notas').value = ''; recargarTemporada();
};
$('lista-eventos').addEventListener('click', async e => {
  const b = e.target.closest('[data-borrar-evento]'); if (!b || !confirm('¿Borrar este evento?')) return;
  const { error } = await sb.from('eventos').delete().eq('id', b.dataset.borrarEvento);
  if (error) return fallo(error, 'borrar el evento');
  recargarTemporada();
});
function avisoOk(id) { const o = $(id); o.hidden = false; setTimeout(() => { o.hidden = true; }, 2000); }

/* =========================================================
   💧 Bebederos: control de llenado, ruta del día y pegatinas
   ========================================================= */
const nombreSocio = id => (id ? ((socios.find(s => s.id === id) || {}).nombre || 'un socio') : 'el gestor');
const bebederos = () => datos.puntos.filter(p => p.tipo === 'bebedero' && p.estado !== 'pendiente');

function infoBebederoPanel(pt) {
  const e = estadoBebedero(pt, revisiones);
  return {
    icono: iconoBebedero(pt.numero, e.color),
    html: `<div class="beb-estado"><span class="beb-punto" style="background:${COLOR_LLENADO[e.color]}"></span>${esc(e.texto)}</div>` +
      (e.ultima ? `<div class="beb-sub">${ESTADOS_LLENADO[e.ultima.estado].nombre} ${haceTexto(e.ultima.fecha)} · ${esc(nombreSocio(e.ultima.socio_id))}` +
        `${e.ultima.distancia_m > 100 ? ` · ⚠️ apuntado a ${e.ultima.distancia_m} m` : ''}</div>` : '')
  };
}

function pintarBebederos() {
  const lista = bebederos().map(p => ({ ...p, e: estadoBebedero(p, revisiones) }));
  const cuenta = c => lista.filter(b => b.e.color === c).length;
  $('n-beb').textContent = lista.length || '';
  $('beb-resumen').innerHTML = lista.length
    ? [['rojo', 'vacíos o casi'], ['ambar', 'les toca pronto'], ['verde', 'bien'], ['gris', 'sin revisar']]
        .map(([c, t]) => `<span class="chip"><span class="beb-punto" style="background:${COLOR_LLENADO[c]}"></span><b>${cuenta(c)}</b> ${t}</span>`).join('')
    : '<span class="ayuda">Aún no hay bebederos.</span>';

  // Ruta de hoy: vacíos y los que les toca pronto, ordenados por cercanía desde la casa
  const casa = datos.puntos.find(p => p.tipo === 'casa');
  const urgentes = lista.filter(b => b.e.color === 'rojo' || b.e.color === 'ambar');
  const inicioRuta = casa ? [casa.lat, casa.lng] : (urgentes[0] ? [urgentes[0].lat, urgentes[0].lng] : null);
  rutaHoy = urgentes.length ? ordenarRuta(urgentes, inicioRuta) : { ruta: [], km: 0 };
  $('beb-ruta').innerHTML = rutaHoy.ruta.length
    ? `<p class="ayuda" style="margin:4px 0">${rutaHoy.ruta.length} ${rutaHoy.ruta.length === 1 ? 'bebedero' : 'bebederos'} · ≈ ${rutaHoy.km.toLocaleString('es-ES', { maximumFractionDigits: 1 })} km en línea recta${casa ? ' desde la casa' : ''}</p>` +
      rutaHoy.ruta.map((b, i) => `<div class="item"><div><b>${i + 1}.</b> <span class="beb-punto" style="background:${COLOR_LLENADO[b.e.color]}"></span> <b>Nº ${b.numero ?? '–'}</b> ${esc(b.nombre)}
        <div class="sub">${esc(b.e.texto)}</div></div><div class="acc"><button class="mini claro" data-ver-punto="${b.id}">Ver</button></div></div>`).join('')
    : '<p class="ayuda">Hoy no hay ningún bebedero que rellenar.</p>';
  $('beb-ver-ruta').disabled = !rutaHoy.ruta.length;

  // Todos los bebederos por número
  $('beb-lista').innerHTML = lista.sort((a, b) => (a.numero ?? 1e9) - (b.numero ?? 1e9)).map(b => {
    const u = b.e.ultima;
    return `<div class="item"><div><span class="beb-punto" style="background:${COLOR_LLENADO[b.e.color]}"></span> <b>Nº ${b.numero ?? '–'}</b> ${esc(b.nombre)}
      <div class="sub">${esc(b.e.texto)}${u ? ` · ${ESTADOS_LLENADO[u.estado].nombre.toLowerCase()} ${haceTexto(u.fecha)} (${esc(nombreSocio(u.socio_id))})` : ''}` +
      `${u && u.distancia_m > 100 ? ` · ⚠️ a ${u.distancia_m} m` : ''}</div>
      <div class="sub">${b.e.dur.propia ? `Aguanta ≈ ${diasTexto(b.e.dur.dias)}` : `Sin datos aún (calculo ${DIAS_POR_DEFECTO} días)`} · ${b.e.revs.length} ${b.e.revs.length === 1 ? 'revisión' : 'revisiones'}</div></div>
      <div class="acc"><button class="mini claro" data-ver-punto="${b.id}">Ver</button></div></div>`;
  }).join('');
}

let rutaHoy = { ruta: [], km: 0 }, capaRuta = null;
$('beb-ver-ruta').onclick = () => {
  if (capaRuta) { map.removeLayer(capaRuta); capaRuta = null; $('beb-ver-ruta').textContent = 'Ver la ruta en el mapa'; return; }
  const casa = datos.puntos.find(p => p.tipo === 'casa');
  const pts = (casa ? [[casa.lat, casa.lng]] : []).concat(rutaHoy.ruta.map(b => [b.lat, b.lng]));
  capaRuta = L.featureGroup([L.polyline(pts, { color: '#1F6FEB', weight: 4, dashArray: '8 8' })]);
  rutaHoy.ruta.forEach((b, i) => L.marker([b.lat, b.lng], { icon: L.divIcon({ className: 'ruta-n', html: `${i + 1}`, iconSize: [24, 24], iconAnchor: [40, 12] }), interactive: false }).addTo(capaRuta));
  capaRuta.addTo(map); map.fitBounds(capaRuta.getBounds(), { padding: [40, 40] });
  $('beb-ver-ruta').textContent = 'Quitar la ruta del mapa';
};

/* ---------- 🏷️ Pegatinas QR para imprimir ---------- */
$('beb-pegatinas').onclick = async () => {
  const lista = bebederos().filter(b => b.numero).sort((a, b) => a.numero - b.numero);
  const extra = Math.max(0, Math.min(500, parseInt($('beb-extra').value, 10) || 0));
  const max = datos.puntos.reduce((m, p) => Math.max(m, p.numero || 0), 0);
  const etiquetas = lista.map(b => ({ n: b.numero, nombre: b.nombre }))
    .concat(Array.from({ length: extra }, (_, i) => ({ n: max + 1 + i, nombre: '' })));
  if (!etiquetas.length) return alert('No hay bebederos con número. Añade bebederos o pon cuántas pegatinas nuevas quieres.');
  const qrSvg = n => { const q = qrcode(0, 'M'); q.addData(urlPegatina(n)); q.make(); return q.createSvgTag({ cellSize: 4, margin: 0, scalable: true }); };
  const w = window.open('', '_blank');
  if (!w) return alert('El navegador ha bloqueado la ventana. Permite las ventanas emergentes para este sitio.');
  // el icono va dentro de la página, para que salga seguro al imprimir
  let icono = '';
  try {
    const blob = await (await fetch('icono-cotea-192.png')).blob();
    icono = await new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => res(''); r.readAsDataURL(blob); });
  } catch (e) { icono = ''; }
  const coto = esc(CONFIG.nombreCoto);
  const html = `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>Pegatinas de bebederos · ${coto}</title><style>
    @page{size:A4;margin:10mm} *{box-sizing:border-box} body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#16201A}
    .barra{padding:12px;background:#F3F1EA;display:flex;gap:12px;align-items:center;font-size:15px} .barra button{font-size:16px;padding:8px 16px}
    .hoja{display:grid;grid-template-columns:repeat(2,90mm);grid-auto-rows:52mm;gap:4mm 6mm;justify-content:center;padding:6mm 0}
    .et{border:1px dashed #999;border-radius:4mm;padding:3mm;display:grid;grid-template-columns:42mm 1fr;gap:3mm;align-items:center;break-inside:avoid}
    .et svg{width:42mm;height:42mm;display:block} .der{display:flex;flex-direction:column;gap:1.5mm;min-width:0}
    .marca{display:flex;align-items:center;gap:1.5mm;font-weight:800;font-size:11pt;color:#1E6B30} .marca img{width:7mm;height:7mm;border-radius:1.5mm}
    .num{font-size:30pt;font-weight:900;line-height:1} .tipo{font-size:9pt;font-weight:700;letter-spacing:.5px;text-transform:uppercase;color:#56625A}
    .coto{font-size:9pt;font-weight:700} .nom{font-size:8pt;color:#56625A;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    @media print{.barra{display:none}}
  </style></head><body><div class="barra"><button onclick="print()">🖨️ Imprimir</button>
    <span>${etiquetas.length} pegatinas · 10 por hoja A4. Mejor en vinilo de exterior plastificado; para probar, papel adhesivo y celo ancho por encima.</span></div>
    <div class="hoja">${etiquetas.map(e => `<div class="et">${qrSvg(e.n)}<div class="der"><div class="marca">${icono ? `<img src="${icono}" alt="">` : ''}COTEA</div>
      <div class="tipo">Bebedero</div><div class="num">Nº ${e.n}</div><div class="coto">${coto}</div><div class="nom">${esc(e.nombre)}</div></div></div>`).join('')}</div></body></html>`;
  w.document.open(); w.document.write(html); w.document.close();
};

/* ---------- 💾 Copia de seguridad ---------- */
$('btn-copia').onclick = async () => {
  const b = $('btn-copia'); b.disabled = true; b.textContent = 'Preparando…';
  try {
    const tablas = ['parcelas', 'zonas', 'puntos', 'socios', 'gestores', 'temporada', 'especies', 'eventos', 'revisiones'];
    const copia = { fecha: new Date().toISOString(), coto: CONFIG.nombreCoto };
    for (const t of tablas) {
      const { data, error } = await sb.from(t).select('*');
      if (error) { if (t === 'revisiones') { copia[t] = []; continue; } throw error; }
      copia[t] = data;
    }
    const blob = new Blob([JSON.stringify(copia, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `copia-cotea-${isoLocal(new Date())}.json`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  } catch (e) { fallo(e, 'hacer la copia de seguridad'); }
  finally { b.disabled = false; b.textContent = '💾 Descargar copia de seguridad'; }
};
