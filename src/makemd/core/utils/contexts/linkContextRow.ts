import { parseFieldValue, parseFlexValue } from "core/schemas/parseFieldValue";
import { resolvePath } from "core/superstate/utils/path";
import type { ConstantNode, FunctionNode } from "mathjs";
import { formulaMath } from "../formula/context";
import { PathPropertyName } from "shared/types/context";
import { IndexMap } from "shared/types/indexMap";
import { DBRow, DBRows, SpaceProperty } from "shared/types/mdb";
import { ContextState, PathState } from "shared/types/PathState";
import { MakeMDSettings } from "shared/types/settings";
import { FilterGroupDef } from "shared/types/spaceDef";
import { uniq } from "shared/utils/array";
import { serializeMultiString } from "utils/serializers";
import { parseMultiString, parseProperty } from "../../../utils/parsers";
import { runFormulaWithContext } from "../formula/parser";
import { calculateAggregate } from "./predicate/aggregates";
import { filterReturnForCol } from "./predicate/filter";



export const linkContextProp = (
  propType: string,
  rows: string,
  contextTableRows: DBRows
) => {
  const contextRows = contextTableRows.filter((f) =>
    parseMultiString(rows).includes(f[PathPropertyName])
  );
  return serializeMultiString(uniq(contextRows.map((f) => f[propType]).filter((f) => f)));
};


export const propertyDependencies = (fields: SpaceProperty[]) => {
  const graph = new Map<string, Set<string>>();
  fields.filter((f) => f.type == "fileprop" || f.name.toLowerCase().startsWith('tags')).forEach((f) => {
    const { value } = parseFieldValue(f.value, f.type);
    // Only expressions containing the identifier can contribute prop(...) edges.
    // Fields without edges are still added in the final visit below.
    if (typeof value !== "string" || !value.includes("prop")) return;
    const localDependencies = []
  try {
    const deps = formulaMath().parse(value).filter((f) => f.type == 'FunctionNode').filter(f => (f as FunctionNode).fn.name == 'prop' && (f as FunctionNode).args[0].type == 'ConstantNode').map(f => ((f as FunctionNode).args[0] as ConstantNode)?.value as unknown as string)
    localDependencies.push(...deps)
  }
  catch (e) {
  }
    

    const key = f.name
    if (!graph.has(key)) {
      graph.set(key, new Set());
  }
  for (const dep of localDependencies) {
      const depStr = dep; // Using the last part as the key
      if (depStr === key) continue; // Skip self dependencies
  
      // Add an edge from key to the dependency
      graph.get(key)!.add(depStr);
  }
})
const visited: Set<string> = new Set();
    const result: string[] = [];
    const temp: Set<string> = new Set();
  const visit = (key: string) => {
    if (temp.has(key)) throw new Error('Circular dependency detected');
    if (!visited.has(key)) {
        temp.add(key);
        const edges = graph.get(key) || new Set();
        
        for (const dep of edges) {
            visit(dep);
        }
        visited.add(key);
        temp.delete(key);
        result.push(key);
    }
  };

  for (const key of fields) {
      if (!visited.has(key.name)) {
          visit(key.name);
      }
  }
  return result;
}

export const syncContextRow = ( 
  paths: Map<string, PathState>,
  _row: DBRow,
  fields: SpaceProperty[],
  path: PathState,
  ) => {
    if (!path) return _row
const resolvedPath = resolvePath(_row[PathPropertyName], path?.path, (spacePath) => paths.get(spacePath)?.type == 'space');
  

  const frontmatter = (paths.get(resolvedPath)?.metadata?.property ?? {});
  
  const filteredFrontmatter = Object.keys(frontmatter).filter(f => fields.some(g => g.name == f) && f != PathPropertyName).reduce((p, c) => ({ ...p, [c]: parseProperty(c, frontmatter[c]) }), {})
  
  const tagData : Record<string, string> = {};
  const tagField = fields.find(f => f.name?.toLowerCase() == 'tags');
  if (tagField) {
    tagData[tagField.name] = serializeMultiString([...(paths.get(resolvedPath)?.tags ?? [])]) 
  }
  return {
        ..._row,
    
    ...filteredFrontmatter,
    ...tagData,
  }
}

