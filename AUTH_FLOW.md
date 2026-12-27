# Flujo de autenticación (`authController.js`)

Guía rápida para entender cómo funcionan `registerUser`, `loginUser` y `getMe`, qué datos se guardan en cada sitio y en qué momento se crea y se usa el token JWT.

## Idea en una frase

El registro y el login **cifran/comprueban la contraseña con bcrypt y emiten un JWT** que se devuelve al cliente; el servidor **no guarda tokens**: el cliente los conserva y los envía en cada petición para consultar su perfil (`getMe`).

## Archivos implicados

| Archivo | Responsabilidad |
| --- | --- |
| `controllers/authController.js` | Lógica de `registerUser`, `loginUser` y `getMe` |
| `models/User.js` | Esquema de MongoDB: `name`, `email` (único, minúsculas), `password` (`select: false`), `timestamps` |
| `utils/passwordValidator.js` | Reglas de contraseña: ≥ 8 caracteres, mayúscula, minúscula, dígito y carácter especial; devuelve `null` si es válida |
| `utils/token.js` | `signToken(user)` firma el JWT con `{ id, email, name }` |
| `config/env.js` | Lee `JWT_SECRET` (obligatorio) y `JWT_EXPIRES_IN` (por defecto `7d`) de `.env` |
| `.env` | `MONGODB_URI`, `JWT_SECRET`, `JWT_EXPIRES_IN` (ignorado por Git, ver `.gitignore`) |
| `server.js` | Arranca Express + MongoDB; **todavía no monta las rutas ni el middleware de JWT** |

## Diagrama del flujo

```mermaid
sequenceDiagram
    autonumber
    participant C as Cliente (React / Postman)
    participant A as authController.js
    participant U as utils (passwordValidator / token)
    participant DB as MongoDB (colección users)
    participant E as .env → config/env.js

    Note over C,A: 1) REGISTRO — registerUser()
    C->>A: POST {name, email, password}
    A->>U: validatePassword(password)
    U-->>A: null (válida) o mensaje de error → 400
    A->>DB: findOne({ email: minúsculas + trim })
    DB-->>A: ¿existe? → 409 si ya está registrado
    A->>A: bcrypt.hash(password, 10)
    A->>DB: create({ name, email, password: hash })
    DB-->>A: documento user (password oculto por select: false)
    A->>U: signToken(user)
    U->>E: JWT_SECRET + JWT_EXPIRES_IN
    E-->>U: secreto y expiración
    U-->>A: JWT firmado { id, email, name }
    A-->>C: 201 { success, message, token, user público }
    Note over C: El cliente guarda el token<br/>(NO se guarda en MongoDB)

    Note over C,A: 2) LOGIN — loginUser()
    C->>A: POST {email, password}
    A->>A: validar tipos y campos obligatorios → 400
    A->>DB: findOne({ email normalizado }).select("+password")
    DB-->>A: user + hash (o null → 401)
    A->>A: bcrypt.compare(password, user.password)
    A->>U: signToken(user)
    U-->>A: JWT firmado
    A-->>C: 200 { success, message, token, user público }

    Note over C,A: 3) PERFIL ACTUAL — getMe()
    C->>A: GET con cabecera Authorization: Bearer TOKEN
    Note over A: Middleware JWT (pendiente de cablear)<br/>verifica el token y rellena req.user = { id, email, name }
    A->>DB: findById(req.user?.id)
    DB-->>A: user actual (sin password) o null → 404
    A-->>C: 200 { success, message, user }
```

## ¿Dónde se guarda cada cosa?

