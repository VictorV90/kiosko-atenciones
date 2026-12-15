/**
 * panel.js — Funciones del servidor para el panel del coordinador y de la jefatura.
 * Archivo aparte de main.js: usa obtenerConexion() (db.js) y normalizarRut() (main.js).
 *
 * Acceso: el correo de la cuenta Google que abre el panel debe estar en la tabla usuario.
 *   COORDINADOR   → lista de espera, ficha, iniciar y cerrar atención, Mis seguimientos.
 *   JEFATURA      → solo lectura: resumen semanal y seguimientos vencidos.
 *   ADMINISTRADOR → todo lo anterior.
 * Para que Session.getActiveUser() entregue el correo, el panel se publica en una
 * implementación aparte con «Ejecutar como: usuario que accede» (ver README).
 */

const ZONA = 'America/Santiago';

/* ---------- Acceso por rol (PS-01) ---------- */

function obtenerUsuarioPanel_() {
  const correo = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  if (!correo) return null;
  const conn = obtenerConexion();
  try {
    const st = conn.prepareStatement('SELECT correo, nombre, rol FROM usuario WHERE LOWER(correo) = ?');
    st.setString(1, correo);
    const rs = st.executeQuery();
    const u = rs.next() ? { correo: rs.getString('correo'), nombre: rs.getString('nombre'), rol: rs.getString('rol') } : null;
    rs.close(); st.close();
    return u;
  } finally {
    conn.close();
  }
}

function exigirRol_(rolesPermitidos) {
  const u = obtenerUsuarioPanel_();
  if (!u || rolesPermitidos.indexOf(u.rol) === -1) {
    const correo = Session.getActiveUser().getEmail() || 'sin correo';
    registrarRechazoPanel_(correo, rolesPermitidos.join('/'));
    throw new Error('Acceso no autorizado');
  }
  return u;
}

function registrarRechazoPanel_(correo, rolPedido) {
  try {
    const conn = obtenerConexion();
    try {
      const st = conn.prepareStatement(
        "INSERT INTO registro_bitacora (accion, actor, campo, valor_nuevo) VALUES ('RECHAZO_PANEL', NULL, 'acceso_panel', ?)"
      );
      st.setString(1, 'Intento de ' + correo + ' (requiere ' + rolPedido + ')');
      st.executeUpdate(); st.close();
    } finally {
      conn.close();
    }
  } catch (e) {
    Logger.log('No se pudo registrar el rechazo del panel: ' + e.message);
  }
}

/** Primera llamada del panel: dice quién es y qué puede ver. */
function iniciarPanel() {
  const u = obtenerUsuarioPanel_();
  if (!u) {
    registrarRechazoPanel_(Session.getActiveUser().getEmail() || 'sin correo', 'cualquier rol');
    return { ok: false, mensaje: 'Acceso no autorizado' };
  }
  return { ok: true, usuario: u };
}

/* ---------- Coordinador ---------- */

/** Lista de espera y en atención del día, con alerta pendiente si existe. */
function listarAtencionesHoy() {
  exigirRol_(['COORDINADOR', 'ADMINISTRADOR']);
  const hoy = Utilities.formatDate(new Date(), ZONA, 'yyyy-MM-dd');
  const conn = obtenerConexion();
  try {
    const st = conn.prepareStatement(
      "SELECT a.folio, a.rut, t.nombre AS tema, a.hora_llegada, a.estado, a.coordinador, " +
      "       al.cantidad_visitas, al.estado AS estado_alerta " +
      "FROM atencion a JOIN tema t ON t.codigo = a.tema " +
      "LEFT JOIN alerta al ON al.folio_atencion = a.folio " +
      "WHERE a.fecha = ? AND a.estado IN ('ESPERANDO','EN_ATENCION') " +
      "ORDER BY a.hora_llegada ASC"
    );
    st.setString(1, hoy);
    const rs = st.executeQuery();
    const lista = [];
    while (rs.next()) {
      lista.push({
        folio: rs.getString('folio'),
        rut: rs.getString('rut'),
        tema: rs.getString('tema'),
        horaLlegada: String(rs.getString('hora_llegada')).slice(0, 5),
        estado: rs.getString('estado'),
        coordinador: rs.getString('coordinador'),
        alerta: rs.getString('estado_alerta') === 'PENDIENTE' ? rs.getInt('cantidad_visitas') : 0
      });
    }
    rs.close(); st.close();
    return lista;
  } finally {
    conn.close();
  }
}

