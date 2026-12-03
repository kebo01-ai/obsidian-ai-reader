
import { deleteFromDB, getZippedDB, replaceDB, saveZippedDBFile, selectDB } from "adapters/mdb/db/db";
import { MDBFileTypeAdapter } from "adapters/mdb/mdbAdapter";
import { debounce } from "lodash";
import { CacheDBSchema } from "schemas/cache";
import { DBRow, DBTables } from "shared/types/mdb";
import { sanitizeSQLStatement } from "shared/utils/sanitizers";
import { Database } from "sql.js";
import { LocalCachePersister } from "../../../shared/types/persister";

/** Simpler wrapper for a file-backed cache for arbitrary metadata. */
export class LocalStorageCache implements LocalCachePersister {
    public db: Database;
    private initialized: boolean;
    public indexVersion = Date.now().toString();
    private defaultTables : DBTables;
    public constructor( public storageDBPath: string, private mdbAdapter: MDBFileTypeAdapter, types: string[]) {
        this.defaultTables = types.reduce((acc, type) => ({...acc, [type]: CacheDBSchema}), {})
    }

    // Records confirmed during this index run survive cleanup even when their
    // serialized contents were identical and the SQLite row needed no write.
    private unchanged = new Map<string, Set<string>>();
    private disposed = false;
    private writes: Promise<unknown> = Promise.resolve();

    // An Obsidian reload can start the next plugin instance before an asynchronous
    // unload finishes. Queue its initial read behind the previous instance's flush.
    private orderedIO<T>(operation: () => Promise<T>) {
        const locks = globalThis.navigator?.locks;
        if (locks) {
            const vault = this.mdbAdapter.plugin.app.vault.getName();
            return locks.request(`ai-reader:${vault}:${this.storageDBPath}`, operation);
        }
        return this.writes.then(operation);
    }

    public unload() {
        if (this.disposed) return this.writes;
        this.disposed = true;
        this.debounceSaveSpaceDatabase.flush();
        this.initialized = false;
        this.db?.close();
        this.unchanged.clear();
        return this.writes;
    }
    public async initialize () {

        const db = await this.orderedIO(async () => getZippedDB(this.mdbAdapter, await this.mdbAdapter.sqlJS(), this.storageDBPath));
        if (this.disposed) {
            db.close();
            return;
        }
        this.db = db;
        const tables = this.db.exec("SELECT name FROM sqlite_schema WHERE type = 'table'");
        const existing = new Set((tables[0]?.values ?? []).map(row => String(row[0])));
        const missing = Object.entries(this.defaultTables).filter(([name]) => !existing.has(name));
        if (missing.length) replaceDB(this.db, Object.fromEntries(missing));
        this.initialized = true;
    }

    public isInitialized() {
        return this.initialized;
    }
public reset() {
    if (!this.initialized) return;
    this.unchanged.clear();
    replaceDB(this.db, this.defaultTables);
    this.debounceSaveSpaceDatabase();
}
    /** Store file metadata by path. */
    public async store(path: string, cache: string, type: string): Promise<void> {
        if (!this.initialized) return;
        if (!this.db) return;

        if (!Object.prototype.hasOwnProperty.call(this.defaultTables, type)) return;
        this.db.run(`INSERT INTO "${type}" (path, cache, version) VALUES (?, ?, ?)
            ON CONFLICT(path) DO UPDATE SET cache = excluded.cache, version = excluded.version
            WHERE cache IS NOT excluded.cache`, [path, cache, this.indexVersion]);
        if (this.db.getRowsModified()) {
            this.debounceSaveSpaceDatabase();
        } else {
            let paths = this.unchanged.get(type);
            if (!paths) {
                paths = new Set<string>();
                this.unchanged.set(type, paths);
            }
            paths.add(path);
        }
    }
    public async remove(path: string, type: string): Promise<void> {
        if (!this.initialized || !this.db) return;
        this.unchanged.get(type)?.delete(path);
        deleteFromDB(this.db, type, `path='${sanitizeSQLStatement(path)}'`);
        if (this.db.getRowsModified()) this.debounceSaveSpaceDatabase();
    }
    public cleanType(type: string) {
        if (!this.initialized || !this.db || !Object.prototype.hasOwnProperty.call(this.defaultTables, type)) return;
        const confirmed = this.unchanged.get(type);
        if (!confirmed?.size) {
            deleteFromDB(this.db, type, `version != '${this.indexVersion}'`);
            if (this.db.getRowsModified()) this.debounceSaveSpaceDatabase();
            return;
        }
        // Select only keys, never the (potentially large) serialized path metadata.
        const candidates = this.db.exec(`SELECT path FROM "${type}" WHERE version != ?`, [this.indexVersion]);
        const stale = (candidates[0]?.values ?? []).map(row => String(row[0])).filter(path => !confirmed.has(path));
        for (let i = 0; i < stale.length; i += 256) {
            const batch = stale.slice(i, i + 256);
            this.db.run(`DELETE FROM "${type}" WHERE path IN (${batch.map(() => "?").join(",")})`, batch);
        }
        if (stale.length) this.debounceSaveSpaceDatabase();
    }
    private debounceSaveSpaceDatabase = debounce(
        () => {
            if (!this.initialized) return;
            const snapshot = this.db.export().buffer as ArrayBuffer;
            this.writes = this.orderedIO(() => saveZippedDBFile(this.mdbAdapter, this.storageDBPath, snapshot))
                .catch(error => this.mdbAdapter.plugin.superstate.ui.error(error));
    }, 5000,
    {
        leading: false,
      })

    /** Obtain a list of all persisted files. */
    public async loadAll(type: string): Promise<DBRow[]> {
        if (!this.initialized) return [];
        if (!this.db) return [];
        return selectDB(this.db, type)?.rows ?? []
    }

}