# Kiosko de Atenciones V1.0

Proyecto de título · Analista Programador · INACAP (TIHV43, sección 114, Grupo 5: Víctor Vergara y Jairo Castillo).

Sistema de registro de llegada, trazabilidad y alerta temprana. La persona ingresa su RUT en el quiosco y elige el tema; el coordinador la atiende desde el panel, ve su historial, recibe una alerta si vuelve por el mismo tema (2 visitas en 30 días), cierra con comentario y agenda un seguimiento. Cada cambio queda en la bitácora.

## Estructura

| Carpeta / archivo | Qué contiene |
|---|---|
| `database/schema.sql` | Las 6 tablas (persona, tema, usuario, atencion, alerta, registro_bitacora) y los 4 temas |
| `backend/db.js` | Conexión JDBC a MySQL con las credenciales de Script Properties |
| `backend/main.js` | Quiosco: registro de llegada, RNF-08 (clave y 10 registros por minuto), folio, alerta de 30 días y bitácora |
| `backend/panel.js` | Panel: acceso por rol, lista de espera, ficha con historial, iniciar y cerrar atención, Mis seguimientos y resumen semanal; pruebas PF-01, PS-01 y consumo |
| `backend/Index.html` | Pantalla del quiosco (RUT → tema → confirmación con folio) |
| `backend/Panel.html` | Pantalla del panel del coordinador y de la jefatura |

## Instalación

### 1. Base de datos (Railway)
1. Crear un proyecto en Railway y agregar un servicio **MySQL**.
2. En la pestaña *Connect*, copiar host, puerto, base, usuario y contraseña **públicos** (TCP proxy).
3. Ejecutar `database/schema.sql` desde la consola de Railway o desde MySQL Workbench.
4. Agregar los usuarios del panel (correo de la cuenta Google con la que entran):
   ```sql
   INSERT INTO usuario (correo, nombre, rol) VALUES
     ('coordinador@ejemplo.cl', 'Coordinador de prueba', 'COORDINADOR'),
     ('jefatura@ejemplo.cl',    'Jefatura de prueba',    'JEFATURA');
   ```

### 2. Servidor (Google Apps Script)
1. Instalar clasp: `npm install -g @google/clasp` y `clasp login`.
2. Desde `backend/`: `clasp push` (sube db.js, main.js, panel.js, Index.html y Panel.html).
3. En el editor: *Configuración del proyecto → Propiedades del script*, crear:
   `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASS` y `API_KEY` (clave del quiosco).
   Las credenciales nunca se escriben en el código ni se suben al repositorio.

### 3. Publicar
Se hacen **dos implementaciones** de la aplicación web desde *Implementar → Nueva implementación*:

| Implementación | Ejecutar como | Quién tiene acceso | Link |
|---|---|---|---|
| Quiosco | Yo (dueño del script) | Cualquier persona | `…/exec?clave=API_KEY` |
| Panel | Usuario que accede | Cualquier persona con cuenta de Google | `…/exec?vista=panel` |

El panel corre como «usuario que accede» para saber qué cuenta entró y revisar su rol en la tabla `usuario`. Si la cuenta no está registrada, muestra «Acceso no autorizado» y deja el intento en la bitácora (`RECHAZO_PANEL`).

### 4. Quiosco en el equipo
Abrir el link del quiosco en el tótem, tablet o celular, agregarlo a la pantalla de inicio y dejarlo en modo quiosco (pantalla completa, fijar app).

## Pruebas (desde el editor de Apps Script)

| Función | Qué prueba | Resultado esperado |
|---|---|---|
| `probarRegistroAtencion` | Registro de una llegada | `ok: true` con folio |
| `probarPF01` | PF-01 · Alerta por segunda visita en 30 días | `12345678-5` → `alertaGenerada: true`; `20456789-1` → `false` |
| `probarPS01` | PS-01 · Acceso denegado al panel | Con cuenta no registrada: «Acceso no autorizado» y registro en la bitácora |
| `probarConsumo` | Duración de la consulta que hace el panel | Duración promedio en ms y errores |

Los resultados se ven en *Ejecuciones* (registro de Apps Script). Usar solo RUT ficticios.
