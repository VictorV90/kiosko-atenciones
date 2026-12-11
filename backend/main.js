/**
 * Maneja peticiones HTTP GET (consultas de lectura).
 */
function doGet(e) {
  const accion = (e && e.parameter && e.parameter.accion) ? e.parameter.accion : '';

  try {
    switch (accion) {
      case 'listarTemas':
        return responderJSON({ ok: true, datos: consultarTemasActivos() });

      default:
        return responderJSON({
          ok: false,
          mensaje: 'Acción GET no reconocida o no especificada.'
        });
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
      return responderJSON({ ok: false, mensaje: 'Petición sin contenido.' });
    }

    const cuerpo = JSON.parse(e.postData.contents);
    const accion = cuerpo.accion || '';

    switch (accion) {
      case 'registrarAtencion':
        const resultado = registrarAtencion(cuerpo);
        return responderJSON(resultado);

      default:
        return responderJSON({ ok: false, mensaje: 'Acción POST no reconocida.' });
    }
  } catch (error) {
    return responderJSON({ ok: false, mensaje: error.message });
  }
}

/**
 * Registra una nueva atención desde el kiosko aplicando seguridad,
 * validación de RUT, control antiduplicado, alerta de 30 días y bitácora.
 */
function registrarAtencion(datos) {
  // 1. Seguridad RNF-08: Validar API Key y límite de 10 registros por minuto
  verificarSeguridadEntrada(datos.apiKey);

  // 2. Validar formato y dígito verificador del RUT (Módulo 11)
  const rutLimpio = normalizarRut(datos.rut);
  if (!rutEsValido(rutLimpio)) {
    throw new Error('El RUT ingresado no es válido.');
  }

  // Validar tema y modo de motivo
  const tema = String(datos.tema || '').trim().toUpperCase();
  const modoMotivo = String(datos.modoMotivo || 'EN_PERSONA').trim().toUpperCase();
  const textoPersona = datos.textoPersona ? String(datos.textoPersona).trim().substring(0, 500) : null;

  if (!tema) {
    throw new Error('Debe seleccionar un tema de consulta.');
  }
  if (!['TEXTO', 'VOZ', 'EN_PERSONA'].includes(modoMotivo)) {
    throw new Error('Modo de ingreso de motivo no válido.');
  }

  // 3. Concurrencia (LockService): ordena llegadas simultáneas
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    throw new Error('El servidor está ocupado procesando otro registro. Intenta nuevamente.');
  }

  try {
    // 4. Control antiduplicado de 2 minutos (120 segundos) con PropertiesService
    const props = PropertiesService.getScriptProperties();
    const claveAntiDup = 'ULTIMO_REG_' + rutLimpio;
    const ultimoRegistroJson = props.getProperty(claveAntiDup);
    const ahoraMs = Date.now();

    if (ultimoRegistroJson) {
      const ultimo = JSON.parse(ultimoRegistroJson);
      if (ahoraMs - ultimo.timestamp < 120000) {
        return {
          ok: true,
          duplicadoEvitado: true,
          folio: ultimo.folio,
          mensaje: 'Tu visita ya había sido registrada hace menos de 2 minutos.'
        };
      }
    }

    // 5. Operaciones en MySQL (Railway)
    const conn = obtenerConexion();
    try {
      const ahora = new Date();
      const fechaChile = Utilities.formatDate(ahora, 'America/Santiago', 'yyyy-MM-dd');
      const horaChile = Utilities.formatDate(ahora, 'America/Santiago', 'HH:mm:ss');

      // 5a. Verificar que el tema exista y esté activo
      const stmtTema = conn.prepareStatement('SELECT activo FROM tema WHERE codigo = ?');
      stmtTema.setString(1, tema);
      const rsTema = stmtTema.executeQuery();
      if (!rsTema.next() || !rsTema.getBoolean('activo')) {
        rsTema.close();
        stmtTema.close();
        throw new Error('El tema seleccionado no existe o no está activo.');
      }
      rsTema.close();
      stmtTema.close();

      // 5b. Asegurar existencia del RUT en tabla persona (minimización de datos)
      const stmtPersona = conn.prepareStatement('INSERT IGNORE INTO persona (rut) VALUES (?)');
      stmtPersona.setString(1, rutLimpio);
      stmtPersona.executeUpdate();
      stmtPersona.close();

      // 5c. Generar el siguiente folio correlativo (ej. A-0001)
      const folio = generarSiguienteFolio(conn);

      // 5d. Insertar la atención en estado ESPERANDO
      const sqlInsert =
        'INSERT INTO atencion (folio, rut, tema, fecha, hora_llegada, texto_persona, modo_motivo, estado) ' +
        'VALUES (?, ?, ?, ?, ?, ?, ?, ?)';
      const stmtAtencion = conn.prepareStatement(sqlInsert);
      stmtAtencion.setString(1, folio);
      stmtAtencion.setString(2, rutLimpio);
      stmtAtencion.setString(3, tema);
      stmtAtencion.setString(4, fechaChile);
      stmtAtencion.setString(5, horaChile);
      if (textoPersona) {
        stmtAtencion.setString(6, textoPersona);
      } else {
        stmtAtencion.setNull(6, 12); // Types.VARCHAR = 12
      }
      stmtAtencion.setString(7, modoMotivo);
      stmtAtencion.setString(8, 'ESPERANDO');
      stmtAtencion.executeUpdate();
      stmtAtencion.close();

      // 5e. Regla de alerta temprana: 2 o más visitas por el mismo tema en últimos 30 días
      let alertaGenerada = false;
      const sqlConteo =
        'SELECT COUNT(*) AS total FROM atencion ' +
        'WHERE rut = ? AND tema = ? AND fecha >= DATE_SUB(?, INTERVAL 30 DAY)';
      const stmtConteo = conn.prepareStatement(sqlConteo);
      stmtConteo.setString(1, rutLimpio);
      stmtConteo.setString(2, tema);
      stmtConteo.setString(3, fechaChile);
      const rsConteo = stmtConteo.executeQuery();

      if (rsConteo.next()) {
        const cantidadVisitas = rsConteo.getInt('total');
        if (cantidadVisitas >= 2) {
          const codigoAlerta = 'AL-' + folio.replace('A-', '');
          const sqlAlerta =
            'INSERT INTO alerta (codigo, folio_atencion, fecha, cantidad_visitas, estado) ' +
            'VALUES (?, ?, ?, ?, ?)';
          const stmtAlerta = conn.prepareStatement(sqlAlerta);
          stmtAlerta.setString(1, codigoAlerta);
          stmtAlerta.setString(2, folio);
          stmtAlerta.setString(3, fechaChile);
          stmtAlerta.setInt(4, cantidadVisitas);
          stmtAlerta.setString(5, 'PENDIENTE');
          stmtAlerta.executeUpdate();
          stmtAlerta.close();
          alertaGenerada = true;
        }
      }
      rsConteo.close();
      stmtConteo.close();

      // 5f. Registrar evento en Bitácora (append-only)
      const sqlBitacora =
        'INSERT INTO registro_bitacora (actor, accion, folio_atencion, campo, valor_anterior, valor_nuevo) ' +
        'VALUES (NULL, ?, ?, ?, NULL, ?)';
      const stmtBitacora = conn.prepareStatement(sqlBitacora);
      stmtBitacora.setString(1, 'CREAR_ATENCION');
      stmtBitacora.setString(2, folio);
      stmtBitacora.setString(3, 'estado');
      stmtBitacora.setString(4, 'ESPERANDO');
      stmtBitacora.executeUpdate();
      stmtBitacora.close();

      // 6. Guardar marca de antiduplicado por 2 minutos
      props.setProperty(claveAntiDup, JSON.stringify({ folio: folio, timestamp: ahoraMs }));

      return {
        ok: true,
        folio: folio,
        alertaGenerada: alertaGenerada,
        mensaje: `¡Listo! Quedó registrada tu visita (Folio ${folio}). Pasa donde tu coordinador.`
      };
    } finally {
      conn.close();
    }
  } finally {
    lock.releaseLock();
  }
}

