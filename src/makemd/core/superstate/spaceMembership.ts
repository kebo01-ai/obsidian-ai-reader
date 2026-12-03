import type { SpaceState } from "shared/types/PathState";

type Entry = [string, SpaceState];

/** Context joins can refer to membership in an earlier space. Keep the existing
 * dependency-first traversal order, including insertion order for dependency cycles. */
export function dependencyOrderedSpaces(spaces: Map<string, SpaceState>): Entry[] {
    const ordered: Entry[] = [];
    const seen = new Set<string>();
    const visit = (path: string, space: SpaceState) => {
        if (seen.has(path)) return;
        seen.add(path);
        for (const key of space.dependencies ?? []) {
            const dependency = spaces.get(key);
            if (dependency) visit(key, dependency);
        }
        ordered.push([path, space]);
    };
    for (const [key, space] of spaces) visit(key, space);
    return ordered;
}

/** The worker owns this index for one vault snapshot. A single-file reload uses
 * the ordinary ordered traversal without building a vault-wide reverse index. */
export class BatchSpaceMembership {
    private readonly ordered: Entry[];
    private readonly folderNotes = new Map<string, number[]>();
    private readonly parents = new Map<string, number[]>();
    private readonly joinRoots = new Map<string, number[]>();
    private readonly linked = new Map<string, Map<string, number>>();

    constructor(spaces: Map<string, SpaceState>) {
        this.ordered = dependencyOrderedSpaces(spaces);
        const add = (map: Map<string, number[]>, key: string, i: number) => {
            if (key == null) return;
            const values = map.get(key);
            if (values) values.push(i);
            else map.set(key, [i]);
        };
        this.ordered.forEach(([key, space], i) => {
            add(this.parents, space.space.path, i);
            add(this.folderNotes, space.space.notePath, i);
            for (const join of space.metadata?.joins ?? []) add(this.joinRoots, join.path, i);
            for (const path of space.metadata?.links ?? []) {
                if (!path) continue;
                const spaces = this.linked.get(path);
                if (spaces) spaces.set(key, i);
                else this.linked.set(path, new Map([[key, i]]));
            }
        });
    }

    linksTo(path: string, key: string) {
        return this.linked.get(path)?.has(key);
    }

    matching(path: string, parent: string): Entry[] {
        const result = new Set(this.folderNotes.get(path));
        const add = (positions?: Iterable<number>) => {
            if (positions) for (const i of positions) result.add(i);
        };
        add(this.parents.get(parent));
        add(this.linked.get(path)?.values());
        add(this.joinRoots.get('/'));
        // pathByJoins accepts '/' or an ancestor followed by '/'; leave its
        // recursive, property and context predicates to the normal evaluator.
        for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
            add(this.joinRoots.get(path.slice(0, i)));
        }
        return [...result].sort((a, b) => a - b).map(i => this.ordered[i]);
    }
}
