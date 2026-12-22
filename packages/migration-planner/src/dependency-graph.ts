import type {
  DependencyCycle,
  DependencyGraphResult,
  ForeignKeyEdge,
  MissingParentReference,
  NormalizedSchema,
  SchemaMappingConfig,
} from '@databridge/contracts';
import { indexTables, qualifiedTableName } from '@databridge/schema-engine';

/**
 * Inspects foreign key relationships among mapped source tables, builds a
 * parent-before-child topological execution order, and detects self-references,
 * missing parent tables, and cyclic dependencies.
 */
export function buildDependencyGraph(
  sourceSchema: NormalizedSchema,
  mapping: SchemaMappingConfig,
): DependencyGraphResult {
  const srcIndex = indexTables(sourceSchema);
  const activeTables: string[] = [];
  const activeTableSet = new Set<string>();

  for (const rule of mapping.tables) {
    if (rule.ignore) continue;
    const key = qualifiedTableName(rule.sourceSchema, rule.sourceTable);
    if (!srcIndex.has(key) || activeTableSet.has(key)) continue;
    activeTableSet.add(key);
    activeTables.push(key);
  }

  const edges: ForeignKeyEdge[] = [];
  const selfReferences: ForeignKeyEdge[] = [];
  const missingParentTables: MissingParentReference[] = [];

  // Deduplicated adjacency for Kahn's topological sort: parent -> Set<child>
  const childrenByParent = new Map<string, Set<string>>();
  const inDegree = new Map<string, number>();

  for (const t of activeTables) {
    childrenByParent.set(t, new Set<string>());
    inDegree.set(t, 0);
  }

  for (const childKey of activeTables) {
    const srcTable = srcIndex.get(childKey)!;
    const colMap = new Map(srcTable.columns.map((c) => [c.name, c]));

    for (const fk of srcTable.foreignKeys) {
      const parentKey = qualifiedTableName(fk.referencedSchema, fk.referencedTable);
      const nullable = fk.columns.some((colName) => colMap.get(colName)?.nullable === true);

      const edge: ForeignKeyEdge = {
        constraintName: fk.name,
        childTable: childKey,
        childColumns: [...fk.columns],
        parentTable: parentKey,
        parentColumns: [...fk.referencedColumns],
        nullable,
      };

      if (parentKey === childKey) {
        selfReferences.push(edge);
        continue;
      }

      if (!activeTableSet.has(parentKey)) {
        missingParentTables.push({
          childTable: childKey,
          parentTable: parentKey,
          constraintName: fk.name,
        });
        continue;
      }

      edges.push(edge);

      const children = childrenByParent.get(parentKey)!;
      if (!children.has(childKey)) {
        children.add(childKey);
        inDegree.set(childKey, (inDegree.get(childKey) ?? 0) + 1);
      }
    }
  }

  // Deterministic Kahn's topological sort (alphabetical tie-breaker)
  const ready = activeTables.filter((t) => (inDegree.get(t) ?? 0) === 0).sort();
  const orderedTables: string[] = [];

  while (ready.length > 0) {
    const current = ready.shift()!;
    orderedTables.push(current);

    const children = Array.from(childrenByParent.get(current) ?? []).sort();
    for (const child of children) {
      const nextDegree = (inDegree.get(child) ?? 0) - 1;
      inDegree.set(child, nextDegree);
      if (nextDegree === 0) {
        ready.push(child);
        ready.sort();
      }
    }
  }

  const cycles: DependencyCycle[] = [];
  if (orderedTables.length < activeTables.length) {
    const remaining = new Set(activeTables.filter((t) => !orderedTables.includes(t)));
    const sccs = findStronglyConnectedComponents(remaining, childrenByParent);

    for (const component of sccs) {
      if (component.length < 2) continue;
      const compSet = new Set(component);
      const cycleEdges = edges.filter(
        (e) => compSet.has(e.parentTable) && compSet.has(e.childTable),
      );
      const suggestedDeferredEdge = cycleEdges.find((e) => e.nullable);
      cycles.push({
        tables: [...component].sort(),
        edges: cycleEdges,
        breakableViaNullableFk: Boolean(suggestedDeferredEdge),
        ...(suggestedDeferredEdge ? { suggestedDeferredEdge } : {}),
      });
    }
  }

  return {
    orderedTables,
    edges,
    selfReferences,
    cycles,
    missingParentTables,
  };
}

/**
 * Tarjan's Strongly Connected Components algorithm on remaining unresolved nodes
 * to isolate exact dependency cycles cleanly.
 */
function findStronglyConnectedComponents(
  nodes: ReadonlySet<string>,
  adjacency: ReadonlyMap<string, ReadonlySet<string>>,
): string[][] {
  let currentIndex = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];

  const strongConnect = (v: string) => {
    indices.set(v, currentIndex);
    lowlink.set(v, currentIndex);
    currentIndex++;
    stack.push(v);
    onStack.add(v);

    const neighbors = Array.from(adjacency.get(v) ?? []).filter((n) => nodes.has(n)).sort();
    for (const w of neighbors) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      components.push(comp);
    }
  };

  for (const node of Array.from(nodes).sort()) {
    if (!indices.has(node)) {
      strongConnect(node);
    }
  }

  return components;
}
