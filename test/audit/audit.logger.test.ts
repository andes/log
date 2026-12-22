import { describe, it, expect, vi } from 'vitest';
import {
    createAuditLogger,
    mapSujeto,
    buildAuditDocument,
    buildCompatDocument,
} from '../../src/audit';
import type { AuditCollectionLike, AuditConnectionLike, AuditCursorLike } from '../../src/audit';

function makeCursor(rows: unknown[]): AuditCursorLike & { sort: ReturnType<typeof vi.fn>; findSpec?: never } {
    const cursor: AuditCursorLike = {
        sort: vi.fn(() => cursor),
        skip: vi.fn(() => cursor),
        limit: vi.fn(() => cursor),
        toArray: vi.fn(async () => rows),
    };
    return cursor as AuditCursorLike & { sort: ReturnType<typeof vi.fn> };
}

function makeCollection(rows: unknown[] = []) {
    const inserted: unknown[] = [];
    const indexes: Array<Record<string, 1 | -1>> = [];
    const findFilters: Array<Record<string, unknown>> = [];
    const cursor = makeCursor(rows);

    const collection: AuditCollectionLike = {
        createIndex: vi.fn(async (spec: Record<string, 1 | -1>) => {
            indexes.push(spec);
            return 'idx';
        }),
        insertOne: vi.fn(async (doc: unknown) => {
            inserted.push(doc);
            return { acknowledged: true };
        }),
        find: vi.fn((filter: Record<string, unknown>) => {
            findFilters.push(filter);
            return cursor;
        }),
    };

    const connection: AuditConnectionLike = {
        collection: vi.fn(() => collection),
    };

    return { connection, collection, cursor, inserted, indexes, findFilters };
}

describe('mapSujeto', () => {
    it('mapea paciente a paciente y key a null', () => {
        const id = '507f1f77bcf86cd799439011';
        expect(mapSujeto({ tipo: 'paciente', id })).toEqual({ key: null, paciente: id });
    });

    it('mapea una entidad no-paciente a key "<tipo>:<id>"', () => {
        expect(mapSujeto({ tipo: 'receta', id: 'abc123' })).toEqual({
            key: 'receta:abc123',
            paciente: null,
        });
    });
});

describe('buildAuditDocument', () => {
    it('arma el documento con envelope y payload', () => {
        const doc = buildAuditDocument(
            {
                operacion: 'receta.anular',
                sujeto: { tipo: 'receta', id: 'abc123' },
                usuario: { id: 'u1' },
                organizacion: { id: 'o1' },
                payload: { anterior: { estado: 'activa' }, valor: { estado: 'anulada' } },
                requestId: 'req-1',
                traceId: 'trace-1',
            },
            new Date('2026-12-03T00:00:00.000Z')
        );

        expect(doc).toEqual({
            key: 'receta:abc123',
            paciente: null,
            operacion: 'receta.anular',
            fecha: new Date('2026-12-03T00:00:00.000Z'),
            usuario: { id: 'u1' },
            organizacion: { id: 'o1' },
            data: { anterior: { estado: 'activa' }, valor: { estado: 'anulada' } },
            requestId: 'req-1',
            traceId: 'trace-1',
        });
    });

    it('sin payload deja data en null', () => {
        const doc = buildAuditDocument({ operacion: 'op', sujeto: { tipo: 'paciente', id: 'p1' } });
        expect(doc.data).toBeNull();
        expect(doc.key).toBeNull();
        expect(doc.paciente).toBe('p1');
    });
});

