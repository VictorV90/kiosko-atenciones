/**
 * Maneja peticiones HTTP GET:
 * - Sin parámetro "accion": entrega la interfaz HTML (Index o Panel).
 * - Con parámetro "accion": ejecuta consultas de lectura en JSON.
 */
function doGet(e) {
  const p = (e && e.parameter) || {};

  if (!p.accion) {
    if (p.vista === 'panel') {
      return HtmlService.createHtmlOutputFromFile('Panel').setTitle('Panel del coordinador');
    }
    const t = HtmlService.createTemplateFromFile('Index');
    t.clave = p.clave || '';
    return t.evaluate()
      .setTitle('Registro de llegada')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no')
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }

  try {
    switch (p.accion) {
      case 'listarTemas':
        return responderJSON({ ok: true, datos: consultarTemasActivos() });

      default:
        return responderJSON({ ok: false, mensaje: 'Acción GET no reconocida.' });
    }
  } catch (error) {
    return responderJSON({ ok: false, mensaje: error.message });
  }
}

/**
 * Maneja peticiones HTTP POST (registro y actualización de datos).
 */
function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return responderJSON({ ok: false, mensaje: 'Cuerpo de petición vacío.' });
    }

    const cuerpo = JSON.parse(e.postData.contents);
    const accion = cuerpo.accion || '';

    switch (accion) {
      case 'registrarAtencion':
        return responderJSON(registrarAtencion(cuerpo));

      default:
        return responderJSON({ ok: false, mensaje: 'Acción POST no reconocida.' });
    }
  } catch (error) {
    return responderJSON({ ok: false, mensaje: error.message });
  }
}

/**
 * Flujo principal para registrar una visita desde el kiosko (llamable vía google.script.run o POST).
 */
function registrarAtencion(datos) {
  // 1. Validar clave interna y límite de 10 registros/minuto, registrando rechazos en bitácora (RNF-08)
  const controlEntrada = validarClaveYTrafico(datos.apiKey);
  if (!controlEntrada.ok) return controlEntrada;

  // 2. Normalizar y validar RUT con Módulo 11 (RF-01)
  const rutLimpio = normalizarRut(datos.rut);
  if (!rutEsValido(rutLimpio)) {
    return { ok: false, mensaje: 'El RUT ingresado no es válido.' };
  }

  const tema = String(datos.tema || '').trim().toUpperCase();
  if (!tema) {
    return { ok: false, mensaje: 'Debes seleccionar un tema de atención.' };
  }

  // 3. Bloqueo de concurrencia (RNF-03) y filtro antiduplicado de 2 min (RNF-02)
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { ok: false, mensaje: 'El sistema está ocupado. Intenta nuevamente en un momento.' };
  }

  try {
    if (esRegistroDuplicadoReciente(rutLimpio)) {
      return {
        ok: false,
        mensaje: 'Ya registraste una visita hace menos de 2 minutos. Pasa donde tu coordinador.'
      };
    }

    // 4. Operaciones en MySQL (Railway)
    const conn = obtenerConexion();
    try {
      if (!temaEstaActivo(conn, tema)) {
        return { ok: false, mensaje: 'El tema seleccionado no está disponible.' };
      }

      // Registrar persona si es su primera vez (minimización de datos)
      const stmtPersona = conn.prepareStatement('INSERT IGNORE INTO persona (rut) VALUES (?)');
      stmtPersona.setString(1, rutLimpio);
      stmtPersona.executeUpdate();
      stmtPersona.close();

      // Generar siguiente folio (ej: A-0001) y obtener fecha/hora local de Chile
      const nuevoFolio = generarSiguienteFolio(conn);
      const ahora = new Date();
      const fechaChile = Utilities.formatDate(ahora, 'America/Santiago', 'yyyy-MM-dd');
      const horaChile = Utilities.formatDate(ahora, 'America/Santiago', 'HH:mm:ss');

      // Insertar atención con los 6 valores base en estado ESPERANDO
      const sqlAtencion = `
        INSERT INTO atencion (folio, rut, tema, fecha, hora_llegada, estado)
        VALUES (?, ?, ?, ?, ?, 'ESPERANDO')
      `;
      const stmtAtencion = conn.prepareStatement(sqlAtencion);
      stmtAtencion.setString(1, nuevoFolio);
      stmtAtencion.setString(2, rutLimpio);
      stmtAtencion.setString(3, tema);
      stmtAtencion.setString(4, fechaChile);
      stmtAtencion.setString(5, horaChile);
      stmtAtencion.executeUpdate();
      stmtAtencion.close();

      // 5. Evaluar alerta temprana (2+ visitas mismo tema en 30 días) y guardar en Bitácora
      const alertaGenerada = evaluarYCrearAlerta30Dias(conn, nuevoFolio, rutLimpio, tema, fechaChile);
      registrarEnBitacora(conn, 'CREAR_ATENCION', nuevoFolio, 'estado', null, 'ESPERANDO');

      // Guardar marca de tiempo para el filtro antiduplicado de 2 minutos
      guardarMarcaTiempoRut(rutLimpio);

      return {
        ok: true,
        folio: nuevoFolio,
        alertaGenerada: alertaGenerada,
        mensaje: `¡Listo! Quedó registrada tu visita (Folio ${nuevoFolio}). Pasa donde tu coordinador.`
      };
    } finally {
      conn.close();
    }
  } finally {
    lock.releaseLock();
  }
}