/**
 * RNF-08: Valida clave secreta de entrada y limita a 10 registros por minuto.
 */
function verificarSeguridadEntrada(apiKeyRecibida) {
  const props = PropertiesService.getScriptProperties();
  const apiKeyEsperada = props.getProperty('API_KEY');

  if (!apiKeyEsperada || apiKeyRecibida !== apiKeyEsperada) {
    throw new Error('Acceso denegado: clave de aplicación inválida.');
  }

  // Ventana de 1 minuto (YYYYMMDDHHmm en UTC)
  const minutoActual = Utilities.formatDate(new Date(), 'UTC', 'yyyyMMddHHmm');
  const estadoRateJson = props.getProperty('RATE_LIMIT_KIOSKO');
  let conteo = 1;

  if (estadoRateJson) {
    const estado = JSON.parse(estadoRateJson);
    if (estado.minuto === minutoActual) {
      if (estado.conteo >= 10) {
        throw new Error('Límite de tráfico alcanzado (máx. 10 registros por minuto). Espera un momento.');
      }
      conteo = estado.conteo + 1;
    }
  }

  props.setProperty('RATE_LIMIT_KIOSKO', JSON.stringify({ minuto: minutoActual, conteo: conteo }));
}

/**
 * Genera el siguiente código de folio con formato A-0001.
 */