describe('buildCompatDocument', () => {
    it('es equivalente al evento genérico para un sujeto paciente', () => {
        const id = '507f1f77bcf86cd799439011';
        const req = {
            ip: '1.2.3.4',
            useragent: { browser: 'Chrome' },
            connection: { localAddress: '10.0.0.1' },
            user: { usuario: 'jperez', app: 'andes', organizacion: { id: 'org-1' } },
            request_id: 'req-2',
        };

        const compat = buildCompatDocument(req, null, id, 'paciente.editar', { nombre: 'X' }, { nombre: 'Y' });

        expect(compat.key).toBeNull();
        expect(compat.paciente).toBe(id);
        expect(compat.operacion).toBe('paciente.editar');
        expect(compat.usuario).toBe('jperez');
        expect(compat.app).toBe('andes');
        expect(compat.organizacion).toEqual({ id: 'org-1' });
        expect(compat.data).toEqual({ anterior: { nombre: 'Y' }, valor: { nombre: 'X' } });
        expect(compat.cliente).toEqual({ ip: '1.2.3.4', userAgent: { browser: 'Chrome' } });
        expect(compat.servidor).toEqual({ ip: '10.0.0.1' });
        expect(compat.requestId).toBe('req-2');
    });
});

describe('createAuditLogger', () => {
    it('pide los índices key y paciente al crear el logger', () => {
        const { connection, indexes } = makeCollection();
        createAuditLogger({ connection });

        expect(connection.collection).toHaveBeenCalledWith('logs');
        expect(indexes).toContainEqual({ key: 1, fecha: -1 });
        expect(indexes).toContainEqual({ paciente: 1, fecha: -1 });
    });

    it('no pide índices si ensureIndexes es false', () => {
        const { connection, indexes } = makeCollection();
        createAuditLogger({ connection, ensureIndexes: false });
        expect(indexes).toHaveLength(0);
    });

    it('importar el módulo no crea conexiones: solo createAuditLogger toca la conexión', () => {
        const { connection } = makeCollection();
        expect(connection.collection).not.toHaveBeenCalled();
        createAuditLogger({ connection });
        expect(connection.collection).toHaveBeenCalledTimes(1);
    });

    it('log() genérico persiste el documento', async () => {
        const { connection, inserted } = makeCollection();
        const audit = createAuditLogger({ connection });

        await audit.log({
            operacion: 'receta.anular',
            sujeto: { tipo: 'receta', id: 'abc' },
            usuario: { id: 'u1' },
        });

        expect(inserted).toHaveLength(1);
        expect(inserted[0]).toMatchObject({ key: 'receta:abc', paciente: null, operacion: 'receta.anular' });
    });

    it('log() compatible persiste el documento', async () => {
        const { connection, inserted } = makeCollection();
        const audit = createAuditLogger({ connection });

        await audit.log(
            { user: { usuario: 'jperez' }, ip: '1.2.3.4' },
            'profesional:put',
            null,
            'profesional:put',
            { nombre: 'X' },
            { nombre: 'Y' }
        );

        expect(inserted).toHaveLength(1);
        expect(inserted[0]).toMatchObject({
            key: 'profesional:put',
            paciente: null,
            operacion: 'profesional:put',
            usuario: 'jperez',
        });
    });

    it('query() por key y por paciente', async () => {
        const rows = [{ key: 'receta:abc', operacion: 'receta.anular', fecha: new Date() }];
        const { connection, cursor, findFilters } = makeCollection(rows);
        const audit = createAuditLogger({ connection });

        const byKey = await audit.query({ key: 'receta:abc' });
        expect(byKey).toEqual(rows);
        expect(findFilters[0]).toEqual({ key: 'receta:abc' });
        expect(cursor.sort).toHaveBeenCalledWith({ key: 1, fecha: -1 });

        const id = '507f1f77bcf86cd799439011';
        await audit.query({ paciente: id });
        expect(findFilters[1]).toEqual({ paciente: id });
        expect(cursor.sort).toHaveBeenCalledWith({ paciente: 1, fecha: -1 });
    });

    it('query() sin key ni paciente lanza error', async () => {
        const { connection } = makeCollection();
        const audit = createAuditLogger({ connection });
        await expect(audit.query({})).rejects.toThrow("Debe ingresar el parámetro 'key' o 'paciente'");
    });
});
