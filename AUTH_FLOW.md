# Flujo de autenticación (`authController.js`, `authRoutes.js` y `middleware/auth.js`)

Guía para entender cómo funcionan el registro, el login, el middleware JWT y la consulta del perfil actual: qué rutas existen, qué datos se guardan en cada sitio y en qué momento se crea y se verifica el token JWT.

## Idea en una frase

El registro y el login **cifran/comprueban la contraseña con `bcryptjs` y emiten un JWT** que se devuelve al cliente; el servidor **no guarda tokens**: el cliente los conserva (`localStorage` o `sessionStorage`) y los envía en cada petición como `Authorization: Bearer <token>`, que `middleware/auth.js` (`requireAuth`) verifica antes de llamar al controlador protegido (como `getMe`, medios y álbumes).

## Montaje en Express y rutas

`server.js` ya monta los routers de la aplicación y los middlewares globales:

- `app.use(cors())`: CORS abierto (cualquier origen; conviene restringirlo en producción).
- `app.use(express.json({ limit: "50mb" }))`: parseo de JSON en `req.body`.
- `app.get("/")`: healthcheck que responde texto plano `"Server is Live"`.
- `app.use("/api/auth", authRouter)` → rutas de autenticación (`routes/authRoutes.js`).
- `app.use("/api/media", mediaRouter)` → **todas** sus rutas llevan `requireAuth`.
- `app.use("/api/albums", albumRouter)` → **todas** sus rutas llevan `requireAuth`.
- Manejador de errores global al final: registra el error en consola y responde `error.status || 500` con `{ message }`.
- Puerto: `process.env.PORT || 3000`. Arranque conectando primero a MongoDB (`connectDB()`); si falla la conexión o falta una variable obligatoria en `config/env.js`, el proceso no arranca.

| Método y ruta | ¿Requiere JWT? | Controlador | Descripción |
| --- | --- | --- | --- |
| `POST /api/auth/register` | No | `registerUser` | Crea cuenta con `name`, `email`, `password` y devuelve JWT (`201`). |
| `POST /api/auth/login` | No | `loginUser` | Valida credenciales y devuelve JWT nuevo (`200`). |
| `GET /api/auth/me` | **Sí** (`requireAuth`) | `getMe` | Devuelve el perfil actual del usuario del token (`200`). |

> Para probar en local, la base es `http://localhost:3000` (el cliente usa `VITE_BASE_URL=http://localhost:3000` sin `/api` y concatena `/api/...`).

## Archivos implicados

| Archivo | Responsabilidad |
| --- | --- |
| `server.js` | Crea la app Express, monta `cors()`, `express.json()` y los routers `/api/auth`, `/api/media` y `/api/albums`; arranca MongoDB y escucha el puerto |
| `routes/authRoutes.js` | Define `POST /register`, `POST /login` (públicas) y `GET /me` (con `requireAuth`) sobre el prefijo `/api/auth` |
| `middleware/auth.js` | `requireAuth`: exige `Authorization: Bearer <token>`, verifica el JWT con `jwt.verify(token, jwtSecret)` y asigna `req.user = decoded` |
| `controllers/authController.js` | Lógica de `registerUser`, `loginUser` y `getMe` (importa `bcryptjs`) |
| `models/User.js` | Esquema de MongoDB: `name` (`trim`), `email` (único, `lowercase`, `trim`), `password` (`required`, `select: false`), `timestamps` (`createdAt`, `updatedAt`) |
| `utils/passwordValidator.js` | Reglas de contraseña en el registro: ≥ 8 caracteres, mayúscula, minúscula, carácter especial y número; devuelve `null` si es válida o el mensaje del primer fallo |
| `utils/token.js` | `signToken(user)` firma el JWT con `{ id: user._id.toString(), email: user.email, name: user.name }` y `expiresIn: jwtExpiresIn` |
| `config/env.js` | Carga `dotenv`, lee `JWT_SECRET` (obligatorio; lanza error si falta) y `JWT_EXPIRES_IN` (por defecto `"7d"`). También valida al importarse las variables de ImageKit (`IMAGEKIT_PRIVATE_KEY`, `IMAGEKIT_PUBLIC_KEY`, `IMAGEKIT_URL_ENDPOINT`) porque las comparten módulos del servidor |
| `.env` | `MONGODB_URI`, `PORT` (opcional), `JWT_SECRET`, `JWT_EXPIRES_IN` y credenciales de ImageKit (ignorado por Git, ver `.gitignore`) |
| `package.json` | Dependencias usadas por auth: `bcryptjs` (`^3.0.3`), `jsonwebtoken` (`^9.0.3`), `express` (`^5.3.0`), `mongoose` (`^9.13.6`), `dotenv` |

