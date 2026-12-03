import Fuse from "fuse.js";
import type { PathState } from "shared/types/PathState";

const keys = [{name: 'name', weight: 2}, 'path', 'label.preview', {name: 'spaceNames', weight: 0.5}];

export function searchDocuments(paths: Map<string, PathState>) {
    const documents: {path: string; name?: string; spaceNames?: string[]; label: {preview?: string}}[] = [];
    for (const item of paths.values()) {
        if (item.hidden === false) documents.push({
            path: item.path, name: item.name, spaceNames: item.spaceNames,
            label: {preview: item.label?.preview},
        });
    }
    return documents;
}

export function indexVisiblePaths(items: ReturnType<typeof searchDocuments>) {
    return {documents: items.map(({path}) => ({path})), index: Fuse.createIndex(keys, items).toJSON()};
}

export type PathSearchSnapshot = ReturnType<typeof indexVisiblePaths>;

/** Fuse matches by ordinal, so retain the path order from the worker's own snapshot. */
export class PathSearch {
    private engine?: Fuse<{path: string}>;
    private dirty = true;
    private building?: Promise<void>;

    constructor(private build: () => Promise<PathSearchSnapshot | undefined>) {}

    invalidate = () => { this.dirty = true; };

    async search(query: string, paths: Map<string, PathState>, count: number) {
        if (this.dirty && !this.building) {
            this.dirty = false;
            this.building = this.build().then(snapshot => {
                if (snapshot) {
                    this.engine = new Fuse(snapshot.documents, {keys, threshold: 0, ignoreLocation: true},
                        Fuse.parseIndex(snapshot.index));
                }
            }).catch(error => {
                this.dirty = true;
                throw error;
            }).finally(() => { this.building = undefined; });
        }
        await this.building;
        const matches = this.engine?.search(query) ?? [];
        const result: PathState[] = [];
        for (const match of matches) {
            const path = paths.get(match.item.path);
            if (path?.hidden === false) result.push(path);
            if (result.length === count) break;
        }
        return result;
    }
}
