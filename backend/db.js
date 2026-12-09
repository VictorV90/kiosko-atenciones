/**
 * Abre y retorna una conexión JDBC hacia la base de datos MySQL en Railway
 * utilizando las credenciales almacenadas en ScriptProperties.
 */
function obtenerConexion() {
  const props = PropertiesService.getScriptProperties();
  const host = props.getProperty('DB_HOST');
  const port = props.getProperty('DB_PORT');
  const db = props.getProperty('DB_NAME');
  const user = props.getProperty('DB_USER');
  const pass = props.getProperty('DB_PASS');

  const url = `jdbc:mysql://${host}:${port}/${db}`;
  return Jdbc.getConnection(url, user, pass);
}