## Diagrama del flujo

```mermaid
sequenceDiagram
    autonumber
    participant C as Cliente (React / Postman)
    participant R as /api/auth router
    participant M as requireAuth (middleware/auth.js)
    participant A as authController.js
    participant U as utils (passwordValidator / token)
    participant DB as MongoDB (colección users)

    Note over C,A: 1) REGISTRO — POST /api/auth/register
    C->>R: { name, email, password }
    R->>A: registerUser (sin middleware)
    A->>U: validatePassword(password)
    U-->>A: null (válida) o mensaje de error → 400
    A->>DB: findOne({ email: minúsculas + trim })
    DB-->>A: ¿existe? → 409 si ya está registrado
    A->>A: bcrypt.hash(password, 10) (bcryptjs)
    A->>DB: User.create({ name: trim, email, password: hash })
    DB-->>A: documento user (hash guardado; select: false en consultas futuras)
    A->>U: signToken(user)
    U-->>A: JWT firmado { id, email, name } + exp
    A-->>C: 201 { success, message, token, user: { _id, name, email } }
    Note over C: El cliente guarda el token<br/>(NO se guarda en MongoDB)

    Note over C,A: 2) LOGIN — POST /api/auth/login
    C->>R: { email, password }
    R->>A: loginUser (sin middleware)
    A->>A: validar tipos y campos obligatorios → 400
    A->>DB: findOne({ email normalizado }).select("+password")
    DB-->>A: user + hash (o null → 401)
    A->>A: bcrypt.compare(password, user.password) → false ⇒ 401
    A->>U: signToken(user)
    U-->>A: JWT firmado
    A-->>C: 200 { success, message, token, user: { _id, name, email } }

    Note over C,A: 3) PERFIL ACTUAL — GET /api/auth/me (protegida)
    C->>R: GET con Authorization: Bearer TOKEN
    R->>M: requireAuth
    M->>M: comprueba formato Bearer + jwt.verify(token, jwtSecret)<br/>→ 401 si falta, es inválido o expiró
    M->>A: req.user = { id, email, name, iat, exp } → getMe
    A->>DB: User.findById(req.user.id)
    DB-->>A: user actual (sin password por select: false) o null → 404
    A-->>C: 200 { success, message, user }
```

## ¿Dónde se guarda cada cosa?

| Dato | Dónde se guarda | Detalle |
| --- | --- | --- |
| **Token JWT** | **En el cliente** (no en el servidor) | Se genera en `utils/token.js` y se devuelve en `token` en registro (`201`) y login (`200`). No hay colección de tokens ni cookies en el servidor: es autenticación *stateless*. En el cliente (`client/src/config/api.js` y `authContext.jsx`) se guarda en `localStorage` si `rememberMe = true` o en `sessionStorage` si `rememberMe = false`, y axios lo envía como `Authorization: Bearer <token>`. |
| **Secreto y expiración del token** | `.env` → `config/env.js` | `JWT_SECRET` firma y verifica el JWT y debe mantenerse privado; `JWT_EXPIRES_IN` define su duración (`7d` por defecto). Si falta `JWT_SECRET`, `config/env.js` lanza un error al importarse (arranque abortado). |
| **Contraseña** | MongoDB, colección `users` | **Solo el hash** de `bcryptjs` (10 rondas, con sal incluida), nunca en texto plano. Tiene `select: false`, por lo que no aparece en consultas habituales ni en `getMe`; `loginUser` lo solicita expresamente con `.select("+password")` solo para compararlo. |
| **Datos del perfil** | MongoDB, colección `users` | `_id`, `name` (sin espacios extremos), `email` normalizado y único, `password` (hash) y `createdAt` / `updatedAt` (`timestamps: true`). |
| **Payload del JWT** | Dentro del propio token | `signToken` firma `{ id, email, name }`; `jsonwebtoken` añade automáticamente `iat` (emitido) y `exp` (expiración). `requireAuth` deja ese objeto decodificado completo en `req.user` (`req.user.id` es el identificador del usuario). |

