import _ from "lodash";
import { PathCache } from "shared/types/caches";
import { SpaceProperty, SpaceTable, SpaceTables } from "shared/types/mdb";
import { ContextState, PathState, SpaceState } from "shared/types/PathState";
import { MakeMDSettings } from "shared/types/settings";
import { SpaceInfo } from "shared/types/spaceInfo";
import { uniq } from "shared/utils/array";

import { builtinSpaces } from "core/types/space";
import { linkContextRow, mergeContextRows, propertyDependencies, syncContextRow } from "core/utils/contexts/linkContextRow";
import { pathByJoins } from "core/utils/spaces/query";
import { ensureArray, initiateString, tagSpacePathFromTag } from "core/utils/strings";
import { builtinSpacePathPrefix, tagsSpacePath } from "shared/schemas/builtin";
import { defaultContextDBSchema, defaultContextSchemaID } from "shared/schemas/context";
import { defaultContextFields } from "shared/schemas/fields";
import { PathPropertyName } from "shared/types/context";
import { IndexMap } from "shared/types/indexMap";
import { excludePathPredicate } from "utils/hide";
import { parseLinkString, parseMultiString } from "utils/parsers";
import { pathToString } from "utils/path";
import { tagPathToTag } from "utils/tags";
import { BatchSpaceMembership, dependencyOrderedSpaces } from "./spaceMembership";



export const parseContextTableToCache = (space: SpaceInfo, mdb: SpaceTables, paths: string[], dbExists: boolean, pathsIndex: Map<string, PathState>, spacesMap: IndexMap, getFormulaContext: () => math.MathJsInstance, settings: MakeMDSettings, contextsIndex: Map<string, ContextState>, options: { force?: boolean, calculate?: boolean}) : { changed: boolean, cache: ContextState } => {

    const spaceMap : { [key: string] : { [key: string] : string[] } } = Object.create(null);

    if (!space) return {changed: false, cache: null}
    if (!mdb) {
        return {changed: false, cache: {

            path: space.path,
            schemas: [],
            outlinks: [],
            contexts: [],
            paths: [],
            contextTable: null,
            spaceMap,
            dbExists: false,
            mdb: {}
        }}
    }
    const schemas = Object.values(mdb).map(f => f.schema);
    let cols = mdb[defaultContextSchemaID]?.cols;
    if (!cols || cols.length == 0) {
        cols = defaultContextFields.rows as SpaceProperty[];
    }
    const schema = mdb[defaultContextSchemaID]?.schema ?? defaultContextDBSchema;
    const spacePath = pathsIndex.get(space.path);
    const members = mergeContextRows(paths, mdb[defaultContextSchemaID]?.rows ?? [], pathsIndex, spacePath);
    let rows = members.rows.map(row => syncContextRow(pathsIndex, row, cols, spacePath));
    if (options?.calculate && rows.length) {
      const dependencies = propertyDependencies(cols);
      rows = rows.map(row => linkContextRow(getFormulaContext, pathsIndex, contextsIndex, spacesMap, row, cols, spacePath, settings, dependencies));
    }

    const contextTable : SpaceTable =  {
        schema,
        cols, 
        rows: rows
    } as SpaceTable;

    const contextCols = contextTable.cols?.filter(f => f.type.startsWith('context')) ?? [];
    const linkCols = contextTable.cols?.filter(f => f.type.startsWith('link')) ?? [];
    const contexts = uniq(contextCols.map(f => f.value))
    const outlinks = new Set<string>();
    for (const col of contextCols) spaceMap[col.name] = Object.create(null);
    for (const row of rows) {
      for (const col of contextCols) {
        const entries = spaceMap[col.name];
        for (const value of parseMultiString(row[col.name])) {
          (entries[value] ??= []).push(row[PathPropertyName]);
          outlinks.add(parseLinkString(value));
        }
      }
      for (const col of linkCols) {
        for (const value of parseMultiString(row[col.name])) outlinks.add(parseLinkString(value));
      }
    }
    mdb[defaultContextSchemaID] = contextTable;
    const cache : ContextState = {
        contextTable,
        path: space.path,
        contexts: contexts,
        outlinks: [...outlinks],
        paths: members.paths,
        schemas,
        spaceMap,
        dbExists,
        mdb
    }
    let changed = false;
    if (!_.isEqual(contextTable, mdb[defaultContextSchemaID])) {

        changed = true;
    }
    return {changed, cache}
}


