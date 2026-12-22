/**
 * Tipos del canal de auditoría de dominio (`@andes/log/audit`).
 *
 * La conexión a Mongo se inyecta; este módulo no importa mongoose ni crea
 * conexiones ni índices al cargarse. Los tipos de conexión son estructurales,
 * de modo que un `mongoose.Connection` los satisface sin dependencia directa.
 */

export interface AuditSujeto {
    /** Tipo abierto de entidad: 'paciente', 'receta', 'usuario', ... */
    tipo: string;
    id: unknown;
}

export interface AuditCliente {
    ip?: string;
    userAgent?: unknown;
}

export interface AuditServidor {
    ip?: string;
}

export interface AuditPayload {
    anterior?: unknown;
    valor?: unknown;
}

/** Evento genérico de auditoría (API primaria). */
export interface AuditEvent {
    operacion: string;
    sujeto: AuditSujeto;
    usuario?: unknown;
    organizacion?: unknown;
    app?: unknown;
    payload?: AuditPayload;
    error?: string;
    requestId?: string;
    traceId?: string;
    cliente?: AuditCliente;
    servidor?: AuditServidor;
}

/**
 * Documento persistido. Compatible con la colección `logs` de ANDES
 * (key, paciente, operacion, fecha, usuario, app, organizacion,
 * data.anterior/valor, cliente, servidor, error) más requestId/traceId.
 */
export interface AuditDocument {
    key: string | null;
    paciente: unknown | null;
    operacion: string;
    fecha: Date;
    usuario?: unknown;
    app?: unknown;
    organizacion?: unknown;
    data: { anterior?: unknown; valor?: unknown } | null;
    cliente?: AuditCliente;
    servidor?: AuditServidor;
    error?: string;
    requestId?: string;
    traceId?: string;
}

export interface AuditQueryFilter {
    key?: string | RegExp;
    paciente?: unknown;
    desde?: Date;
    hasta?: Date;
    skip?: number;
    limit?: number;
}

/** Request mínimo que consume el wrapper compatible (misma forma que ANDES). */
export interface AuditRequest {
    ip?: string;
    useragent?: unknown;
    connection?: { localAddress?: string };
    user?: {
        usuario?: unknown;
        app?: unknown;
        organizacion?: unknown;
    };
    request_id?: string;
}

/* Abstracciones estructurales de conexión (mongoose Connection es compatible). */

export interface AuditCursorLike {
    sort(spec: Record<string, 1 | -1>): AuditCursorLike;
    skip(n: number): AuditCursorLike;
    limit(n: number): AuditCursorLike;
    toArray(): Promise<unknown[]>;
}

export interface AuditCollectionLike {
    createIndex(spec: Record<string, 1 | -1>, options?: Record<string, unknown>): Promise<unknown>;
    insertOne(doc: unknown): Promise<unknown>;
    find(filter: Record<string, unknown>): AuditCursorLike;
}

export interface AuditConnectionLike {
    collection(name: string): AuditCollectionLike;
}

export interface AuditLogger {
    log(event: AuditEvent): Promise<void>;
    log(
        req: AuditRequest,
        key: string,
        paciente: unknown,
        operacion: string,
        valor: unknown,
        anterior?: unknown,
        error?: string
    ): Promise<void>;
    query(filter: AuditQueryFilter): Promise<AuditDocument[]>;
}