/** Preserve the database's ranked rows and resolve relative references only once per row. */
export const mergeContextRows = (paths: string[], rows: DBRows, pathStates: Map<string, PathState>, space: PathState) => {
  const members = new Set(paths);
  const ordered = new Set<string>();
  const merged: DBRows = [];
  for (const row of rows) {
    const path = resolvePath(row[PathPropertyName], space?.path, key => pathStates.get(key)?.type === 'space');
    if (!members.has(path)) continue;
    ordered.add(path);
    merged.push(row);
  }
  for (const path of members) {
    if (ordered.has(path)) continue;
    ordered.add(path);
    merged.push({[PathPropertyName]: path});
  }
  return {rows: merged, paths: [...ordered]};
};
// A table calculation reads a snapshot of mutable context rows. Drop every index when it ends.
class TableRelations {
  private incoming = new Map<DBRows, Map<string, Map<string, string[]>>>();
  private files = new Map<DBRows, Map<string, DBRow> | null>();

  backlinks(rows: DBRows, field: string, path: string): string[] {
    let byField = this.incoming.get(rows);
    if (!byField) this.incoming.set(rows, byField = new Map());
    let bySource = byField.get(field);
    if (!bySource) {
      bySource = new Map();
      for (const row of rows) {
        const target = row[PathPropertyName];
        if (!target) continue;
        for (const source of parseMultiString(row[field])) {
          const targets = bySource.get(source);
          if (targets) targets.push(target);
          else bySource.set(source, [target]);
        }
      }
      byField.set(field, bySource);
    }
    return bySource.get(path) ?? [];
  }

  rowForPath(rows: DBRows, path: string): DBRow | undefined {
    let byPath = this.files.get(rows);
    if (byPath === undefined) {
      byPath = new Map();
      for (const row of rows) {
        const file = row[PathPropertyName];
        // Older imported tables may contain numeric file IDs and use loose matching.
        if (typeof file !== "string") {
          byPath = null;
          break;
        }
        if (!byPath.has(file)) byPath.set(file, row);
      }
      this.files.set(rows, byPath);
    }
    return byPath ? byPath.get(path) : rows.find(row => row[PathPropertyName] == path);
  }
}

export function linkContextRows(
  getFormulaContext: () => math.MathJsInstance, paths: Map<string, PathState>,
  contextsMap: Map<string, ContextState>, spaceMap: IndexMap, rows: DBRows,
  fields: SpaceProperty[], path: PathState, settings: MakeMDSettings
) {
  const dependencies = propertyDependencies(fields);
  const relations = rows.length > 1 ? new TableRelations() : undefined;
  return rows.map(row => linkContextRow(getFormulaContext, paths, contextsMap, spaceMap,
    row, fields, path, settings, dependencies, relations));
}