> Al no almacenarse en el servidor, **no existe revocación ni refresh token**: cerrar sesión en el cliente solo borra su copia local del token, y un JWT emitido sigue siendo válido hasta que expira (`JWT_EXPIRES_IN`) salvo que se cambie `JWT_SECRET` o se añada una lista de revocación. El cliente (`authContext.jsx`) ante un `401` de una ruta protegida recibe el evento `auth:unauthorized` y ejecuta `logout()` (limpia estado y ambos storages).

## Flujo paso a paso

### 0. `requireAuth` — verificación previa en rutas protegidas (`middleware/auth.js`)

1. Lee `req.headers.authorization`. Si falta o no empieza por `"Bearer "`, responde `401` (`"Authentication is required to access this resource."`).
2. Extrae el token (`header.split(" ")[1]`) y llama a `jwt.verify(token, jwtSecret)`.
3. Si la firma es inválida (`JsonWebTokenError`) → `401` (`"Your authentication token is invalid."`).
4. Si ha expirado (`TokenExpiredError`) → `401` (`"Your authentication token has expired."`).
5. Si aún no es válido por fecha (`NotBeforeError`) → `401` (`"Your authentication token is not yet valid."`).
6. Otro error inesperado → log en consola y `500` (`"An unexpected error occurred while verifying your authentication."`).
7. Si es válido: `req.user = decoded` y llama a `next()`.

### 1. `registerUser` — `POST /api/auth/register`

1. Lee `name`, `email` y `password` de `req.body` y exige que los tres sean `string` (`400` si no).
2. Exige `name` y `email` no vacíos tras `trim()` y `password` no vacía sin hacer `trim()` (los espacios pueden formar parte de la contraseña) → `400`.
3. Valida fortaleza con `validatePassword(password)`:
   - mínimo 8 caracteres,
   - al menos una mayúscula (`A-Z`),
   - al menos una minúscula (`a-z`),
   - al menos un carácter especial (cualquier carácter que no sea letra ni dígito),
   - al menos un número (`0-9`).
   - Devuelve `400` con el mensaje exacto de la primera regla incumplida.
4. Normaliza el email (`toLowerCase().trim()`) y busca `User.findOne({ email })` → si existe, `409` (`"An account with this email address already exists."`). El índice `unique: true` del modelo actúa además como salvaguarda a nivel de BD.
5. Cifra la contraseña con `bcrypt.hash(password, 10)` (`bcryptjs`).
6. Crea el usuario con `User.create({ name: name.trim(), email: normalizedEmail, password: hashedPassword })`.
7. Genera el JWT con `signToken(user)` (`{ id, email, name }`).
8. Responde `201` con `{ success: true, message: "Your account has been created successfully.", token, user: { _id, name, email } }`.

### 2. `loginUser` — `POST /api/auth/login`

1. Lee `email` y `password`, exige `typeof === "string"` (`400`) y que no estén vacíos (`400`).
2. Normaliza el email (`email.toLowerCase().trim()`).
3. Busca el usuario con `User.findOne({ email: normalizedEmail }).select("+password")` para incluir el hash.
4. Rechaza con `401` si:
   - no existe usuario (`"No account was found with the provided email address."`),
   - la cuenta no tiene contraseña (`"Password authentication is not available for this account."`),
   - `bcrypt.compare(password, user.password)` devuelve `false` (`"The password you entered is incorrect."`).
5. Genera un nuevo JWT con `signToken(user)`.
6. Responde `200` con `{ success: true, message: "You have logged in successfully.", token, user: { _id, name, email } }`.

### 3. `getMe` — `GET /api/auth/me` (con `requireAuth`)

1. `requireAuth` ya verificó el JWT y dejó el payload en `req.user` (`{ id, email, name, iat, exp }`). Si no hay token válido, la petición ni siquiera llega aquí (sale `401` desde el middleware).
2. Consulta `User.findById(req.user?.id)` para obtener el perfil **actual** desde la BD (no solo los datos congelados del token: si el usuario cambió su `name`, aquí se refleja).
3. Si la cuenta fue eliminada tras emitir el token → `404` (`"The requested user account could not be found."`).
4. Responde `200` con `{ success: true, message: "Your profile has been retrieved successfully.", user }`. El objeto `user` es el documento completo de Mongoose (`_id`, `name`, `email`, `createdAt`, `updatedAt`) **sin `password`** gracias a `select: false` (a diferencia de `login`/`register`, que devuelven solo `{ _id, name, email }`).

