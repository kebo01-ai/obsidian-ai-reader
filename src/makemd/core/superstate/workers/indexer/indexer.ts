import { searchDocuments } from "../search/pathSearch";
import { stringifyJob } from "core/utils/superstate/serializer";
import type { Superstate } from "makemd-core";
import type { WorkerJobType } from "shared/types/PathState";
import type { BatchContextWorkerPayload, ContextWorkerPayload, PathWorkerPayload } from "./impl";
// @ts-ignore The inline-worker esbuild loader supplies the default constructor.
import SuperstateWorker from "./indexer.worker";

interface Slot {
    worker?: Worker;
    job?: WorkerJobType;
}

type Waiter = { resolve: (value: any) => void; reject: (error: unknown) => void };

export class Indexer {
    private slots: Slot[] = [];
    private queue: WorkerJobType[] = [];
    private waiting = new Map<string, Waiter[]>();
    private disposed = false;

    constructor(private numWorkers: number, private cache: Superstate) {}

    public dispose() {
        this.disposed = true;
        for (const slot of this.slots) {
            slot.job = undefined;
            slot.worker?.terminate();
        }
        for (const callers of this.waiting.values()) {
            for (const caller of callers) caller.resolve(undefined);
        }
        this.waiting.clear();
        this.queue.length = this.slots.length = 0;
    }

    public reload<T>(job: WorkerJobType): Promise<T | undefined> {
        if (this.disposed) return Promise.resolve(undefined);
        const key = stringifyJob(job);
        return new Promise((resolve, reject) => {
            const callers = this.waiting.get(key);
            if (callers) {
                callers.push({resolve, reject});
                return;
            }
            this.waiting.set(key, [{resolve, reject}]);
            let slot = this.slots.find(candidate => !candidate.job);
            if (!slot && this.slots.length < this.numWorkers) {
                slot = {};
                this.slots.push(slot);
            }
            if (slot) void this.start(slot, job);
            else this.queue.push(job);
        });
    }

    private async start(slot: Slot, job: WorkerJobType) {
        // Reserve before awaiting filesystem reads. Only this job may release the slot.
        slot.job = job;
        try {
            if (!slot.worker) slot.worker = new SuperstateWorker();
            const worker = slot.worker;
            worker.onmessage = ({data}) => this.finish(slot, job, data.result, data.result?.$error);
            const failed = (error: string) => {
                if (slot.job !== job) return;
                worker.terminate();
                slot.worker = undefined;
                this.finish(slot, job, undefined, error);
            };
            worker.onerror = event => failed(event.message || "Indexer worker failed");
            worker.onmessageerror = () => failed("Invalid indexer response");
            const payload = await this.payloadFor(job);
            if (slot.job === job) worker.postMessage({job, payload});
        } catch (error) {
            this.finish(slot, job, undefined, error);
        }
    }

    private finish(slot: Slot, job: WorkerJobType, result?: unknown, error?: unknown) {
        if (slot.job !== job) return;
        const key = stringifyJob(job);
        const callers = this.waiting.get(key) ?? [];
        this.waiting.delete(key);
        slot.job = undefined;
        for (const caller of callers) {
            if (error != null) caller.reject(error);
            else caller.resolve(result);
        }
        const next = this.queue.shift();
        if (next) void this.start(slot, next);
    }

    private async payloadFor(job: WorkerJobType) {
        const {spaceManager, spacesIndex, settings, pathsIndex, contextsIndex, spacesMap} = this.cache;
        switch (job.type) {
            case 'index':
                return {documents: searchDocuments(pathsIndex)};
            case 'paths':
                return {settings, spacesCache: spacesIndex, pathCache: await spaceManager.allCaches(), oldMetadata: pathsIndex};
            case 'path': {
                const state = spacesIndex.get(job.path);
                const space = state?.space;
                const folderNote = space && settings.enableFolderNote && await spaceManager.pathExists(space.notePath);
                const path = folderNote ? space.notePath : space?.defPath ?? job.path;
                let pathMetadata = await spaceManager.readPathCache(path);
                if (!pathMetadata && path !== job.path) pathMetadata = await spaceManager.readPathCache(job.path);
                if (folderNote && pathMetadata) {
                    const folder = await spaceManager.readPathCache(job.path);
                    if (folder) {
                        pathMetadata = {...pathMetadata, file: folder.file, parent: folder.parent,
                            subtype: folder.subtype, type: folder.type, contentTypes: folder.contentTypes};
                    }
                }
                return {
                    path: job.path, settings, spacesCache: spacesIndex, pathMetadata,
                    name: space?.name ?? pathMetadata?.label?.name, parent: await spaceManager.parentPathForPath(job.path),
                    type: state ? 'space' : pathMetadata?.type, subtype: state?.type ?? pathMetadata?.subtype,
                    oldMetadata: pathsIndex.get(job.path),
                } satisfies PathWorkerPayload;
            }
            case 'context': {
                const space = spacesIndex.get(job.path)?.space;
                const dbExists = space?.path && await spaceManager.contextInitiated(space.path);
                return {
                    space, dbExists, mdb: space?.path ? await spaceManager.readAllTables(space.path) : null,
                    paths: [...spacesMap.getInverse(job.path)], settings, pathsIndex, options: job.payload,
                    ...(job.payload?.calculate ? {spacesMap, contextsIndex} : {}),
                } satisfies ContextWorkerPayload;
            }
            case 'contexts': {
                const map: BatchContextWorkerPayload["map"] = new Map();
                for (const state of this.cache.allSpaces()) {
                    if (this.disposed) return;
                    if (state.type === 'default') continue;
                    const space = state.space;
                    const dbExists = await spaceManager.contextInitiated(space.path);
                    const mdb = await spaceManager.readAllTables(space.path);
                    map.set(space.path, {space, mdb, dbExists, paths: [...spacesMap.getInverse(space.path)]});
                }
                return {map, pathsIndex, settings} satisfies BatchContextWorkerPayload;
            }
            default:
                throw new Error(`Unknown index job: ${job.type}`);
        }
    }
}