export const linkContextRow = (
  getFormulaContext: () => math.MathJsInstance,
  paths: Map<string, PathState>,
  contextsMap: Map<string, ContextState>,
  spaceMap: IndexMap,
  _row: DBRow,
  fields: SpaceProperty[],
  path: PathState,
  settings: MakeMDSettings,
  dependencies?: string[],
  relations?: TableRelations
) => {
  if (!_row) return {}
  if (!path) return _row
  const resolvedPath = resolvePath(_row[PathPropertyName], path?.path, (spacePath) => paths.get(spacePath)?.type == 'space');
  const properties = fields.reduce((p, c) => ({ ...p, [c.name]: c }), {});
    const result = dependencies ?? propertyDependencies(fields)
  
  const relationFields: DBRow = {};
  for (const field of fields) {
    if (!field.type.startsWith("context")) continue;
    const {space, field: targetField} = parseFieldValue(field.value, field.type);
    if (!space) continue;

    const multi = field.type.endsWith("multi");
    const explicit = _row[field.name];
    const targets = contextsMap.get(space)?.contextTable?.rows;
    let matches: string[] = [];
    const hasExplicit = explicit?.length > 0;
    if (targets?.length && (multi || !hasExplicit)) {
      if (relations) {
        matches = relations.backlinks(targets, targetField, resolvedPath);
      } else {
        for (const target of targets) {
          if (parseMultiString(target[targetField]).includes(resolvedPath) && target[PathPropertyName]) {
            matches.push(target[PathPropertyName]);
            if (!multi) break;
          }
        }
      }
    }
    relationFields[field.name] = multi
      ? serializeMultiString(uniq([...parseMultiString(explicit), ...matches]))
      : hasExplicit ? explicit : matches[0] ?? "";
  }
  const aggregateFields = fields.filter((f) => f && (f.type == "aggregate")).reduce((p, c) => {
    const fieldValue = parseFieldValue(c.value, c.type);
    // Resolve space path if it exists
    if (fieldValue.space) {
      fieldValue.space = resolvePath(fieldValue.space, path?.path, (spacePath) => paths.get(spacePath)?.type == 'space');
    }
    
    const values = rowsForAggregate(fieldValue, fields, spaceMap, _row, contextsMap, relationFields, path, relations)
    
    if (!values) return p;
    
    // Get the actual column definition for the field being aggregated
    let fieldCol: SpaceProperty = null;
    if (fieldValue.schema) {
      // Space-based aggregate
      const contextData = contextsMap.get(fieldValue.space || path?.path);
      fieldCol = contextData?.mdb?.[fieldValue.schema]?.cols?.find(col => col.name === fieldValue.field);
    } else if (fieldValue.ref == '$items') {
      // Items aggregate
      fieldCol = contextsMap.get(_row[PathPropertyName])?.contextTable?.cols?.find(col => col.name === fieldValue.field);
    } else {
      // Reference-based aggregate
      const refField = fields.find(f => f.name == fieldValue.ref);
      if (refField) {
        const refFieldValue = parseFieldValue(refField.value, refField.type);
        const spacePath = refFieldValue?.space;
        if (spacePath) {
          fieldCol = contextsMap.get(spacePath)?.contextTable?.cols?.find(col => col.name === fieldValue.field);
        }
      }
    }

    
    if (!fieldCol) {
      // If we can't find the column definition, create a basic one
      fieldCol = { name: fieldValue.field, type: 'text' } as SpaceProperty;
    }
    
    
    const value = calculateAggregate(
      settings,
      values,
      fieldValue.fn,
      fieldCol
    );
        
    return {
      ...p, [c.name]: value
    };
  }, {});

  
  const flexFields : DBRow = fields.filter(f => f.type == 'flex').reduce((p, c) => {
    const flexValue = parseFlexValue(_row[c.name]);
    let value = flexValue.value;
    const config = flexValue.config;
    const type = flexValue.type;
    if (type == 'fileprop') {
      const expression = config?.value;
      value = typeof expression === "string" && expression.trim()
        ? runFormulaWithContext(getFormulaContext(), paths, spaceMap, expression, properties, {..._row, ...p}, path)
        : "";
    }
    if (type == 'aggregate') {
      const fieldValue = config;
      // Resolve space path if it exists
      if (fieldValue.space) {
        fieldValue.space = resolvePath(fieldValue.space, path?.path, (spacePath) => paths.get(spacePath)?.type == 'space');
      }
      const values = rowsForAggregate(fieldValue, fields, spaceMap, _row, contextsMap, relationFields, path, relations)
      if (!values) return p;
      
      // Get the actual column definition for the field being aggregated
      let fieldCol: SpaceProperty = null;
      if (fieldValue.schema) {
        // Space-based aggregate
        const contextData = contextsMap.get(fieldValue.space || path?.path);
        fieldCol = contextData?.mdb?.[fieldValue.schema]?.cols?.find(col => col.name === fieldValue.field);
      } else if (fieldValue.ref == '$items') {
        // Items aggregate
        fieldCol = contextsMap.get(_row[PathPropertyName])?.contextTable?.cols?.find(col => col.name === fieldValue.field);
      } else {
        // Reference-based aggregate
        const refField = fields.find(f => f.name == fieldValue.ref);
        if (refField) {
          const refFieldValue = parseFieldValue(refField.value, refField.type);
          const spacePath = refFieldValue?.space;
          if (spacePath) {
            fieldCol = contextsMap.get(spacePath)?.contextTable?.cols?.find(col => col.name === fieldValue.field);
          }
        }
      }
      
      if (!fieldCol) {
        // If we can't find the column definition, create a basic one
        fieldCol = { name: fieldValue.field, type: 'text' } as SpaceProperty;
      }
      
      value = calculateAggregate(
        settings,
        values,
        config?.fn,
        fieldCol
      );
    }
    return {
      ...p,
      [c.name]: JSON.stringify({
        type: type,
        value: value,
        config: config,
      }),
    };
  }, {})
  const formulaFields = result.map(f => fields.find(g => g.name == f) as SpaceProperty).filter((f) => f && (f.type == "fileprop")).reduce((p, c) => {
    
    const {value} = parseFieldValue(c.value, c.type);
    const evaluated = typeof value === "string" && value.trim()
      ? runFormulaWithContext(getFormulaContext(), paths, spaceMap, value, properties,
          {..._row, ...relationFields, ...aggregateFields, ...flexFields, ...p}, path, true)
      : "";
    return {...p, [c.name]: evaluated};
  }, {});
  return {
    ..._row,

    ...formulaFields,
    ...relationFields,
    ...aggregateFields,
    ...flexFields,
  };
};

