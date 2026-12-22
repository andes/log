export { createAuditLogger, mapSujeto, buildAuditDocument, buildCompatDocument } from './audit.logger';
export type { CreateAuditLoggerOptions } from './audit.logger';
export type {
    AuditSujeto,
    AuditCliente,
    AuditServidor,
    AuditPayload,
    AuditEvent,
    AuditDocument,
    AuditQueryFilter,
    AuditRequest,
    AuditCursorLike,
    AuditCollectionLike,
    AuditConnectionLike,
    AuditLogger,
} from './audit.types';