## Ejemplos rápidos de petición/respuesta

### Registro (`201`)

```http
POST /api/auth/register
Content-Type: application/json

{ "name": "Ana Pérez", "email": "Ana@Mail.com", "password": "ClaveSegura1!" }
```

```json
{
  "success": true,
  "message": "Your account has been created successfully.",
  "token": "eyJhbGciOiJIUzI1NiIs...",
  "user": { "_id": "...", "name": "Ana Pérez", "email": "ana@mail.com" }
}
```

### Login (`200`)

```http
POST /api/auth/login
Content-Type: application/json

{ "email": "ana@mail.com", "password": "ClaveSegura1!" }
```

Respuesta: `{ "success": true, "message": "You have logged in successfully.", "token": "...", "user": { "_id": "...", "name": "...", "email": "..." } }`.

### Perfil actual (`200`)

```http
GET /api/auth/me
Authorization: Bearer eyJhbGciOiJIUzI1NiIs...
```

Respuesta: `{ "success": true, "message": "Your profile has been retrieved successfully.", "user": { "_id": "...", "name": "...", "email": "...", "createdAt": "...", "updatedAt": "..." } }`.

Los errores siempre devuelven JSON con forma `{ "success": false, "message": "..." }` (salvo errores capturados por el manejador global de Express, que devuelve `{ "message": "..." }`).

## Códigos de estado

| Código | Cuándo |
| --- | --- |
| `200` | Login correcto o perfil recuperado |
| `201` | Usuario creado correctamente |
| `400` | Falta algún campo, tipo incorrecto o contraseña débil (en registro) |
| `401` | Credenciales de login inválidas (email no registrado, cuenta sin contraseña o contraseña incorrecta) **o** falta token Bearer / firma inválida / token expirado o aún no vigente en rutas con `requireAuth` |
| `404` | El usuario del token (`GET /api/auth/me`) ya no existe en la BD |
| `409` | El email ya está registrado en el registro |
| `500` | Error inesperado; el detalle (stack) se registra en la consola del servidor, nunca en la respuesta |

## Estado actual del proyecto y consideraciones

**Ya cableado y operativo:**

- `server.js` monta `/api/auth` (`routes/authRoutes.js`), `/api/media` y `/api/albums`, todas estas últimas protegidas con `requireAuth`.
- `middleware/auth.js` implementa la verificación completa del JWT (`jsonwebtoken`) y el control de errores `401` / `500`.
- `authController.js` importa `"bcryptjs"`, coherente con la dependencia `"bcryptjs"` de `package.json` (el antiguo desajuste con `"bcrypt"` ya no existe).

**Pendientes / mejoras recomendadas (no implementadas aún):**

- **Sin recuperación ni cambio de contraseña:** no hay endpoint de *Forgot Password* / reset en el servidor; el botón correspondiente del cliente (`AuthPage.jsx`) es solo decorativo. Tampoco hay endpoint de *logout* (se gestiona borrando el token en el cliente).
- **Mensajes 401 específicos en login:** distinguen si un email existe y no hay limitación de intentos (*rate limiting*), lo que facilita enumeración de cuentas y fuerza bruta. Conviene unificar el mensaje (p. ej. `"Invalid email or password."`) y añadir rate limiting.
- **`req.body` en Express 5:** los controladores hacen `const { ... } = req.body` sin fallback. En Express 5, si la petición llega sin `Content-Type: application/json` (o sin cuerpo JSON), `req.body` puede ser `undefined` y lanzar una `TypeError` que acabará en el `catch` (`500`) en lugar de un `400` de validación. Conviene usar `const { ... } = req.body || {}`.
- **CORS:** `cors()` permite cualquier origen; en producción conviene restringir `origin` al dominio del frontend.
- **Almacenamiento del JWT en el navegador:** el cliente guarda el token en `localStorage` o `sessionStorage`, lo que es sencillo pero sensible a XSS. Una alternativa más robusta es cookie `httpOnly` + `Secure` + `SameSite` (requeriría ajustar login/logout, CORS con `credentials: true` y el middleware para leer también cookies).