/** Ficha: datos de la atención e historial completo del RUT. */
function obtenerFicha(folio) {
  exigirRol_(['COORDINADOR', 'ADMINISTRADOR']);
  const conn = obtenerConexion();
  try {
    const st = conn.prepareStatement(
      "SELECT a.folio, a.rut, t.nombre AS tema, a.fecha, a.hora_llegada, a.estado, " +
      "       al.cantidad_visitas, al.estado AS estado_alerta " +
      "FROM atencion a JOIN tema t ON t.codigo = a.tema " +
      "LEFT JOIN alerta al ON al.folio_atencion = a.folio WHERE a.folio = ?"
    );
    st.setString(1, folio);
    const rs = st.executeQuery();
    if (!rs.next()) { rs.close(); st.close(); return { ok: false, mensaje: 'Atención no encontrada.' }; }
    const ficha = {
      folio: rs.getString('folio'), rut: rs.getString('rut'), tema: rs.getString('tema'),
      fecha: rs.getString('fecha'), horaLlegada: String(rs.getString('hora_llegada')).slice(0, 5),
      estado: rs.getString('estado'),
      alerta: rs.getString('estado_alerta') === 'PENDIENTE' ? rs.getInt('cantidad_visitas') : 0
    };
    rs.close(); st.close();

    const sh = conn.prepareStatement(
      "SELECT a.folio, a.fecha, t.nombre AS tema, a.estado, a.comentario, a.coordinador, " +
      "       a.fecha_seguimiento, a.seguimiento_cumplido " +
      "FROM atencion a JOIN tema t ON t.codigo = a.tema " +
      "WHERE a.rut = ? AND a.folio <> ? ORDER BY a.fecha DESC, a.hora_llegada DESC LIMIT 20"
    );
    sh.setString(1, ficha.rut); sh.setString(2, folio);
    const rh = sh.executeQuery();
    ficha.historial = [];
    while (rh.next()) {
      ficha.historial.push({
        folio: rh.getString('folio'), fecha: rh.getString('fecha'), tema: rh.getString('tema'),
        estado: rh.getString('estado'), comentario: rh.getString('comentario') || '',
        coordinador: rh.getString('coordinador') || '',
        seguimiento: rh.getString('fecha_seguimiento') || '', cumplido: rh.getBoolean('seguimiento_cumplido')
      });
    }
    rh.close(); sh.close();
    ficha.ok = true;
    return ficha;
  } finally {
    conn.close();
  }
}

/** Pasa la atención de ESPERANDO a EN_ATENCION (solo si nadie la tomó antes). */
function iniciarAtencionPanel(folio) {
  const u = exigirRol_(['COORDINADOR', 'ADMINISTRADOR']);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { ok: false, mensaje: 'El sistema está ocupado. Intenta de nuevo.' };
  try {
    const conn = obtenerConexion();
    try {
      const hora = Utilities.formatDate(new Date(), ZONA, 'HH:mm:ss');
      const st = conn.prepareStatement(
        "UPDATE atencion SET estado = 'EN_ATENCION', coordinador = ?, hora_inicio = ? " +
        "WHERE folio = ? AND estado = 'ESPERANDO'"
      );
      st.setString(1, u.correo); st.setString(2, hora); st.setString(3, folio);
      const filas = st.executeUpdate(); st.close();
      if (filas === 0) return { ok: false, mensaje: 'Otro coordinador ya tomó esta atención.' };
      bitacoraPanel_(conn, u.correo, 'INICIAR_ATENCION', folio, 'estado', 'ESPERANDO', 'EN_ATENCION');
      return { ok: true };
    } finally {
      conn.close();
    }
  } finally {
    lock.releaseLock();
  }
}