/* ==========================================================================
   FUNCIONES DE APOYO (Validaciones, Folio, Alertas y Bitácora)
   ========================================================================== */

function validarClaveYTrafico(apiKeyRecibida) {
  const props = PropertiesService.getScriptProperties();
  const claveEsperada = props.getProperty('API_KEY');

  if (!claveEsperada || apiKeyRecibida !== claveEsperada) {
    registrarRechazoEnBitacora('RECHAZO_CLAVE', 'Intento de acceso con clave inválida o ausente');
    return { ok: false, mensaje: 'No autorizado: clave de acceso inválida.' };
  }

  // Control de tráfico: máximo 10 registros por minuto (RNF-08)
  const minutoActual = Utilities.formatDate(new Date(), 'America/Santiago', 'yyyyMMddHHmm');
  const minutoGuardado = props.getProperty('RATE_MINUTO') || '';
  let conteo = parseInt(props.getProperty('RATE_CONTEO') || '0', 10);

  if (minutoActual === minutoGuardado) {
    if (conteo >= 10) {
      registrarRechazoEnBitacora('RECHAZO_LIMITE', 'Se superó el límite de 10 registros por minuto');
      return { ok: false, mensaje: 'Se alcanzó el límite de registros por minuto. Espera un momento.' };
    }
    conteo += 1;
  } else {
    conteo = 1;
  }

  props.setProperty('RATE_MINUTO', minutoActual);
  props.setProperty('RATE_CONTEO', String(conteo));
  return { ok: true };
}

function registrarRechazoEnBitacora(accionRechazo, detalle) {
  try {
    const conn = obtenerConexion();
    try {
      const sql = `
        INSERT INTO registro_bitacora (accion, actor, folio_atencion, campo, valor_anterior, valor_nuevo)
        VALUES (?, NULL, NULL, 'seguridad_entrada', NULL, ?)
      `;
      const stmt = conn.prepareStatement(sql);
      stmt.setString(1, accionRechazo);
      stmt.setString(2, detalle);
      stmt.executeUpdate();
      stmt.close();
    } finally {
      conn.close();
    }
  } catch (e) {
    Logger.log('Error al registrar rechazo en bitácora: ' + e.message);
  }
}

function normalizarRut(rut) {
  const limpio = String(rut || '').replace(/\./g, '').replace(/\s+/g, '').toUpperCase();
  if (!limpio.includes('-') && limpio.length >= 2) {
    return limpio.slice(0, -1) + '-' + limpio.slice(-1);
  }
  return limpio;
}

function rutEsValido(rutFormateado) {
  if (!/^\d{7,8}-[\dK]$/.test(rutFormateado)) return false;
  const partes = rutFormateado.split('-');
  const cuerpo = partes[0];
  const dvIngresado = partes[1];

  let suma = 0;
  let multiplicador = 2;
  for (let i = cuerpo.length - 1; i >= 0; i--) {
    suma += parseInt(cuerpo[i], 10) * multiplicador;
    multiplicador = (multiplicador === 7) ? 2 : multiplicador + 1;
  }

  const resto = 11 - (suma % 11);
  const dvEsperado = (resto === 11) ? '0' : (resto === 10) ? 'K' : String(resto);
  return dvIngresado === dvEsperado;
}

function esRegistroDuplicadoReciente(rut) {
  const props = PropertiesService.getScriptProperties();
  const historial = JSON.parse(props.getProperty('RECIENTES_RUT') || '{}');
  const ahora = Date.now();
  const dosMinutosMs = 2 * 60 * 1000;

  return Boolean(historial[rut] && (ahora - historial[rut]) < dosMinutosMs);
}