| Dato | Dónde se guarda | Detalle |
| --- | --- | --- |
| **Token JWT** | **En el cliente** (no en el servidor) | Se genera en `utils/token.js` y se devuelve en el campo `token` de las respuestas de registro (201) y login (200). No hay tabla/colección de tokens ni cookies en el servidor: es autenticación *stateless*. El cliente debe guardarlo (por ejemplo `localStorage`, `sessionStorage`, memoria o una cookie) y enviarlo en `Authorization: Bearer <token>`. |
| **Secreto y expiración del token** | `.env` → `config/env.js` | `JWT_SECRET` firma el JWT y debe mantenerse privado; `JWT_EXPIRES_IN` define su duración (`7d` por defecto). Si falta `JWT_SECRET`, `config/env.js` lanza un error al arrancar. |
| **Contraseña** | MongoDB, colección `users` | **Solo el hash** de bcrypt (10 rondas, con sal incluida), nunca en texto plano. El campo tiene `select: false`, por lo que no se devuelve en las consultas habituales; `loginUser` lo solicita explícitamente con `.select("+password")` solo para compararlo. |
| **Datos del perfil** | MongoDB, colección `users` | `name`, `email` normalizado y único, `password` (hash) y `createdAt` / `updatedAt`. |
| **Payload del JWT** | Dentro del propio token | `{ id: user._id.toString(), email, name }`. No incluye la contraseña ni el hash. |

> Al no almacenarse en el servidor, **no existe revocación ni refresh token**: un JWT emitido sigue siendo válido hasta que expira (`JWT_EXPIRES_IN`). Para invalidarlo antes habría que añadir una lista de revocación o rotar `JWT_SECRET`.

## Flujo paso a paso

### 1. `registerUser` — alta de cuenta

1. Lee `name`, `email` y `password` de `req.body`.
2. Valida que los tres sean `string` y no estén vacíos → `400`.
3. Valida la fortaleza con `validatePassword(password)` → `400` con el mensaje concreto.
4. Normaliza el email (`toLowerCase().trim()`) y comprueba que no exista en MongoDB → `409 Conflict`.
5. Cifra la contraseña con `bcrypt.hash(password, 10)`.
6. Crea el usuario en MongoDB con el hash.
7. Genera el JWT con `signToken(user)`.
8. Responde `201` con `{ success, message, token, user: { _id, name, email } }`.

### 2. `loginUser` — inicio de sesión

1. Lee `email` y `password`, valida tipos y presencia → `400`.
2. Normaliza el email igual que en el registro.
3. Busca el usuario con `.select("+password")` para obtener también el hash.
4. Si no existe el usuario (`401`), si la cuenta no tiene contraseña (`401`) o si `bcrypt.compare` devuelve `false` (`401`), rechaza el acceso.
5. Genera un nuevo JWT con `signToken(user)`.
6. Responde `200` con `{ success, message, token, user: { _id, name, email } }`.

### 3. `getMe` — perfil del usuario autenticado

1. Parte de que un middleware ha verificado el JWT y ha puesto su payload en `req.user` (`{ id, email, name }`).
2. Consulta `User.findById(req.user?.id)` para obtener el perfil **actual** desde la BD (no solo los datos del token).
3. Si la cuenta ya no existe → `404`.
4. Responde `200` con `{ success, message, user }`. `password` no aparece porque el esquema la excluye por defecto (`select: false`).

## Códigos de estado

| Código | Cuándo |
| --- | --- |
| `200` | Login correcto o perfil recuperado |
| `201` | Usuario creado |
| `400` | Falta algún campo, tipo incorrecto o contraseña débil |
| `401` | Email no registrado, cuenta sin contraseña o contraseña incorrecta |
| `404` | El usuario del token ya no existe en la BD |
| `409` | El email ya está registrado |
| `500` | Error inesperado; el detalle se registra en la consola del servidor, nunca en la respuesta |

## Estado actual del proyecto (lo que falta cablear)

- `server.js` solo tiene `cors()`, `express.json({ limit: "50mb" })`, `GET /` y el manejador de errores: **no hay rutas de `/register`, `/login` ni `/me`**, ni middleware que verifique el JWT. Para que `getMe` funcione, ese middleware debe validar el token con `jwt.verify(token, jwtSecret)` y asignar `req.user = payload`.
- `controllers/authController.js` importa `"bcrypt"`, pero `package.json` instala `"bcryptjs"` (no `"bcrypt"`). Habría que instalar `bcrypt` o cambiar el import a `bcryptjs` (ambos exponen `hash` y `compare` con la misma API asíncrona).
- Consideraciones de seguridad: los mensajes `401` del login distinguen si un email existe; conviene unificarlos en un mensaje genérico y añadir limitación de intentos. Si el cliente guarda el JWT en `localStorage`, debe protegerse frente a XSS; una cookie `httpOnly` + `Secure` + `SameSite` suele ser la opción más segura.
