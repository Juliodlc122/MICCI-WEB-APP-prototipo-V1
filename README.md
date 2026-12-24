# MICCI The Shop Empire

Plataforma web de comercio electrónico de accesorios de viaje de lujo y personalización artesanal, compuesta por una tienda pública (`index.html`), un panel administrativo con control de acceso basado en roles (`admin.html`), un servidor REST en Node.js 22 + Express 4 + TypeScript (`server.ts`) y persistencia en MongoDB 7.

## Arquitectura

- **Frontend (MPA Vanilla JS ES6+):** `index.html`, `admin.html`, `css/style.css`, `js/core.js`, `js/data.js`, `js/app.js`, `js/cart.js`, `js/account.js`, `js/admin-api.js`, `js/admin.js`, empaquetado con **Vite MPA** (`vite.config.ts`). Las rutas administrativas están aisladas en `js/admin-api.js` y `js/admin.js` para no incluirse en el bundle público de la tienda.
- **Backend:** `server.ts` y módulos desacoplados en `server/` (`config.ts`, `security.ts`, `validation.ts`, `db.ts`, `auth.ts`, `mailer.ts`, `audit.ts`, `uploads.ts`).
- **Base de Datos:** MongoDB Atlas / MongoDB 7 como única fuente de verdad en producción (`users`, `products`, `orders`, `cms_current`, `cms_versions`, `media_assets`, `admin_sessions`, `email_otp_challenges`, `audit_logs`, `idempotency_keys`), con índices TTL automáticos en sesiones, desafíos OTP y claves de idempotencia. El respaldo local (`.data/micci_store.json`) está estrictamente limitado a entornos `development` y `test`.

## Primer Uso y Seguridad

1. **Sin contraseñas demo hardcodeadas:** Al abrir `/admin.html` por primera vez sin un `super_admin` registrado, el panel muestra un formulario único de configuración inicial (`POST /api/auth/bootstrap`) que se bloquea permanentemente al completarse.
2. **Inicio de sesión unificado y reglas exactas de código por correo (Email OTP):**
   - **Inicio de sesión normal (sin código):** En el acceso unificado (`Iniciar sesión` en la tienda o `/admin.html`), los usuarios con cuenta verificada ingresan directamente con correo y contraseña, con bloqueo temporal progresivo por correo tras 5 intentos fallidos consecutivos.
   - **Creación de cuentas y contraseñas (con código obligatorio de 6 dígitos al correo):** El servidor genera un código numérico aleatorio de 6 dígitos (expira en 10 minutos, guardado únicamente como hash HMAC-SHA256, de un solo uso) para el bootstrap de `super_admin`, registro de clientes, alta de usuarios RBAC (`editor`/`analyst`/`super_admin`), recuperación de contraseña (`¿Olvidaste tu contraseña?`) y cambio de contraseña. Se envía por Gmail SMTP (`GMAIL_USER` + `GMAIL_APP_PASSWORD`) o SMTP personalizado. En modo desarrollo sin correo configurado, el código se imprime en la consola del servidor (estrictamente deshabilitado en `NODE_ENV=production`).
3. **Sesiones seguras:** Cookies `HttpOnly` (`SameSite=Lax; Secure` por defecto en producción, configurable con `COOKIE_SAMESITE`) + validación CSRF (`Origin` + `X-Requested-With` + `X-CSRF-Token`, incluyendo pedidos de usuarios autenticados) + revocación en base de datos. Nunca se guardan tokens administrativos ni PII de clientes en `localStorage`.

## Comandos

```bash
# Desarrollo local (puerto 3000)
npm run dev

# Compilación de producción (Vite MPA + verificación de tipos)
npm run build

# Verificación de tipos
npm run lint

# Pruebas automatizadas (lógica, seguridad, pedidos, persistencia y API)
npm test

# Despliegue con Docker y MongoDB 7
docker compose up -d --build
```

## Estrategia de Copias de Seguridad y Recuperación (Producción / Render + MongoDB Atlas)

Un volumen local o contenedor efímero **no sustituye** respaldos externos:

1. **MongoDB Atlas (datos + imágenes):** Las imágenes subidas desde el panel administrativo se almacenan de forma persistente en la colección `media_assets` de MongoDB (`UPLOAD_STORAGE_DRIVER=mongodb`) y se sirven en `/uploads/:filename` con cabeceras de caché inmutable. Activar snapshots automáticos en MongoDB Atlas o programar `mongodump --uri="$MONGO_URI" --archive --gzip` cifrado con retención mínima de 30 días.
2. **Verificación:** Validar periódicamente la restauración con `mongorestore` sobre una instancia independiente antes de declarar los respaldos operativos.

## Elementos Pendientes de Confirmación del Propietario

- Fotografías oficiales de campaña, productos destacados y los 6 productos iniciales (espacios y proporciones 4:3 listos; carga persistente en MongoDB lista).
- Razón social, RNC, dirección comercial, canal de atención y políticas legales definitivas (marcados como `PENDIENTE DE CONFIRMACIÓN`).
- Variables de entorno en Render: `NODE_ENV=production`, `APP_URL`, `MONGO_URI`, `MONGO_DB_NAME`, `AUTH_SECRET` (>= 32 caracteres), `COOKIE_SAMESITE=lax`, `GMAIL_USER`, `GMAIL_APP_PASSWORD` y `MAIL_FROM`.
