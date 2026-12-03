

import { parseAllMetadata, parseContextTableToCache, parseMetadata } from "core/superstate/cacheParsers";
import { indexVisiblePaths, searchDocuments } from "../search/pathSearch";
import { PathCache } from "shared/types/caches";
import { IndexMap } from "shared/types/indexMap";
import { SpaceTables } from "shared/types/mdb";
import { ContextState, PathState, SpaceState } from "shared/types/PathState";
import { MakeMDSettings } from "shared/types/settings";
import { SpaceInfo } from "shared/types/spaceInfo";

export type SearchIndexPayload = {documents: ReturnType<typeof searchDocuments>};
export type PathWorkerPayload = {path: string, settings: MakeMDSettings, spacesCache: Map<string, SpaceState>, pathMetadata: PathCache, name: string, type: string, subtype: string, parent: string, oldMetadata: PathState};
export type BatchPathWorkerPayload = {pathCache: Map<string, PathCache>, settings: MakeMDSettings, spacesCache: Map<string, SpaceState>,  oldMetadata: Map<string, PathState>};
type ContextSource = {
    space: SpaceInfo;
    paths: string[];
    mdb: SpaceTables;
    dbExists: boolean;
    options?: {force?: boolean; calculate?: boolean};
};
type ContextIndexes = {
    pathsIndex: Map<string, PathState>;
    settings: MakeMDSettings;
    // Only formula and relation evaluation needs the previous contexts and memberships.
    contextsIndex?: Map<string, ContextState>;
    spacesMap?: IndexMap;
};
export type BatchContextWorkerPayload = ContextIndexes & {map: Map<string, ContextSource>};
export type ContextWorkerPayload = ContextIndexes & ContextSource;

export function parsePath (payload: PathWorkerPayload) {
    const {path, settings, spacesCache, pathMetadata, name, type, subtype, parent, oldMetadata} = payload;
    return parseMetadata(path, settings, spacesCache, pathMetadata, name, type, subtype, parent, oldMetadata);
}

export function parseContext (payload: ContextWorkerPayload, formulas: () => math.MathJsInstance) {
    const {space, mdb, paths, dbExists, spacesMap, pathsIndex, settings, contextsIndex, options} = payload;
    return parseContextTableToCache(space, mdb, paths, dbExists, pathsIndex, spacesMap, formulas, settings, contextsIndex, options);
}

export function parseAllContexts (payload: BatchContextWorkerPayload, formulas: () => math.MathJsInstance) {
    
    const {map, pathsIndex, spacesMap, settings, contextsIndex} = payload;
    const result = new Map<string, {cache: ContextState, changed: boolean}>();
    for (const [key, value] of map) {
        result.set(key, parseContext({...value, pathsIndex, spacesMap, settings, contextsIndex}, formulas));
    }
    return result;
}

export function indexAllPaths (payload: SearchIndexPayload) {
    return indexVisiblePaths(payload.documents);
}

export function parseAllPaths (payload: BatchPathWorkerPayload) {
    const {pathCache, settings, spacesCache, oldMetadata} = payload;
    return parseAllMetadata(pathCache, settings, spacesCache, oldMetadata);
}

