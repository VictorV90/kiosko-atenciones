-- 1. Persona (minimización de datos: solo RUT)
CREATE TABLE IF NOT EXISTS persona (
  rut VARCHAR(12) PRIMARY KEY
);

-- 2. Catálogo de temas
CREATE TABLE IF NOT EXISTS tema (
  codigo VARCHAR(20) PRIMARY KEY,
  nombre VARCHAR(50) NOT NULL,
  activo BOOLEAN NOT NULL DEFAULT TRUE
);

-- 3. Usuarios autorizados del panel
CREATE TABLE IF NOT EXISTS usuario (
  correo VARCHAR(120) PRIMARY KEY,
  nombre VARCHAR(100) NOT NULL,
  rol ENUM('COORDINADOR', 'JEFATURA', 'ADMINISTRADOR') NOT NULL
);

-- 4. Registro central de atenciones
CREATE TABLE IF NOT EXISTS atencion (
  folio VARCHAR(15) PRIMARY KEY,
  rut VARCHAR(12) NOT NULL,
  tema VARCHAR(20) NOT NULL,
  coordinador VARCHAR(120) NULL,
  fecha DATE NOT NULL,
  hora_llegada TIME NOT NULL,
  texto_persona VARCHAR(500) NULL,
  modo_motivo ENUM('TEXTO', 'VOZ', 'EN_PERSONA') NOT NULL,
  estado ENUM('ESPERANDO', 'EN_ATENCION', 'CERRADA') NOT NULL DEFAULT 'ESPERANDO',
  hora_inicio TIME NULL,
  hora_cierre TIME NULL,
  comentario TEXT NULL,
  fecha_seguimiento DATE NULL,
  seguimiento_cumplido BOOLEAN NOT NULL DEFAULT FALSE,
  satisfecho BOOLEAN NULL,
  CONSTRAINT fk_atencion_persona FOREIGN KEY (rut) REFERENCES persona(rut),
  CONSTRAINT fk_atencion_tema FOREIGN KEY (tema) REFERENCES tema(codigo),
  CONSTRAINT fk_atencion_coordinador FOREIGN KEY (coordinador) REFERENCES usuario(correo),
  INDEX idx_atencion_alerta (rut, tema, fecha),
  INDEX idx_atencion_estado (estado, fecha)
);

-- 5. Alertas por visitas repetidas
CREATE TABLE IF NOT EXISTS alerta (
  codigo VARCHAR(20) PRIMARY KEY,
  folio_atencion VARCHAR(15) NOT NULL UNIQUE,
  fecha DATE NOT NULL,
  cantidad_visitas INT NOT NULL DEFAULT 2,
  estado ENUM('PENDIENTE', 'REVISADA') NOT NULL DEFAULT 'PENDIENTE',
  revisada_por VARCHAR(120) NULL,
  CONSTRAINT fk_alerta_atencion FOREIGN KEY (folio_atencion) REFERENCES atencion(folio),
  CONSTRAINT fk_alerta_revisor FOREIGN KEY (revisada_por) REFERENCES usuario(correo)
);

-- 6. Bitácora de auditoría (solo agregado)
CREATE TABLE IF NOT EXISTS registro_bitacora (
  codigo BIGINT AUTO_INCREMENT PRIMARY KEY,
  fecha_hora TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  actor VARCHAR(120) NULL,
  accion VARCHAR(50) NOT NULL,
  folio_atencion VARCHAR(15) NULL,
  campo VARCHAR(50) NULL,
  valor_anterior TEXT NULL,
  valor_nuevo TEXT NULL,
  CONSTRAINT fk_bitacora_actor FOREIGN KEY (actor) REFERENCES usuario(correo),
  CONSTRAINT fk_bitacora_atencion FOREIGN KEY (folio_atencion) REFERENCES atencion(folio)
);

-- Datos base del catálogo de temas
INSERT IGNORE INTO tema (codigo, nombre, activo) VALUES
  ('NOTAS', 'Notas', TRUE),
  ('ASISTENCIA', 'Asistencia', TRUE),
  ('DOCUMENTOS', 'Documentos', TRUE),
  ('OTRO', 'Otro', TRUE);