function guardarMarcaTiempoRut(rut) {
  const props = PropertiesService.getScriptProperties();
  const historial = JSON.parse(props.getProperty('RECIENTES_RUT') || '{}');
  const ahora = Date.now();
  const dosMinutosMs = 2 * 60 * 1000;

  Object.keys(historial).forEach(r => {
    if ((ahora - historial[r]) >= dosMinutosMs) delete historial[r];
  });

  historial[rut] = ahora;
  props.setProperty('RECIENTES_RUT', JSON.stringify(historial));
}

function temaEstaActivo(conn, codigoTema) {
  const stmt = conn.prepareStatement('SELECT activo FROM tema WHERE codigo = ?');
  stmt.setString(1, codigoTema);
  const rs = stmt.executeQuery();
  const activo = rs.next() ? rs.getBoolean('activo') : false;
  rs.close();
  stmt.close();
  return activo;
}

function generarSiguienteFolio(conn) {
  const stmt = conn.prepareStatement('SELECT folio FROM atencion ORDER BY folio DESC LIMIT 1');
  const rs = stmt.executeQuery();
  let siguienteNumero = 1;

  if (rs.next()) {
    const ultimoFolio = rs.getString('folio');
    const numeroActual = parseInt(ultimoFolio.replace('A-', ''), 10);
    if (!isNaN(numeroActual)) siguienteNumero = numeroActual + 1;
  }

  rs.close();
  stmt.close();
  return 'A-' + String(siguienteNumero).padStart(4, '0');
}

function evaluarYCrearAlerta30Dias(conn, folioActual, rut, tema, fechaChile) {
  const sqlConteo = `
    SELECT COUNT(*) AS total
    FROM atencion
    WHERE rut = ? AND tema = ? AND fecha >= DATE_SUB(?, INTERVAL 30 DAY)
  `;
  const stmt = conn.prepareStatement(sqlConteo);
  stmt.setString(1, rut);
  stmt.setString(2, tema);
  stmt.setString(3, fechaChile);
  const rs = stmt.executeQuery();
  const totalVisitas = rs.next() ? rs.getInt('total') : 1;
  rs.close();
  stmt.close();

  if (totalVisitas >= 2) {
    const codigoAlerta = 'AL-' + folioActual;
    const stmtAlerta = conn.prepareStatement(
      'INSERT INTO alerta (codigo, folio_atencion, fecha, cantidad_visitas, estado) VALUES (?, ?, ?, ?, \'PENDIENTE\')'
    );
    stmtAlerta.setString(1, codigoAlerta);
    stmtAlerta.setString(2, folioActual);
    stmtAlerta.setString(3, fechaChile);
    stmtAlerta.setInt(4, totalVisitas);
    stmtAlerta.executeUpdate();
    stmtAlerta.close();
    return true;
  }
  return false;
}

function registrarEnBitacora(conn, accion, folio, campo, valorAnterior, valorNuevo) {
  const sql = `
    INSERT INTO registro_bitacora (accion, folio_atencion, campo, valor_anterior, valor_nuevo)
    VALUES (?, ?, ?, ?, ?)
  `;
  const stmt = conn.prepareStatement(sql);
  stmt.setString(1, accion);
  stmt.setString(2, folio);
  stmt.setString(3, campo);
  if (valorAnterior === null) {
    stmt.setNull(4, 12);
  } else {
    stmt.setString(4, String(valorAnterior));
  }
  stmt.setString(5, String(valorNuevo));
  stmt.executeUpdate();
  stmt.close();
}

function consultarTemasActivos() {
  const conn = obtenerConexion();
  const temas = [];

  try {
    const stmt = conn.prepareStatement(
      'SELECT codigo, nombre FROM tema WHERE activo = TRUE ORDER BY nombre ASC'
    );
    const rs = stmt.executeQuery();

    while (rs.next()) {
      temas.push({
        codigo: rs.getString('codigo'),
        nombre: rs.getString('nombre')
      });
    }

    rs.close();
    stmt.close();
  } finally {
    conn.close();
  }

  return temas;
}

function responderJSON(objeto) {
  return ContentService
    .createTextOutput(JSON.stringify(objeto))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ==========================================================================
   PRUEBA UNITARIA DESDE EDITOR
   ========================================================================== */

function probarRegistroAtencion() {
  const apiKey = PropertiesService.getScriptProperties().getProperty('API_KEY');
  const respuesta = registrarAtencion({
    apiKey: apiKey,
    rut: '12345678-5',
    tema: 'ACADEMICO'
  });
  Logger.log(JSON.stringify(respuesta));
}