import { describe, expect, it } from "vitest";
import { sha256HexSync } from "../src/domain/sha256";
import { type ScriptCommentNode, SessionVoiceAssigner } from "../src/domain/voice-assigner";

describe("SessionVoiceAssigner (SDD Section 6.1 Conflict Graph Coloring)", () => {
  it("rejects k_voice < 4", () => {
    expect(() => new SessionVoiceAssigner("post_1", 3)).toThrow();
  });

  it("matches Web Crypto SHA-256 in pure synchronous sha256HexSync", async () => {
    const sample = "post_1|auth_user_42|测试语料";
    const expectedBuffer = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sample));
    const expectedHex = Array.from(new Uint8Array(expectedBuffer))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    expect(sha256HexSync(sample)).toBe(expectedHex);
  });

  it("assigns OP_DEDICATED to non-anon OP, isolates anonymous speakers, and guarantees 100% same-author consistency & 0% adjacent/parent collision", () => {
    const nodes: ScriptCommentNode[] = [
      {
        unitId: "c1",
        authorId: "alice",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: null,
        precededByHostOrOp: false,
      },
      {
        unitId: "c2",
        authorId: "bob",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: "auth_alice",
        precededByHostOrOp: false,
      },
      {
        unitId: "c3",
        authorId: "anonymous",
        isAnonymous: true,
        isOp: false,
        parentAuthorEntityId: "auth_bob",
        precededByHostOrOp: false,
      },
      {
        unitId: "c4",
        authorId: "anonymous",
        isAnonymous: true,
        isOp: false,
        parentAuthorEntityId: "anon_c3",
        precededByHostOrOp: false,
      },
      {
        unitId: "c5",
        authorId: "op_host",
        isAnonymous: false,
        isOp: true,
        parentAuthorEntityId: "anon_c4",
        precededByHostOrOp: false,
      },
      {
        unitId: "c6",
        authorId: "alice",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: "op_op_host",
        precededByHostOrOp: true,
      },
    ];

    const assigner = new SessionVoiceAssigner("post_voice_01", 4);
    const result = assigner.assignSessionVoices(nodes);

    expect(result.entitySlotMap.get("op_op_host")).toBe("OP_DEDICATED");
    // Same author alice gets identical slot across c1 and c6
    const aliceSlot = result.entitySlotMap.get("auth_alice");
    const bobSlot = result.entitySlotMap.get("auth_bob");
    const anonC3Slot = result.entitySlotMap.get("anon_c3");
    const anonC4Slot = result.entitySlotMap.get("anon_c4");

    expect(aliceSlot).toBeDefined();
    expect(bobSlot).toBeDefined();
    expect(anonC3Slot).toBeDefined();
    expect(anonC4Slot).toBeDefined();
    expect(aliceSlot).not.toBe(bobSlot);
    expect(bobSlot).not.toBe(anonC3Slot);
    expect(anonC3Slot).not.toBe(anonC4Slot);
    expect(result.insertHostBridgeBeforeUnitIds.size).toBe(0);
  });

  it("inserts host bridge transition when a rare K5 clique forces adjacent identical slot with K_voice = 4", () => {
    // Build a complete K5 graph among 5 distinct non-anon authors using adjacency + parent edges
    const nodes: ScriptCommentNode[] = [
      {
        unitId: "u1",
        authorId: "a1",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: null,
        precededByHostOrOp: false,
      },
      {
        unitId: "u2",
        authorId: "a2",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: "auth_a1",
        precededByHostOrOp: false,
      },
      {
        unitId: "u3",
        authorId: "a3",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: "auth_a1",
        precededByHostOrOp: false,
      },
      {
        unitId: "u4",
        authorId: "a4",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: "auth_a1",
        precededByHostOrOp: false,
      },
      {
        unitId: "u5",
        authorId: "a5",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: "auth_a1",
        precededByHostOrOp: false,
      },
      {
        unitId: "u6",
        authorId: "a2",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: "auth_a5",
        precededByHostOrOp: false,
      },
      {
        unitId: "u7",
        authorId: "a4",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: "auth_a2",
        precededByHostOrOp: false,
      },
      {
        unitId: "u8",
        authorId: "a3",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: "auth_a5",
        precededByHostOrOp: false,
      },
      {
        unitId: "u9",
        authorId: "a4",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: "auth_a3",
        precededByHostOrOp: false,
      },
      {
        unitId: "u10",
        authorId: "a5",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: "auth_a4",
        precededByHostOrOp: false,
      },
    ];

    const assigner = new SessionVoiceAssigner("post_clique_k5", 4);
    const result = assigner.assignSessionVoices(nodes);

    // Verify invariants: each author has exactly ONE consistent slot, and ANY adjacent identical slot is flagged in insertHostBridgeBeforeUnitIds
    let prevSlot: string | null = null;
    for (const node of nodes) {
      const entityKey = `auth_${node.authorId}`;
      const slot = result.entitySlotMap.get(entityKey);
      expect(slot).toBeDefined();
      if (prevSlot === slot && !result.insertHostBridgeBeforeUnitIds.has(node.unitId)) {
        throw new Error(`Unbridged adjacent voice collision at ${node.unitId}`);
      }
      prevSlot = slot ?? null;
    }
    expect(result.insertHostBridgeBeforeUnitIds.size).toBeGreaterThan(0);
  });

  it("maintains 0% unbridged adjacent collision and 100% same-author slot consistency across 200 randomized threads", () => {
    let seed = 0x12345678;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };

    for (let trial = 0; trial < 200; trial++) {
      const nodes = generateRandomThread(trial, nextRand);
      assertThreadVoiceInvariants(trial, nodes);
    }
  });
});