const rowsForAggregate = (fieldValue: Record<string, any>, fields: SpaceProperty[], spaceMap: IndexMap, _row: Record<string, string>, contextsMap: Map<string, ContextState>, relationFields: Record<string, string>, pathState: PathState, relations?: TableRelations) => {
  let rows = [];
    const column = fieldValue?.field;
    
    // Handle space-based aggregates
    if (fieldValue.space && fieldValue.schema) {
        const contextData = contextsMap.get(fieldValue.space);
        rows = contextData?.mdb?.[fieldValue.schema]?.rows ?? [];
        
    } else if (fieldValue.schema) {
        rows = (contextsMap.get(pathState?.path)?.mdb[fieldValue.schema]?.rows ?? []);
    } else if (fieldValue?.ref == '$items') {
      rows = (contextsMap.get(_row[PathPropertyName])?.contextTable?.rows ?? []);
    } else {
      const refField = fields.find(f => f.name == fieldValue?.ref);
      if (!refField) 
        return null;
      const refFieldValue = parseFieldValue(refField.value, refField.type);
      const spacePath = refFieldValue?.space;
      
      
      if (!spacePath || !column) {
        return null;
      }
      
      const propValues = parseMultiString(relationFields[refField.name]);
      
      const targets = contextsMap.get(spacePath)?.contextTable?.rows;
      rows = propValues.map(file => targets && (relations
        ? relations.rowForPath(targets, file)
        : targets.find(row => row[PathPropertyName] == file)));
    }

    // Apply filters if they exist
    if (fieldValue.filters && fieldValue.filters.length > 0) {
      const cols = fieldValue.schema 
        ? contextsMap.get(fieldValue.space || pathState?.path)?.mdb?.[fieldValue.schema]?.cols
        : fieldValue.ref == '$items' 
          ? contextsMap.get(_row[PathPropertyName])?.contextTable?.cols
          : (() => {
              const refField = fields.find(f => f.name == fieldValue?.ref);
              if (!refField) return [];
              const refFieldValue = parseFieldValue(refField.value, refField.type);
              return contextsMap.get(refFieldValue?.space)?.contextTable?.cols;
            })();
      
      if (cols) {
        rows = filterRowsByGroups(rows, fieldValue.filters, cols, {});
      }
      
    }

    return rows.map((f) => f?.[column] ?? '')
}

// Helper function to filter rows by filter groups
const filterRowsByGroups = (rows: DBRow[], filterGroups: FilterGroupDef[], cols: SpaceProperty[], properties: Record<string, any>) => {
  
  return rows.filter(row => {
    return filterGroups.every((group) => {
      const filters = group.filters || [];
      
      if (group.type === 'any') {
        // OR logic - at least one filter must pass
        return filters.length === 0 || filters.some((filter) => {
          const col = cols.find(c => c.name === filter.field);
          return col ? filterReturnForCol(col, filter, row, properties) : true;
        });
      } else {
        // AND logic - all filters must pass
        return filters.every((filter) => {
          const col = cols.find(c => c.name === filter.field);
          return col ? filterReturnForCol(col, filter, row, properties) : true;
        });
      }
    });
  });
}