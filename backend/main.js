/**
 * Maneja peticiones HTTP GET (consultas de lectura).
 * Ejemplo de uso: URL_WEB_APP?accion=listarTemas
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
    const cuerpo = JSON.parse(e.postData.contents);
    const accion = cuerpo.accion || '';

    switch (accion) {
      case 'registrarAtencion':
        // Próximo paso: validar RUT, generar folio y guardar en MySQL
        return responderJSON({ ok: true, mensaje: 'Endpoint registrarAtencion preparado.' });

      default:
        return responderJSON({ ok: false, mensaje: 'Acción POST no reconocida.' });
    }
  } catch (error) {
    return responderJSON({ ok: false, mensaje: error.message });
  }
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