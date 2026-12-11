# @andes/log v4

Capa operacional (Pino + OpenTelemetry → OTLP) y auditoría de dominio (Mongo)
para Node.js + Express.

Contrato: [`docs/adr/0001-otlp-operational-contract.md`](./docs/adr/0001-otlp-operational-contract.md).

## Alcance

| Canal | Destino |
|---|---|
| Operacional (v4) | OTLP → Alloy → Loki / Tempo / Prometheus |
| Auditoría / dominio | Mongo (“andes logs”) vía `@andes/log/audit` |

- Usar **solo OTLP** como path de logs operacionales hacia Loki.
- No habilitar `obs.enabled=true` (scrape stdout) en servicios que ya exportan OTLP logs: la doble ingesta genera líneas duplicadas en Loki.

## Labels en Loki (contrato v1)

| Dato | Path OTLP | Path Docker |
|---|---|---|
| `service.name` | label `service_name` | label `service_name` |
| `deployment.environment` | label `deployment_environment` | label `deployment_environment` |
| `service.instance.id` | metadata `service_instance_id` | — |
| nivel | metadata `level` (desde severidad) | label `level` |

En OTLP el nivel se filtra con pipe (`| level="error"`); el selector `{level="error"}` sólo aplica al path Docker. Detalle, checklist de integración y verificación: `observabilidad/docs/integracion-operacional.md`.

## Instalación

```json
{
  "dependencies": {
    "@andes/log": "^4.0.0"
  }
}
```

## Uso — Backend (Express)

### 1. Bootstrap OTel + init

Inicializar el SDK antes de cargar `pino`:

```bash
SERVICE_NAME=mi-api node --require @andes/log/register dist/server.js
# o: SERVICE_NAME=mi-api NODE_OPTIONS='--require @andes/log/register'
```

`SERVICE_NAME` es obligatorio con `register`: el resource OTLP se fija en ese momento y no puede
cambiarse después. Si falta, la librería emite un `AndesLogOtelWarning` y el resource queda como
`unknown`; si luego se llama `initObservability({ serviceName })`, también advierte y conserva el
resource original.

En el entrypoint:

```typescript
import { initObservability, createLogger, wideEventMiddleware, httpMiddleware } from '@andes/log';

initObservability({ serviceName: 'mi-api' });

// Access canónico = wide events.
// pino-http: autoLogging off salvo LOG_HTTP_ACCESS=true.
app.use(httpMiddleware());
app.use(wideEventMiddleware(createLogger('wide-event')));
```

Efectos de `initObservability`:

- Export OTLP HTTP (`/v1/traces`, `/v1/metrics`, `/v1/logs`) hacia Alloy `:4318`
- Pino con resource attrs OTel + mixin `trace_id` / `span_id`
- Redacción de headers sensibles
- Traces con `ParentBased(TraceIdRatioBased)` (`OTEL_TRACES_SAMPLER_RATIO`, default `1`)

### 2. Logs en servicios

```typescript
import { createLogger, enrichWideEvent, enrichWideEventUser } from '@andes/log';

const logger = createLogger('pacientes');

logger.logInfo('Paciente creado', { action: 'paciente.crear', pacienteId: '123' });
logger.logError(new Error('ANDES timeout'), { action: 'mpi.timeout', endpoint: '/mpi' });

enrichWideEventUser(req, res);
// Sin PII/PHI en el canal operacional
enrichWideEvent(req, res, { paciente: { id: '123' } });
```

Convenciones: ver ADR §3 (`module`, `action`, labels, wide event, auditoría Mongo).

### 3. Cierre ordenado

La librería no se apropia de `SIGTERM` ni llama `process.exit()`. El flush de OTel se hace
explícitamente:

```typescript
import { shutdownOtel } from '@andes/log';

process.on('SIGTERM', async () => {
    await shutdownOtel();
    server.close(() => process.exit(0));
});
```

## Variables de entorno