export const parseAllMetadata = (fileCache: Map<string, PathCache>, settings: MakeMDSettings, spacesCache: Map<string, SpaceState>,  oldCache: Map<string, PathState>) : {[key: string]: { changed: boolean, cache: PathState }} => {
    const cache : {[key: string]: { changed: boolean, cache: PathState }} = Object.create(null);
    const membership = new BatchSpaceMembership(spacesCache);
    for (const [path, _pathCache] of fileCache) {
        const cachePath = settings.enableFolderNote ? spacesCache.get(path)?.space.notePath ?? path : path;
        const isFolderNote = settings.enableFolderNote && spacesCache.has(path);
        
        let pathCache = fileCache.get(cachePath) ?? _pathCache;
        if (!pathCache)
            continue;

        if (isFolderNote && pathCache !== _pathCache) {
            // The note also has its own entry later in this same batch.
            pathCache = {...pathCache, file: _pathCache.file, parent: _pathCache.parent,
                subtype: _pathCache.subtype, type: _pathCache.type, contentTypes: _pathCache.contentTypes};
        }
        const parent = _pathCache?.parent ?? '';
        const type = _pathCache?.type ?? '';
        const subtype = _pathCache?.subtype ?? '';
        const name = spacesCache.has(path) ? spacesCache.get(path).space.name : _pathCache?.label?.name;
        const oldMetadata = oldCache?.get(path);
        const {changed, cache: metadata} = parseMetadata(path, settings, spacesCache, pathCache, name, type, subtype, parent, oldMetadata, membership);
        cache[path] = { changed, cache: metadata };
    }
    return cache;

}

