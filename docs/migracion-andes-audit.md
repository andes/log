# Migración de la auditoría de ANDES a `@andes/log/audit`

Guía para que `api` (y, donde aplique, `app`) de ANDES migren su auditoría de
dominio de `@andes/log` v2/v3 al subpath `@andes/log/audit` de v4, sin migrar
datos.

## Qué cambia y qué no

| Aspecto | Antes (v2/v3) | Después (v4 `./audit`) |
|---|---|---|
| Auditoría de dominio | `log(req, key, paciente, operacion, valor, anterior, error)` + `query(...)` | `audit.log(...)` (misma firma) + `audit.query({...})` |
| Colección | `logs` (schema `key`, `paciente`, `operacion`, `fecha`, `usuario`, `app`, `organizacion`, `data.anterior/valor`, `cliente`, `servidor`, `error`) | **la misma** `logs`, más `requestId`/`traceId` opcionales |
| Conexión | global estática `Connections.main` | **inyectada** (`createAuditLogger({ connection })`) |
| `Logger` bucketed (SystemLog/SharedLog/mpi.log) | Mongo con TTL | **no** migra a `./audit`: es canal operacional (OTLP) |

Los datos previos siguen consultables: el schema persistido es compatible y no
hay que transformar documentos existentes.

## Pasos

### 1. Crear el logger de auditoría (una vez por proceso)

```typescript
import { createAuditLogger } from '@andes/log/audit';

const audit = createAuditLogger({ connection: Connections.logs });
```

Reemplaza al `Connections.main` global de v2/v3. `mongoose` queda como
peer dependency: no se fuerza una versión, se usa la que ya tiene el proyecto.

### 2. Swap de imports y call-sites

Antes:

```typescript
import { log, query } from '@andes/log';

log(req, 'profesional:put', null, 'profesional:put', resultado, profesionalOriginal);
const docs = await query('profesional:put', null, desde, hasta, 0, 50);
```

Después (wrapper compatible):

```typescript
import { createAuditLogger } from '@andes/log/audit';
const audit = createAuditLogger({ connection: Connections.logs });

await audit.log(req, 'profesional:put', null, 'profesional:put', resultado, profesionalOriginal);
const docs = await audit.query({ key: 'profesional:put', desde, hasta, skip: 0, limit: 50 });
```

### 3. (Opcional) Adoptar la API genérica con sujeto abierto

Para sujetos que no son pacientes (recetas, usuarios, profesionales, ...), la API
genérica evita la convención posicional:

```typescript
await audit.log({
    operacion: 'receta.anular',
    sujeto: { tipo: 'receta', id: recetaId },
    usuario: { id: req.user._id },
    organizacion: { id: orgId },
    payload: { anterior: recetaOriginal, valor: recetaAnulada },
    requestId: req.request_id,
    traceId: activeTraceId(),
});
```

- `sujeto: { tipo: 'paciente', id }` → se persiste en `paciente`.
- `sujeto: { tipo: <otro>, id }` → se persiste en `key` como `<tipo>:<id>`.

## Fuera de alcance de esta migración

- El `Logger` bucketed (`SystemLog`, `SharedLog`, `mpi.log`) no se porta a
  `./audit`: su rol es de sistema/errores y corresponde al canal operacional
  (OTLP → Loki), no a la auditoría de dominio.
- Los schemas de dominio consultables (`logPaciente`, `logJobs`,
  `logExportaInformacion`) siguen viviendo en `api`; `./audit` solo provee el
  envelope genérico.