| Variable | Default | Descripción |
|---|---|---|
| `LOG_LEVEL` | `info` | Nivel Pino |
| `LOG_SAMPLE_RATE` | `0.05` | Sample de wide events exitosos (no aplica a traces ni a auditoría) |
| `LOG_SLOW_THRESHOLD_MS` | `1000` | Umbral de request lento (wide event siempre emitido) |
| `LOG_HTTP_ACCESS` | off | `true` habilita access log de pino-http |
| `SERVICE_NAME` | `unknown` | → `service.name` (obligatorio con `register`) |
| `INSTANCE_ID` | `1` | → `service.instance.id` |
| `DEPLOYMENT_ENVIRONMENT` | `local` | → `deployment.environment` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://localhost:4318` | Base OTLP del Alloy central |
| `OTEL_TRACES_SAMPLER_RATIO` | `1` | Ratio de traces raíz (0-1); `traceSampleRatio` en `initObservability` tiene prioridad |
| `APP_VERSION` | `npm_package_version` | `version` del wide event (`unknown` si no está definido) |

## Auditoría de dominio (`@andes/log/audit`)

Canal de auditoría (quién hizo qué sobre qué, con diff antes/después) persistido en
Mongo. Usa mongoose como peer dependency y una conexión inyectada (sin globales).

```typescript
import { createAuditLogger } from '@andes/log/audit';

const audit = createAuditLogger({ connection: mongoose.connection });

// Genérica (sujeto abierto: 'paciente' | 'receta' | 'usuario' | ...)
await audit.log({
    operacion: 'receta.anular',
    sujeto: { tipo: 'receta', id: recetaId },
    usuario: { id: req.user._id },
    organizacion: { id: orgId },
    payload: { anterior: recetaOriginal, valor: recetaAnulada },
    requestId: req.request_id,
    traceId: activeTraceId(),
});

// Compatible con la firma de @andes/log v2/v3 (para migrar ANDES)
await audit.log(req, 'profesional:put', null, 'profesional:put', resultado, original);

// Lectura
const docs = await audit.query({ key: 'receta.anular', desde, hasta, limit: 50 });
```

El documento persistido es compatible con la colección `logs` de ANDES
(`key`, `paciente`, `operacion`, `fecha`, `usuario`, `app`, `organizacion`,
`data.anterior`/`data.valor`, `cliente`, `servidor`, `error`) más `requestId`/`traceId`.
Los campos de dominio específicos van en `data.valor`; no emitir PII/PHI fuera de
este canal.

## Validación contra el stack

1. Configurar `OTEL_EXPORTER_OTLP_ENDPOINT=http://<host-alloy>:4318`.
2. Emitir un request 200 (o forzar sample) y un 500.
3. Comprobar traza en Tempo y log en Loki con el mismo `trace_id`.
4. Comprobar que no existan líneas duplicadas por scrape Docker (`obs.enabled`).

## Publicación

La publicación la hace GitHub Actions (`.github/workflows/publish.yml`) con [Trusted Publishing](https://docs.npmjs.com/trusted-publishers) de npm: no hay tokens de npm.

- **Prod:** cada merge a `master` corre semantic-release. Si hay un `feat:`, `fix:` o `BREAKING CHANGE`, crea el tag `vX.Y.Z` y el release en GitHub, y publica esa versión en npm con el dist-tag `latest`. Con `ci:`, `docs:`, `chore:`, etc. no se publica nada.
- **Dev:** un pull request con el label `publish-dev` publica un prerelease `X.Y.Z-dev.<PR>.<run>` con el dist-tag `dev` (`npm install @andes/log@dev`). No toca `latest`.

`package.json` no se actualiza: la versión se fija al publicar.

### Versionado semántico

`MAJOR.MINOR.PATCH`: `PATCH` para arreglos, `MINOR` para funcionalidad nueva compatible, `MAJOR` para cambios que rompen compatibilidad. Al subir una parte, las de la derecha vuelven a cero.

### Conventional commits

El título del PR (con squash merge, el mensaje del commit) define la versión. Formato: `tipo(scope opcional): descripción`, con el tipo en minúscula. El check `pr-title.yml` falla si no se respeta.

| Tipo | Versión |
|---|---|
| `fix:` | patch |
| `feat:` | minor |
| `feat!:` o `BREAKING CHANGE:` en el cuerpo | major |
| `ci:`, `docs:`, `chore:`, `refactor:` | no publica |

```
feat(audit): agrega el evento de login
fix: corrige el service.name por defecto
feat!: elimina la API de logger v3
```