/** Cierra con comentario (obligatorio), seguimiento (opcional) y satisfacción. */
function cerrarAtencionPanel(datos) {
  const u = exigirRol_(['COORDINADOR', 'ADMINISTRADOR']);
  const comentario = String(datos.comentario || '').trim();
  if (comentario.length < 5) return { ok: false, mensaje: 'Escribe un comentario de cierre.' };
  const seguimiento = datos.fechaSeguimiento ? String(datos.fechaSeguimiento) : null;
  const hoy = Utilities.formatDate(new Date(), ZONA, 'yyyy-MM-dd');
  if (seguimiento && seguimiento < hoy) return { ok: false, mensaje: 'El seguimiento no puede quedar en una fecha pasada.' };

  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return { ok: false, mensaje: 'El sistema está ocupado. Intenta de nuevo.' };
  try {
    const conn = obtenerConexion();
    try {
      const hora = Utilities.formatDate(new Date(), ZONA, 'HH:mm:ss');
      const st = conn.prepareStatement(
        "UPDATE atencion SET estado = 'CERRADA', hora_cierre = ?, comentario = ?, fecha_seguimiento = ?, " +
        "satisfecho = ?, coordinador = COALESCE(coordinador, ?) WHERE folio = ? AND estado = 'EN_ATENCION'"
      );
      st.setString(1, hora); st.setString(2, comentario);
      if (seguimiento) st.setString(3, seguimiento); else st.setNull(3, 91);
      if (datos.satisfecho === true || datos.satisfecho === false) st.setBoolean(4, datos.satisfecho); else st.setNull(4, 16);
      st.setString(5, u.correo); st.setString(6, datos.folio);
      const filas = st.executeUpdate(); st.close();
      if (filas === 0) return { ok: false, mensaje: 'La atención no está en curso o ya fue cerrada.' };

      bitacoraPanel_(conn, u.correo, 'CERRAR_ATENCION', datos.folio, 'estado', 'EN_ATENCION', 'CERRADA');
      if (seguimiento) bitacoraPanel_(conn, u.correo, 'AGENDAR_SEGUIMIENTO', datos.folio, 'fecha_seguimiento', null, seguimiento);

      const sa = conn.prepareStatement(
        "UPDATE alerta SET estado = 'REVISADA', revisada_por = ? WHERE folio_atencion = ? AND estado = 'PENDIENTE'"
      );
      sa.setString(1, u.correo); sa.setString(2, datos.folio);
      if (sa.executeUpdate() > 0) bitacoraPanel_(conn, u.correo, 'REVISAR_ALERTA', datos.folio, 'alerta', 'PENDIENTE', 'REVISADA');
      sa.close();
      return { ok: true };
    } finally {
      conn.close();
    }
  } finally {
    lock.releaseLock();
  }
}

/** Mis seguimientos: pendientes del coordinador, marcando los vencidos. */
function listarMisSeguimientos() {
  const u = exigirRol_(['COORDINADOR', 'ADMINISTRADOR']);
  const hoy = Utilities.formatDate(new Date(), ZONA, 'yyyy-MM-dd');
  const conn = obtenerConexion();
  try {
    const st = conn.prepareStatement(
      "SELECT a.folio, a.rut, t.nombre AS tema, a.fecha_seguimiento, a.comentario " +
      "FROM atencion a JOIN tema t ON t.codigo = a.tema " +
      "WHERE a.coordinador = ? AND a.fecha_seguimiento IS NOT NULL AND a.seguimiento_cumplido = FALSE " +
      "ORDER BY a.fecha_seguimiento ASC"
    );
    st.setString(1, u.correo);
    const rs = st.executeQuery();
    const lista = [];
    while (rs.next()) {
      const f = rs.getString('fecha_seguimiento');
      lista.push({ folio: rs.getString('folio'), rut: rs.getString('rut'), tema: rs.getString('tema'),
                   fecha: f, comentario: rs.getString('comentario') || '', vencido: f < hoy });
    }
    rs.close(); st.close();
    return lista;
  } finally {
    conn.close();
  }
}