function buildParentEntityId(prev: ScriptCommentNode | undefined): string | null {
  if (!prev) {
    return null;
  }
  if (prev.isOp && !prev.isAnonymous) {
    return `op_${prev.authorId}`;
  }
  return prev.isAnonymous ? `anon_${prev.unitId}` : `auth_${prev.authorId}`;
}

function generateRandomThread(trial: number, nextRand: () => number): ScriptCommentNode[] {
  const count = 5 + Math.floor(nextRand() * 20);
  const nodes: ScriptCommentNode[] = [];
  for (let i = 0; i < count; i++) {
    const isAnonymous = nextRand() < 0.2;
    const isOp = !isAnonymous && nextRand() < 0.15;
    const authorNum = Math.floor(nextRand() * 8);
    const authorId = isOp ? "op_user" : isAnonymous ? "anon" : `user_${authorNum}`;
    const prev = i > 0 ? nodes[Math.floor(nextRand() * i)] : undefined;
    nodes.push({
      unitId: `t${trial}_u${i}`,
      authorId,
      isAnonymous,
      isOp,
      parentAuthorEntityId: buildParentEntityId(prev),
      precededByHostOrOp: nextRand() < 0.1,
    });
  }
  return nodes;
}

function assertThreadVoiceInvariants(trial: number, nodes: readonly ScriptCommentNode[]): void {
  const assigner = new SessionVoiceAssigner(`post_rand_${trial}`, 4);
  const { entitySlotMap, insertHostBridgeBeforeUnitIds } = assigner.assignSessionVoices(nodes);

  let prevSlot: string | null = null;
  for (const n of nodes) {
    const entityId = n.isAnonymous ? `anon_${n.unitId}` : `auth_${n.authorId}`;
    const slot = n.isOp && !n.isAnonymous ? "OP_DEDICATED" : entitySlotMap.get(entityId);
    expect(slot).toBeDefined();
    const unbridgedCollision =
      !n.precededByHostOrOp &&
      prevSlot === slot &&
      slot !== "OP_DEDICATED" &&
      !insertHostBridgeBeforeUnitIds.has(n.unitId);
    if (unbridgedCollision) {
      throw new Error(`Adjacent collision on trial ${trial} unit ${n.unitId}`);
    }
    prevSlot = slot ?? null;
  }
}
