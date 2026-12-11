# chacalde.com

Sitio de los **Disque Consultorios Chacalde**: la persona escribe su nombre y obtiene su *Certificado de No Incapacidad* (contenido de humor, sin validez) en PDF y en fotos del consultorio (post 4:5 e historia 9:16). Todo se genera en el navegador; el nombre no se envía a ningún servidor.

## Desarrollo

```bash
npm install
npm run dev
```

## Producción

`Dockerfile` construye con Vite y corre `server/server.mjs` (Node, sin dependencias) como usuario `node`, en el puerto 80. El servidor:

- sirve `dist/` desde memoria (Brotli/gzip, ETag) con cabeceras de seguridad (CSP, HSTS, X-Frame-Options, nosniff…);
- cuenta de forma anónima visitas, certificados, PDF, impresiones, fotos, ZIP y compartidos (`POST /api/e`), por hora, en `/data/metrics.json`;
- muestra el panel de métricas en una ruta secreta (`ADMIN_PATH`, nunca `/admin`): usuarios con contraseña, CSV e imagen 9:16 para compartir.

En Coolify: *Build pack* = Dockerfile, puerto 80, almacenamiento persistente montado en `/data` y las variables `ADMIN_PATH` (ruta secreta del panel: `/` + 10 a 63 minúsculas, números o guiones), `ADMIN_PASSWORD` (12+ caracteres) y, opcional, `ADMIN_USER` (usuario del dueño, por defecto `admin`). Sin ruta o sin contraseña no hay panel; el sitio y el conteo siguen funcionando. Desde el panel, el dueño crea usuarios extra (contraseña generada, guardada con scrypt en `/data/users.json`): ven métricas y, en la consola del Mystery Pack, solo gestionan canjes; no ven códigos, ajustes, diseños ni archivos de imprenta.

**Verificación en dos pasos (TOTP):** todos (dueño y usuarios) la activan con una app de autenticación la primera vez que entran; vale para el panel y la consola. Recuperación: 10 códigos de un solo uso. Si el dueño pierde el teléfono y los códigos: `TWOFA_RESET=<usuario>` en Coolify, redeploy, entrar, y quitar la variable. A un usuario extra se la reinicia el dueño en *Usuarios*.

**Llaves (recomendado en Coolify, fuera del volumen `/data`):** `DATA_KEY` (secretos de la 2FA, Telegram y Mailjet), `MP_CODE_KEY` y `MP_CODE_PEPPER` (cifrado y búsqueda de los códigos), `MP_USER_KEY` (sesiones de "Mis canjes"). Cada una: base64 de 32 bytes (`openssl rand -base64 32`, o el botón *Generar llaves para Coolify* en Campaña → Seguridad). Al desplegar con ellas por primera vez, el servidor re-cifra todo y borra los archivos de llaves de `/data`. Si una llave de códigos no coincide, el Mystery Pack queda apagado (lo dice el log) y el sitio del certificado sigue funcionando: nunca se sirven respuestas con la llave equivocada. No cambies esas llaves después sin regenerar los códigos.

**Mystery Pack (Redemption Cards)** es aparte del panel: su consola vive en otra ruta secreta, `MP_PATH` (mismo formato que `ADMIN_PATH`), con su propio inicio de sesión (mismos usuarios, sesión separada). Ahí se diseñan y exportan las cartas y se gestionan los canjes. La página pública `chacalde.com/canje` es una segunda compilación de React (`vite.canje.config.js` → `server/mp/build/`) y solo existe mientras la campaña está encendida; la consola tiene una vista previa.

No se guardan nombres, IP ni cookies de visitantes. Las visitas repetidas de un mismo navegador en 30 minutos cuentan una vez y cada navegador suma como máximo 20 eventos de un mismo tipo cada 10 minutos.

## Estructura

- `src/components/Certificate.jsx` – la nota (816×528 px = media carta).
- `src/lib/generate.js` – fotos (nombre en perspectiva sobre `public/scenes/*.jpg`), historias 9:16, PDF (`public/template.pdf` + nombre con pdf-lib) y ZIP.
- `src/data/scenes.json` – esquinas de la nota en cada foto.
- `src/lib/track.js` – envía el nombre de la acción (`visit`, `cert`, `pdf`…) al contador; nada sobre la persona.
- `server/` – servidor, contador (`metrics.mjs`) y panel (`admin.mjs`).
- `src/components/reactbits/` – componentes de [React Bits](https://reactbits.dev) (licencia en `LICENSE-react-bits.md`).
