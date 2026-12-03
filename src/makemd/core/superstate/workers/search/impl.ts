

import { pathByDef } from "core/utils/spaces/query";
import { PathState } from "shared/types/PathState";
import { FilterGroupDef } from "shared/types/spaceDef";

export function searchPath (payload: { queries: FilterGroupDef[], pathsIndex: Map<string, PathState>, count: number}) {
    const { queries, pathsIndex, count } = payload;
    const paths = [];

    for (const [k, f] of pathsIndex) {
      if (!f.hidden && pathByDef(queries, f, {}, true)) {
        paths.push(f);
      }
    }
    return paths.slice(0, count);

}