function marcarSeguimientoCumplido(folio) {
  const u = exigirRol_(['COORDINADOR', 'ADMINISTRADOR']);
  const conn = obtenerConexion();
  try {
    const st = conn.prepareStatement(
      "UPDATE atencion SET seguimiento_cumplido = TRUE WHERE folio = ? AND coordinador = ? AND seguimiento_cumplido = FALSE"
    );
    st.setString(1, folio); st.setString(2, u.correo);
    const filas = st.executeUpdate(); st.close();
    if (filas === 0) return { ok: false, mensaje: 'No se encontró el seguimiento.' };
    bitacoraPanel_(conn, u.correo, 'MARCAR_CUMPLIDO', folio, 'seguimiento_cumplido', 'false', 'true');
    return { ok: true };
  } finally {
    conn.close();
  }
}

/* ---------- Jefatura (solo lectura) ---------- */

function obtenerResumenSemanal() {
  exigirRol_(['JEFATURA', 'ADMINISTRADOR']);
  const hoy = Utilities.formatDate(new Date(), ZONA, 'yyyy-MM-dd');
  const conn = obtenerConexion();
  try {
    const r = { porTema: [], total: 0, alertas: 0, satisfechos: 0, conRespuesta: 0, esperaPromedioMin: null, vencidos: [] };

    const s1 = conn.prepareStatement(
      "SELECT t.nombre AS tema, COUNT(*) AS n FROM atencion a JOIN tema t ON t.codigo = a.tema " +
      "WHERE a.fecha >= DATE_SUB(?, INTERVAL 6 DAY) GROUP BY t.nombre ORDER BY n DESC"
    );
    s1.setString(1, hoy);
    const q1 = s1.executeQuery();
    while (q1.next()) { r.porTema.push({ tema: q1.getString('tema'), n: q1.getInt('n') }); r.total += q1.getInt('n'); }
    q1.close(); s1.close();

    const s2 = conn.prepareStatement(
      "SELECT (SELECT COUNT(*) FROM alerta WHERE fecha >= DATE_SUB(?, INTERVAL 6 DAY)) AS alertas, " +
      "       SUM(satisfecho = TRUE) AS si, SUM(satisfecho IS NOT NULL) AS resp, " +
      "       AVG(TIME_TO_SEC(TIMEDIFF(hora_inicio, hora_llegada))) / 60 AS espera " +
      "FROM atencion WHERE fecha >= DATE_SUB(?, INTERVAL 6 DAY)"
    );
    s2.setString(1, hoy); s2.setString(2, hoy);
    const q2 = s2.executeQuery();
    if (q2.next()) {
      r.alertas = q2.getInt('alertas'); r.satisfechos = q2.getInt('si'); r.conRespuesta = q2.getInt('resp');
      const e = q2.getString('espera'); r.esperaPromedioMin = e === null ? null : Math.round(parseFloat(e) * 10) / 10;
    }
    q2.close(); s2.close();

    const s3 = conn.prepareStatement(
      "SELECT a.folio, a.rut, t.nombre AS tema, a.fecha_seguimiento, COALESCE(u.nombre, a.coordinador) AS coord " +
      "FROM atencion a JOIN tema t ON t.codigo = a.tema LEFT JOIN usuario u ON u.correo = a.coordinador " +
      "WHERE a.fecha_seguimiento < ? AND a.seguimiento_cumplido = FALSE ORDER BY a.fecha_seguimiento ASC"
    );
    s3.setString(1, hoy);
    const q3 = s3.executeQuery();
    while (q3.next()) r.vencidos.push({ folio: q3.getString('folio'), rut: q3.getString('rut'), tema: q3.getString('tema'),
                                        fecha: q3.getString('fecha_seguimiento'), coordinador: q3.getString('coord') });
    q3.close(); s3.close();
    return r;
  } finally {
    conn.close();
  }
}

