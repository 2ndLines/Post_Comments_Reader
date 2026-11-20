import { sha256Uint32Sync } from "./sha256";

export interface ScriptCommentNode {
  readonly unitId: string;
  readonly authorId: string;
  readonly isAnonymous: boolean;
  readonly isOp: boolean;
  readonly parentAuthorEntityId: string | null;
  readonly precededByHostOrOp: boolean;
}

export interface VoiceAssignmentResult {
  readonly entitySlotMap: ReadonlyMap<string, string>;
  readonly insertHostBridgeBeforeUnitIds: ReadonlySet<string>;
}

const GENERIC_ANON_IDS: ReadonlySet<string> = new Set([
  "",
  "anon",
  "anonymous",
  "[deleted]",
  "deleted",
  "匿名",
  "匿名用户",
]);

export function isEffectivelyAnonymous(authorId: string, isAnonymous: boolean): boolean {
  if (isAnonymous) {
    return true;
  }
  return GENERIC_ANON_IDS.has(authorId.trim().toLowerCase());
}

export function normalizeCommentSpeakerEntityId(node: {
  readonly unitId: string;
  readonly authorId: string;
  readonly isAnonymous: boolean;
  readonly isOp: boolean;
}): string {
  const anon = isEffectivelyAnonymous(node.authorId, node.isAnonymous);
  if (anon) {
    return `anon_${node.unitId}`;
  }
  if (node.isOp) {
    return `op_${node.authorId}`;
  }
  return `auth_${node.authorId}`;
}

export class SessionVoiceAssigner {
  constructor(
    private readonly postId: string,
    private readonly poolSize: number,
  ) {
    if (!Number.isInteger(poolSize) || poolSize < 4) {
      throw new Error("k_voice must be an integer >= 4 to guarantee conflict-free coloring");
    }
  }

  public assignSessionVoices(nodes: readonly ScriptCommentNode[]): VoiceAssignmentResult {
    const entitySlotMap = new Map<string, string>();
    const conflicts = this.buildConflictGraph(nodes, entitySlotMap);
    const orderedEntities = this.sortEntitiesByDegree(conflicts);
    this.assignGreedyColors(orderedEntities, conflicts, entitySlotMap);
    const insertHostBridgeBeforeUnitIds = this.findAdjacentCollisions(nodes, entitySlotMap);
    return { entitySlotMap, insertHostBridgeBeforeUnitIds };
  }

  private buildConflictGraph(
    nodes: readonly ScriptCommentNode[],
    entitySlotMap: Map<string, string>,
  ): Map<string, Set<string>> {
    const conflicts = new Map<string, Set<string>>();
    let prevNetizenEntity: string | null = null;

    for (const node of nodes) {
      const entityId = normalizeCommentSpeakerEntityId(node);
      if (entityId.startsWith("op_")) {
        entitySlotMap.set(entityId, "OP_DEDICATED");
        prevNetizenEntity = null;
        continue;
      }

      this.ensureNode(conflicts, entityId);
      if (node.parentAuthorEntityId && !node.parentAuthorEntityId.startsWith("op_")) {
        this.addUndirectedEdge(conflicts, entityId, node.parentAuthorEntityId);
      }
      if (!node.precededByHostOrOp && prevNetizenEntity && prevNetizenEntity !== entityId) {
        this.addUndirectedEdge(conflicts, entityId, prevNetizenEntity);
      }
      prevNetizenEntity = entityId;
    }

    return conflicts;
  }

  private ensureNode(conflicts: Map<string, Set<string>>, id: string): Set<string> {
    const existing = conflicts.get(id);
    if (existing) {
      return existing;
    }
    const created = new Set<string>();
    conflicts.set(id, created);
    return created;
  }

  private addUndirectedEdge(conflicts: Map<string, Set<string>>, a: string, b: string): void {
    if (a === b) {
      return;
    }
    this.ensureNode(conflicts, a).add(b);
    this.ensureNode(conflicts, b).add(a);
  }

  private sortEntitiesByDegree(conflicts: ReadonlyMap<string, ReadonlySet<string>>): string[] {
    return [...conflicts.keys()].sort((a, b) => {
      const degA = conflicts.get(a)?.size ?? 0;
      const degB = conflicts.get(b)?.size ?? 0;
      if (degB !== degA) {
        return degB - degA;
      }
      const hashDiff = this.deterministicHash(a) - this.deterministicHash(b);
      return hashDiff !== 0 ? hashDiff : a.localeCompare(b);
    });
  }

  private assignGreedyColors(
    entities: readonly string[],
    conflicts: ReadonlyMap<string, ReadonlySet<string>>,
    entitySlotMap: Map<string, string>,
  ): void {
    const colorIdx = new Map<string, number>();

    for (const entityId of entities) {
      const usedByNeighbors = new Set<number>();
      const neighbors = conflicts.get(entityId);
      if (neighbors) {
        for (const neighborId of neighbors) {
          const neighborColor = colorIdx.get(neighborId);
          if (neighborColor !== undefined) {
            usedByNeighbors.add(neighborColor);
          }
        }
      }

      const seed = this.deterministicHash(`${this.postId}|${entityId}`) % this.poolSize;
      const chosen = this.pickAvailableColor(seed, usedByNeighbors);
      colorIdx.set(entityId, chosen);
      entitySlotMap.set(entityId, `NETIZEN_SLOT_${chosen}`);
    }
  }

  private pickAvailableColor(seed: number, usedByNeighbors: ReadonlySet<number>): number {
    for (let colorOffset = 0; colorOffset < this.poolSize; colorOffset++) {
      const candidate = (seed + colorOffset) % this.poolSize;
      if (!usedByNeighbors.has(candidate)) {
        return candidate;
      }
    }
    return seed;
  }

  private findAdjacentCollisions(
    nodes: readonly ScriptCommentNode[],
    entitySlotMap: ReadonlyMap<string, string>,
  ): Set<string> {
    const bridges = new Set<string>();
    let lastSlot: string | null = null;

    for (const node of nodes) {
      const entityId = normalizeCommentSpeakerEntityId(node);
      const slot = entitySlotMap.get(entityId) ?? "NETIZEN_SLOT_0";
      if (!node.precededByHostOrOp && lastSlot === slot && slot !== "OP_DEDICATED") {
        bridges.add(node.unitId);
      }
      lastSlot = slot;
    }

    return bridges;
  }

  private deterministicHash(input: string): number {
    return sha256Uint32Sync(input);
  }
}
