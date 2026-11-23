import { describe, expect, it } from "vitest";
import { InMemoryQuotaLedger } from "../src/adapters/local/quota-ledger";
import { DEFAULT_RUNTIME_PARAMS } from "../src/domain/runtime-params";
import {
  type ScriptCommentNode,
  SessionVoiceAssigner,
  normalizeCommentSpeakerEntityId,
} from "../src/domain/voice-assigner";

function createSeededPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function buildRandomCommentTree(rand: () => number, count: number): ScriptCommentNode[] {
  const namedAuthors = ["alice", "bob", "carol", "dave", "erin", "frank"];
  const nodes: ScriptCommentNode[] = [];

  for (let i = 0; i < count; i += 1) {
    const isAnon = rand() < 0.2;
    const authorId = isAnon
      ? "anonymous"
      : (namedAuthors[Math.floor(rand() * namedAuthors.length)] ?? "alice");
    const hasParent = i > 0 && rand() < 0.6;
    const parentNode = hasParent ? nodes[Math.floor(rand() * nodes.length)] : undefined;
    const parentEntityId = parentNode
      ? normalizeCommentSpeakerEntityId({
          unitId: parentNode.unitId,
          authorId: parentNode.authorId,
          isAnonymous: parentNode.isAnonymous,
          isOp: parentNode.isOp,
        })
      : null;

    nodes.push({
      unitId: `u_rnd_${i}`,
      authorId,
      isAnonymous: isAnon,
      isOp: false,
      parentAuthorEntityId: parentEntityId,
      precededByHostOrOp: i === 0,
    });
  }
  return nodes;
}

function resolveAssignedSlot(
  node: ScriptCommentNode,
  entitySlotMap: ReadonlyMap<string, string>,
): string {
  const entityId = normalizeCommentSpeakerEntityId(node);
  return entitySlotMap.get(entityId) ?? "NETIZEN_SLOT_0";
}

function assertNodeAuthorSlot(
  node: ScriptCommentNode,
  slot: string,
  slotByAuthor: Map<string, string>,
): void {
  if (node.isAnonymous) {
    return;
  }
  const seen = slotByAuthor.get(node.authorId);
  if (seen) {
    expect(slot).toBe(seen);
  } else {
    slotByAuthor.set(node.authorId, slot);
  }
}

function assertNodeParentAndAdjacent(
  node: ScriptCommentNode,
  prevNode: ScriptCommentNode | undefined,
  slot: string,
  entitySlotMap: ReadonlyMap<string, string>,
  bridges: ReadonlySet<string>,
): void {
  const entityId = normalizeCommentSpeakerEntityId(node);
  if (node.parentAuthorEntityId && node.parentAuthorEntityId !== entityId) {
    const parentSlot = entitySlotMap.get(node.parentAuthorEntityId);
    if (parentSlot) {
      expect(parentSlot).not.toBe(slot);
    }
  }
  if (prevNode && !node.precededByHostOrOp && !bridges.has(node.unitId)) {
    const prevSlot = resolveAssignedSlot(prevNode, entitySlotMap);
    expect(prevSlot).not.toBe(slot);
  }
}

function assertTreeVoiceInvariants(
  nodes: readonly ScriptCommentNode[],
  entitySlotMap: ReadonlyMap<string, string>,
  bridges: ReadonlySet<string>,
): void {
  const slotByAuthor = new Map<string, string>();
  for (let i = 0; i < nodes.length; i += 1) {
    const cur = nodes[i];
    if (!cur) continue;
    const slot = resolveAssignedSlot(cur, entitySlotMap);
    assertNodeAuthorSlot(cur, slot, slotByAuthor);
    assertNodeParentAndAdjacent(cur, nodes[i - 1], slot, entitySlotMap, bridges);
  }
}

describe("Anti-False-Green Property Invariants (Seeded Randomized Verification)", () => {
  it("preserves author consistency, parent-child isolation, and zero unbridged collisions across 40 random trees", () => {
    const rand = createSeededPrng(0x20261120);

    for (let trial = 0; trial < 40; trial += 1) {
      const nodeCount = 5 + Math.floor(rand() * 18);
      const nodes = buildRandomCommentTree(rand, nodeCount);
      const assigner = new SessionVoiceAssigner(`post_prop_${trial}`, 6);
      const { entitySlotMap, insertHostBridgeBeforeUnitIds } = assigner.assignSessionVoices(nodes);
      assertTreeVoiceInvariants(nodes, entitySlotMap, insertHostBridgeBeforeUnitIds);
    }
  });

  it("enforces exact 1.0x quota deduction arithmetic across 30 randomized segment duration schedules", async () => {
    const rand = createSeededPrng(0x11202026);
    const ledger = new InMemoryQuotaLedger(DEFAULT_RUNTIME_PARAMS);

    for (let trial = 0; trial < 30; trial += 1) {
      const userId = `prop_user_${trial}`;
      const initialQuotaMs = 120_000;
      await ledger.setRemainingQuotaMsForTest(userId, initialQuotaMs, "FREE");
      const check = await ledger.precheckAndIncrementDaily(userId, "FREE");
      expect(check.allowed).toBe(true);

      const segmentCount = 1 + Math.floor(rand() * 16);
      let totalSynthesizedMs = 0;
      for (let s = 0; s < segmentCount; s += 1) {
        const segMs = 800 + Math.floor(rand() * 34_000);
        totalSynthesizedMs += segMs;
        await ledger.deductSynthesizedDurationMs(userId, segMs);
      }

      const remaining = await ledger.getRemainingQuotaMs(userId, "FREE");
      const expectedRemaining = Math.max(0, initialQuotaMs - totalSynthesizedMs);
      expect(remaining).toBe(expectedRemaining);
    }
  });
});