/* ---------- Bitácora (solo agregado) ---------- */

function bitacoraPanel_(conn, actor, accion, folio, campo, anterior, nuevo) {
  const st = conn.prepareStatement(
    'INSERT INTO registro_bitacora (actor, accion, folio_atencion, campo, valor_anterior, valor_nuevo) VALUES (?, ?, ?, ?, ?, ?)'
  );
  st.setString(1, actor); st.setString(2, accion); st.setString(3, folio); st.setString(4, campo);
  if (anterior === null) st.setNull(5, 12); else st.setString(5, String(anterior));
  st.setString(6, String(nuevo));
  st.executeUpdate(); st.close();
}

/* ==========================================================================
   PRUEBAS DESDE EL EDITOR (PF-01, PS-01 y consumo)
   ========================================================================== */

/** PF-01: deja una visita previa de 12345678-5 hace 10 días y registra dos llegadas. */
function probarPF01() {
  const conn = obtenerConexion();
  try {
    conn.prepareStatement("INSERT IGNORE INTO persona (rut) VALUES ('12345678-5')").executeUpdate();
    const folio = generarSiguienteFolio(conn);
    const st = conn.prepareStatement(
      "INSERT INTO atencion (folio, rut, tema, fecha, hora_llegada, estado) " +
      "VALUES (?, '12345678-5', 'ACADEMICO', DATE_SUB(CURDATE(), INTERVAL 10 DAY), '10:00:00', 'CERRADA')"
    );
    st.setString(1, folio); st.executeUpdate(); st.close();
  } finally {
    conn.close();
  }
  const clave = PropertiesService.getScriptProperties().getProperty('API_KEY');
  const r1 = registrarAtencion({ apiKey: clave, rut: '12345678-5', tema: 'ACADEMICO' });
  const r2 = registrarAtencion({ apiKey: clave, rut: '20456789-1', tema: 'FINANCIAMIENTO' });
  Logger.log('PF-01 · 12345678-5 → ' + JSON.stringify(r1) + '  (esperado: alertaGenerada = true)');
  Logger.log('PF-01 · 20456789-1 → ' + JSON.stringify(r2) + '  (esperado: alertaGenerada = false)');
}

/** PS-01: abrir el panel con una cuenta que NO está en la tabla usuario debe dar «Acceso no autorizado». */
function probarPS01() {
  Logger.log('Cuenta actual: ' + (Session.getActiveUser().getEmail() || 'sin correo'));
  Logger.log('iniciarPanel → ' + JSON.stringify(iniciarPanel()));
  Logger.log('Para la prueba completa: abrir …/exec?vista=panel con una cuenta no registrada y revisar RECHAZO_PANEL en registro_bitacora.');
}

/** Consumo: mide 20 consultas de la lista (lo que hace el panel cada 15 o 30 s). */
function probarConsumo() {
  const n = 20; let total = 0; let errores = 0;
  for (let i = 0; i < n; i++) {
    const t0 = Date.now();
    try { listarAtencionesHoy(); } catch (e) { errores++; }
    total += Date.now() - t0;
  }
  const prom = Math.round(total / n);
  Logger.log('Duración promedio por consulta: ' + prom + ' ms · errores: ' + errores + ' de ' + n);
  Logger.log('Jornada de 9 h con 1 panel abierto: cada 15 s = 2.160 llamadas al día; cada 30 s = 1.080 llamadas al día.');
}
