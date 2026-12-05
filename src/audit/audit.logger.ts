import {
    AuditCollectionLike,
    AuditConnectionLike,
    AuditDocument,
    AuditEvent,
    AuditLogger,
    AuditQueryFilter,
    AuditRequest,
    AuditSujeto,
} from './audit.types';

const DEFAULT_COLLECTION = 'logs';
const DEFAULT_LIMIT = 50;

/**
 * Mapea un sujeto genérico al par key/paciente del schema de ANDES.
 * `paciente` es el único tipo que se persiste como ObjectId; el resto se
 * guarda en `key` con formato `<tipo>:<id>`.
 */
export function mapSujeto(sujeto: AuditSujeto): { key: string | null; paciente: unknown | null } {
    if (sujeto.tipo === 'paciente') {
        return { key: null, paciente: sujeto.id };
    }
    return { key: `${sujeto.tipo}:${sujeto.id}`, paciente: null };
}

/** Arma el documento persistido a partir del evento genérico. */
export function buildAuditDocument(event: AuditEvent, now: Date = new Date()): AuditDocument {
    const { key, paciente } = mapSujeto(event.sujeto);

    const doc: AuditDocument = {
        key,
        paciente,
        operacion: event.operacion,
        fecha: now,
        data: event.payload ? { anterior: event.payload.anterior, valor: event.payload.valor } : null,
    };

    if (event.usuario !== undefined) {
        doc.usuario = event.usuario;
    }
    if (event.app !== undefined) {
        doc.app = event.app;
    }
    if (event.organizacion !== undefined) {
        doc.organizacion = event.organizacion;
    }
    if (event.cliente !== undefined) {
        doc.cliente = event.cliente;
    }
    if (event.servidor !== undefined) {
        doc.servidor = event.servidor;
    }
    if (event.error !== undefined) {
        doc.error = event.error;
    }
    if (event.requestId !== undefined) {
        doc.requestId = event.requestId;
    }
    if (event.traceId !== undefined) {
        doc.traceId = event.traceId;
    }

    return doc;
}

/** Arma el documento persistido desde el wrapper compatible (firma de ANDES). */
export function buildCompatDocument(
    req: AuditRequest | undefined,
    key: string | null,
    paciente: unknown | null,
    operacion: string,
    valor: unknown,
    anterior?: unknown,
    error?: string,
    now: Date = new Date()
): AuditDocument {
    const doc: AuditDocument = {
        key: key ?? null,
        paciente: paciente ?? null,
        operacion,
        fecha: now,
        data: anterior !== undefined || valor !== undefined ? { anterior, valor } : null,
    };

    if (req) {
        doc.usuario = req.user?.usuario;
        doc.app = req.user?.app;
        doc.organizacion = req.user?.organizacion;
        doc.cliente = { ip: req.ip, userAgent: req.useragent };
        doc.servidor = { ip: req.connection?.localAddress };
        if (req.request_id !== undefined) {
            doc.requestId = req.request_id;
        }
    }

    if (error !== undefined) {
        doc.error = error;
    }

    return doc;
}

function isAuditEvent(value: unknown): value is AuditEvent {
    return typeof value === 'object' && value !== null && 'sujeto' in value && 'operacion' in value;
}

async function queryImpl(
    collection: AuditCollectionLike,
    filter: AuditQueryFilter
): Promise<AuditDocument[]> {
    if (filter.key === undefined && filter.paciente === undefined) {
        throw new Error("Debe ingresar el parámetro 'key' o 'paciente'");
    }

    const mongoFilter: Record<string, unknown> = {};
    if (filter.key !== undefined) {
        mongoFilter.key = filter.key;
    }
    if (filter.paciente !== undefined) {
        mongoFilter.paciente = filter.paciente;
    }

    if (filter.desde !== undefined || filter.hasta !== undefined) {
        const fecha: Record<string, Date> = {};
        if (filter.desde !== undefined) {
            fecha.$gte = filter.desde;
        }
        if (filter.hasta !== undefined) {
            fecha.$lte = filter.hasta;
        }
        mongoFilter.fecha = fecha;
    }

    const sortSpec: Record<string, 1 | -1> =
        filter.paciente !== undefined ? { paciente: 1, fecha: -1 } : { key: 1, fecha: -1 };

    let cursor = collection.find(mongoFilter).sort(sortSpec);
    if (filter.skip !== undefined) {
        cursor = cursor.skip(filter.skip);
    }
    cursor = cursor.limit(Math.min(filter.limit ?? DEFAULT_LIMIT, DEFAULT_LIMIT));

    const rows = await cursor.toArray();
    return rows as AuditDocument[];
}

export interface CreateAuditLoggerOptions {
    connection: AuditConnectionLike;
    collectionName?: string;
    ensureIndexes?: boolean;
}

/**
 * Crea el logger de auditoría con una conexión inyectada.
 * No crea conexiones globales ni índices al importar el módulo: los índices
 * se piden recién aquí, y solo si `ensureIndexes` no es `false`.
 */
export function createAuditLogger(options: CreateAuditLoggerOptions): AuditLogger {
    const { connection, collectionName = DEFAULT_COLLECTION, ensureIndexes = true } = options;
    const collection = connection.collection(collectionName);

    if (ensureIndexes) {
        void collection.createIndex({ key: 1, fecha: -1 });
        void collection.createIndex({ paciente: 1, fecha: -1 });
    }

    const log = async (first: AuditEvent | AuditRequest, ...rest: unknown[]): Promise<void> => {
        let doc: AuditDocument;
        if (isAuditEvent(first)) {
            doc = buildAuditDocument(first);
        } else {
            const [key, paciente, operacion, valor, anterior, error] = rest;
            doc = buildCompatDocument(
                first,
                key as string,
                paciente as unknown,
                operacion as string,
                valor,
                anterior,
                error as string | undefined
            );
        }
        await collection.insertOne(doc);
    };

    return {
        log: log as AuditLogger['log'],
        query: (filter: AuditQueryFilter) => queryImpl(collection, filter),
    };
}