function generarSiguienteFolio(conn) {
  const stmt = conn.prepareStatement('SELECT folio FROM atencion ORDER BY folio DESC LIMIT 1');
  const rs = stmt.executeQuery();
  let siguienteNumero = 1;

  if (rs.next()) {
    const ultimoFolio = rs.getString('folio'); // Ej: "A-0014"
    const numeroActual = parseInt(ultimoFolio.replace('A-', ''), 10);
    if (!isNaN(numeroActual)) {
      siguienteNumero = numeroActual + 1;
    }
  }

  rs.close();
  stmt.close();
  return 'A-' + String(siguienteNumero).padStart(4, '0');
}

/**
 * Formatea un RUT dejando solo números y K en mayúscula, con guion (12345678-9).
 */
function normalizarRut(rut) {
  const limpio = String(rut || '').replace(/[^0-9kK]/g, '').toUpperCase();
  if (limpio.length < 2) return '';
  const cuerpo = limpio.slice(0, -1);
  const dv = limpio.slice(-1);
  return `${cuerpo}-${dv}`;
}

/**
 * Valida matemáticamente un RUT chileno usando el algoritmo Módulo 11.
 */
function rutEsValido(rutNormalizado) {
  if (!/^\d{7,8}-[0-9K]$/.test(rutNormalizado)) return false;

  const partes = rutNormalizado.split('-');
  const cuerpo = partes[0];
  const dvIngresado = partes[1];

  let suma = 0;
  let multiplicador = 2;

  for (let i = cuerpo.length - 1; i >= 0; i--) {
    suma += parseInt(cuerpo.charAt(i), 10) * multiplicador;
    multiplicador = multiplicador === 7 ? 2 : multiplicador + 1;
  }

  const resto = 11 - (suma % 11);
  let dvEsperado = String(resto);
  if (resto === 11) dvEsperado = '0';
  if (resto === 10) dvEsperado = 'K';

  return dvIngresado === dvEsperado;
}

/**
 * Consulta en MySQL los temas activos para mostrarlos en el kiosko.
 */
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

/**
 * Formatea cualquier objeto JS como respuesta HTTP JSON válida para el frontend.
 */
function responderJSON(objeto) {
  return ContentService
    .createTextOutput(JSON.stringify(objeto))
    .setMimeType(ContentService.MimeType.JSON);
}

/**
 * Función de prueba interna para verificar el registro sin frontend.
 * Ejecutar manualmente desde el editor de Google Apps Script.
 */
function probarRegistroAtencion() {
  const apiKey = PropertiesService.getScriptProperties().getProperty('API_KEY');
  const respuesta = registrarAtencion({
    apiKey: apiKey,
    rut: '12345678-5', // RUT de prueba válido según Módulo 11
    tema: 'NOTAS',
    modoMotivo: 'TEXTO',
    textoPersona: 'Prueba inicial de registro desde backend'
  });
  Logger.log(JSON.stringify(respuesta));
}