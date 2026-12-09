/* =========================================================
   Control de llenado de bebederos (común a app y panel)
   ========================================================= */
const ESTADOS_LLENADO = {
  lleno: { nombre: 'Lleno', icono: '🟢', texto: 'Lo he llenado' },
  medio: { nombre: 'A medias', icono: '🟡', texto: 'Estaba a medias' },
  vacio: { nombre: 'Vacío', icono: '🔴', texto: 'Estaba vacío' }
};
const COLOR_LLENADO = { verde: '#2FB344', ambar: '#F2A900', rojo: '#E5262B', gris: '#9AA19C' };
const DIAS_POR_DEFECTO = 7;          // lo que se supone que dura un bebedero lleno hasta tener datos suyos
const CLAVE_REVISIONES = 'coto-revisiones-v1';
const DIA_MS = 864e5;

async function cargarRevisiones() {
  const desde = new Date(Date.now() - 365 * DIA_MS).toISOString();
  const { data, error } = await sb.from('revisiones').select('id,punto_id,estado,fecha,socio_id,distancia_m')
    .gte('fecha', desde).order('fecha');
  if (error) {
    const copia = leerLocal(CLAVE_REVISIONES);
    if (copia) return copia;
    if (/revisiones/.test(error.message || '')) return [];   // aún no existe la tabla
    throw error;
  }
  guardarLocal(CLAVE_REVISIONES, data);
  return data;
}

/* Cuántos días aguanta lleno este bebedero, según su historia (mediana). */
function duracionEstimada(revs) {
  const muestras = [];
  for (let i = 0; i < revs.length - 1; i++) {
    if (revs[i].estado !== 'lleno') continue;
    const sig = revs[i + 1], dias = (new Date(sig.fecha) - new Date(revs[i].fecha)) / DIA_MS;
    if (dias <= 0.2) continue;
    if (sig.estado === 'vacio') muestras.push(dias);           // se vació en algún momento antes: estimación prudente
    else if (sig.estado === 'medio') muestras.push(dias * 2);  // a medias: aguantaría el doble
  }
  if (!muestras.length) return { dias: DIAS_POR_DEFECTO, propia: false, n: 0 };
  muestras.sort((a, b) => a - b);
  const m = muestras[Math.floor(muestras.length / 2)];
  return { dias: Math.max(1, Math.round(m * 10) / 10), propia: true, n: muestras.length };
}

/* Estado de un bebedero ahora: color, texto corto y previsión */
function estadoBebedero(punto, todas, ahora = new Date()) {
  const revs = todas.filter(r => r.punto_id === punto.id).sort((a, b) => new Date(a.fecha) - new Date(b.fecha));
  const dur = duracionEstimada(revs);
  const ultima = revs[revs.length - 1];
  if (!ultima) return { color: 'gris', texto: 'Sin revisar', urgencia: 1, dur, ultima: null, revs };
  const dias = (ahora - new Date(ultima.fecha)) / DIA_MS;
  let color, texto, restante;
  if (ultima.estado === 'vacio') { color = 'rojo'; texto = 'Vacío'; restante = 0; }
  else {
    restante = (ultima.estado === 'lleno' ? dur.dias : dur.dias / 2) - dias;
    if (restante <= 0) { color = 'rojo'; texto = 'Probablemente vacío'; }
    else if (restante <= Math.max(1.5, dur.dias * 0.35)) { color = 'ambar'; texto = `Le toca pronto (≈${diasTexto(restante)})`; }
    else { color = 'verde'; texto = `Bien (≈${diasTexto(restante)} de agua)`; }
  }
  // urgencia: cuanto más alto, antes hay que ir (vacíos primero, luego los que se acaban antes)
  const urgencia = color === 'rojo' ? 100 + dias : color === 'ambar' ? 50 - restante : (color === 'gris' ? 1 : -restante);
  return { color, texto, urgencia, dias, restante, dur, ultima, revs };
}

function diasTexto(d) {
  if (d < 1) { const h = Math.max(1, Math.round(d * 24)); return h + (h === 1 ? ' hora' : ' horas'); }
  const n = Math.round(d); return n + (n === 1 ? ' día' : ' días');
}
function haceTexto(fecha, ahora = new Date()) {
  const d = (ahora - new Date(fecha)) / DIA_MS;
  if (d < 1 / 24) return 'hace un momento';
  return 'hace ' + diasTexto(d);
}

/* Lee el número de bebedero de lo que haya en una pegatina (URL con #b214, "COTEA B214" o solo "214") */
function numeroDeQR(txt) {
  const s = String(txt || '').trim();
  const m = s.match(/[#?&]b=?(\d{1,5})\b/i) || s.match(/\bB[-\s]?(\d{1,5})\b/i) || s.match(/^(\d{1,5})$/);
  return m ? +m[1] : null;
}
/* Lo que va dentro de cada pegatina: el enlace de la app con el número */
function urlPegatina(numero) { return new URL('app.html', location.href).href.split('#')[0] + '#b' + numero; }

/* Icono del bebedero en el mapa: anillo del color de su estado y su número */
function iconoBebedero(numero, color) {
  const c = COLOR_LLENADO[color] || COLOR_LLENADO.gris;
  return L.divIcon({
    className: 'pin pin-beb', iconSize: [38, 38], iconAnchor: [19, 19],
    html: `<span style="box-shadow:0 0 0 4px ${c}">💧</span>${numero ? `<b class="pin-num" style="background:${c}">${numero}</b>` : ''}`
  });
}

/* Distancia en metros (para avisar si la revisión se hace lejos) */
function metrosEntre(lat1, lng1, lat2, lng2) {
  const R = 6371000, r = Math.PI / 180, dLat = (lat2 - lat1) * r, dLng = (lng2 - lng1) * r;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

/* Ruta: ordena los bebederos por el más cercano cada vez, empezando en «desde» */
function ordenarRuta(lista, desde) {
  const quedan = [...lista], ruta = []; let pos = desde, km = 0;
  while (quedan.length) {
    let mejor = 0, dmin = Infinity;
    quedan.forEach((b, i) => { const d = metrosEntre(pos[0], pos[1], b.lat, b.lng); if (d < dmin) { dmin = d; mejor = i; } });
    const b = quedan.splice(mejor, 1)[0]; km += dmin / 1000; ruta.push(b); pos = [b.lat, b.lng];
  }
  return { ruta, km };
}