export const parseMetadata = (
  path: string,
  settings: MakeMDSettings,
  spacesCache: Map<string, SpaceState>,
  pathCache: PathCache,
  name: string,
  type: string,
  subtype: string,
  parent: string,
  oldMetadata: PathState,
  membership?: BatchSpaceMembership,
): { changed: boolean; cache: PathState } => {
  if (!pathCache) return { changed: false, cache: null };
    const defaultSticker = (
        sticker: string,
        type: string,
    subtype: string,
        path: string,
      ): string => {
        if (sticker?.length > 0) return sticker;
        if (sticker?.length > 0) return sticker;
        if (type == 'space')
        {
            if (path == 'Spaces/Home') return 'ui//home';
            if (path == "/") return 'ui//vault';
            if (path.startsWith('spaces://')) return "ui//tags";
            return "ui//folder";
        }
    return 'ui//file';
      };

  const cache: PathState = {
    label: pathCache?.label,
    path,
    name: pathCache?.label?.name ?? pathToString(path),
    readOnly: pathCache?.readOnly,
  };

    const tags : string[] = [];
    const fileTags : string[] = pathCache?.tags?.filter(f => f).map(f => f.toLowerCase()) ?? [];
    let hidden = excludePathPredicate(settings, path);
    if (path.startsWith(builtinSpacePathPrefix)) {
        const builtin = path.replace(builtinSpacePathPrefix, '');
        hidden = builtinSpaces[builtin]?.hidden;
        cache.readOnly = builtinSpaces[builtin]?.readOnly;
    }
  const getTagsFromCache = (
    map: Map<string, SpaceState>,
    spaces: string[],
    seen = new Set(),
  ) => {
    const keys: string[] = [];
        
    for (const space of spaces) {
        const valList = (map.get(space)?.contexts as string[] ?? []).filter(f => f).map(f => f.toLowerCase());

      for (const key of valList) {
        // If the current key is already seen, skip it to prevent infinite loops
        if (seen.has(key)) continue;

        // Check if any value from valuesList exists in the current key's value list

            keys.push(key);
            seen.add(key); // Mark the key as seen

            // Recursively search for this key in the map
        keys.push(...getTagsFromCache(map, [tagSpacePathFromTag(key)], seen));
      }
    }
    return keys;
  };
  
    if (spacesCache.has(parent)) {
        for (const def of spacesCache.get(parent).contexts ?? []) {
            tags.filter(f => f).push(def.toLowerCase());
        }
    }

  tags.push(...fileTags);

  const aliases = pathCache?.property
    ? ensureArray(pathCache.property[settings.fmKeyAlias])
    : [];
  const parentDefaultSticker = spacesCache.get(parent)?.metadata?.defaultSticker;
  const sticker = defaultSticker(
    initiateString(pathCache?.label?.sticker, parentDefaultSticker),
    type,
    subtype,
    path,
  );
  // A note's color is its own explicit label color only. Do NOT inherit the
  // parent space's defaultColor: a fresh note has no label.color, so inheriting
  // silently colors every new note (typically theme red) with no UI to clear it
  // (#548 sibling report / Discord A5). Sticker inheritance above is intentional;
  // color inheritance was an unintended regression (cf18d3a9).
  const color = pathCache?.label?.color ?? '';
    
  const outlinks = pathCache?.resolvedLinks ?? [];
  const spaceNames = [];
    let isSpaceNote = false;
    let spacePath;
  const pathState: PathState = {
        ...cache,
        name,
        tags: uniq(tags),
    type,
        subtype,
        parent,
        label: {
            name: settings.spacesUseAlias && aliases?.length > 0 ? aliases[0] : name,
            sticker,
            color,
            cover: pathCache?.label?.cover ?? '',
            preview: pathCache?.label?.preview ?? '',
            thumbnail: pathCache?.label?.thumbnail ?? '',
        },
        
        metadata: {
            ...pathCache,
        },
    outlinks,
  };

  const spaces: string[] = [];
  const linkedSpaces: string[] = [];
  const liveSpaces: string[] = [];
    if (subtype == 'tag') {
    spaces.push(tagsSpacePath);
    }
    for (const s of tags) {
    spaces.push(tagSpacePathFromTag(s));
    spaceNames.push(s);
    }
  const candidates = membership?.matching(path, parent) ?? dependencyOrderedSpaces(spacesCache);
  for (const [key, space] of candidates) {
    if (space.space.notePath === path && space.path !== path) {
      isSpaceNote = true;
      spacePath = space.path;
      if (settings.enableFolderNote) hidden = true;
    }
    if (subtype !== 'tag' && subtype !== 'default' && space.space.path === parent) {
      spaces.push(key);
      spaceNames.push(space.name);
      continue;
    }
    if (space.metadata?.joins?.length && pathByJoins(space.metadata.joins, {...pathState, spaces}, space.properties)) {
      spaces.push(key);
      spaceNames.push(space.name);
      liveSpaces.push(key);
      continue;
    }
    const linked = membership ? membership.linksTo(path, key) : !!path && space.metadata?.links?.includes(path);
    if (linked) {
      if (subtype !== 'md' && subtype !== 'folder' && space.type === 'tag') tags.push(tagPathToTag(space.path));
      spaces.push(key);
      spaceNames.push(space.name);
      linkedSpaces.push(key);
    }
  }

  const newTags = getTagsFromCache(spacesCache, spaces);
  spaces.push(...newTags.map((f) => tagSpacePathFromTag(f)));
  spaceNames.push(...newTags);
    
  pathState.tags.push(...newTags);
  if (isSpaceNote) {
            pathState.metadata.spacePath = spacePath;
        }
  const metadata: PathState = hidden
    ? { ...pathState, spaces: [], hidden }
    : {
        ...pathState,
        tags: uniq(tags),
        spaces: uniq(spaces).filter(f => f != path),
        linkedSpaces,
        liveSpaces,
        spaceNames,
        hidden,
      };
    let changed = true;

    if (oldMetadata && _.isEqual(metadata, oldMetadata)) {
        changed = false;
    }
  return { changed, cache: metadata };
};
