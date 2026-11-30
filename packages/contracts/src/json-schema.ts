import { z } from "zod";
import * as AdminContracts from "./admin.ts";
import * as CommonContracts from "./common.ts";
import { GoldenEvalCaseSchema } from "./eval-suite.ts";
import { InboxEnvelopeSchema } from "./inbox.ts";
import { ClientCanonicalPostSchema } from "./routes.ts";
import { CanonicalUnitSchema, VideoChapterDescriptorSchema } from "./streams.ts";

/**
 * Generates the JSON Schema files under `contracts/` from the zod definitions (D-J), for consumers
 * that cannot import TypeScript (e.g. `eval/run_eval.mjs`). `contracts:check` fails on drift.
 */

type JsonSchemaObject = Record<string, unknown>;

interface JsonSchemaFileSpec {
  readonly path: string;
  readonly title: string;
  readonly description: string;
  /** Definitions emitted under `$defs`, in order. */
  readonly defs: readonly (readonly [string, z.core.$ZodType])[];
  /** Schema the file itself describes, when the file is more than a definition dictionary. */
  readonly root?: readonly [string, z.core.$ZodType];
}

const ID_BASE = "https://contracts.reader.internal/v3";

function exportedEnums(module: Record<string, unknown>): (readonly [string, z.ZodEnum])[] {
  return Object.entries(module)
    .filter(
      (entry): entry is [string, z.ZodEnum] =>
        entry[0].endsWith("Schema") && entry[1] instanceof z.ZodEnum,
    )
    .map(([name, schema]) => [name.slice(0, -"Schema".length), schema] as const)
    .sort(([a], [b]) => a.localeCompare(b));
}

const FILE_SPECS: readonly JsonSchemaFileSpec[] = [
  {
    path: "contracts/domain_enums.schema.json",
    title: "DomainEnums",
    description:
      "Closed enumerations shared by iOS, the server and the testbench. Generated from packages/contracts/src/common.ts.",
    defs: [...exportedEnums(CommonContracts), ["Sha256Hex", CommonContracts.Sha256HexSchema]],
  },
  {
    path: "contracts/canonical_unit.schema.json",
    title: "CanonicalPostAndUnits",
    description:
      "Cleaned post, video transcript and comment units with SHA-256 digests. Generated from packages/contracts/src/streams.ts and routes.ts.",
    defs: [
      ["VideoChapterDescriptor", VideoChapterDescriptorSchema],
      ["CanonicalUnit", CanonicalUnitSchema],
      ["CanonicalPost", ClientCanonicalPostSchema],
    ],
  },
  {
    path: "contracts/golden_eval_suite.schema.json",
    title: "GoldenEvalCase",
    description:
      "One golden evaluation case checked against the release gates. Generated from packages/contracts/src/eval-suite.ts.",
    defs: [],
    root: ["GoldenEvalCase", GoldenEvalCaseSchema],
  },
  {
    path: "contracts/inbox_envelope.schema.json",
    title: "AppGroupsInboxEnvelope",
    description:
      "Sealed envelope the Share Extension writes into the App Groups inbox. Generated from packages/contracts/src/inbox.ts.",
    defs: [],
    root: ["InboxEnvelope", InboxEnvelopeSchema],
  },
  {
    path: "contracts/admin/admin_enums.schema.json",
    title: "AdminEnums",
    description:
      "Closed enumerations of the admin console. Generated from packages/contracts/src/admin.ts.",
    defs: exportedEnums(AdminContracts),
  },
];

function fileName(specPath: string): string {
  return specPath.slice(specPath.lastIndexOf("/") + 1);
}

/** Every `$defs` entry gets an id; references to it point at the file that defines it. */
function buildRegistry(): {
  readonly registry: z.core.$ZodRegistry<{ id: string }>;
  readonly fileById: ReadonlyMap<string, string>;
} {
  const registry = z.registry<{ id: string }>();
  const fileById = new Map<string, string>();
  for (const spec of FILE_SPECS) {
    for (const [id, schema] of [...spec.defs, ...(spec.root ? [spec.root] : [])]) {
      if (fileById.has(id)) {
        throw new Error(`Duplicate JSON Schema definition id: ${id}`);
      }
      fileById.set(id, spec.path);
      registry.add(schema, { id });
    }
  }
  return { registry, fileById };
}

function relativeRef(fromPath: string, toPath: string, id: string, isRoot: boolean): string {
  const fragment = isRoot ? "" : `#/$defs/${id}`;
  if (fromPath === toPath) {
    return isRoot ? "#" : fragment;
  }
  const fromDir = fromPath.slice(0, fromPath.lastIndexOf("/"));
  const toDir = toPath.slice(0, toPath.lastIndexOf("/"));
  const prefix =
    fromDir === toDir
      ? ""
      : fromDir.startsWith(`${toDir}/`)
        ? "../"
        : `${toDir.slice(fromDir.length + 1)}/`;
  return `${prefix}${fileName(toPath)}${fragment}`;
}

function rewriteRefs(node: unknown, fromPath: string, resolve: (ref: string) => string): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => rewriteRefs(item, fromPath, resolve));
  }
  if (typeof node !== "object" || node === null) {
    return node;
  }
  return Object.fromEntries(
    Object.entries(node)
      .filter(([key]) => key !== "$id" && key !== "$schema")
      .map(([key, value]) => [
        key,
        key === "$ref" && typeof value === "string"
          ? resolve(value)
          : rewriteRefs(value, fromPath, resolve),
      ]),
  );
}

export function generateContractJsonSchemas(): ReadonlyMap<string, string> {
  const { registry, fileById } = buildRegistry();
  const rootIds = new Set(FILE_SPECS.flatMap((spec) => (spec.root ? [spec.root[0]] : [])));
  const { schemas } = z.toJSONSchema(registry, {
    target: "draft-2020-12",
    uri: (id) => `pcr:${id}`,
  }) as { schemas: Record<string, JsonSchemaObject> };

  const files = new Map<string, string>();
  for (const spec of FILE_SPECS) {
    const resolve = (ref: string): string => {
      const id = ref.startsWith("pcr:") ? ref.slice("pcr:".length) : "";
      const target = fileById.get(id);
      if (target === undefined) {
        throw new Error(`Unresolvable JSON Schema reference in ${spec.path}: ${ref}`);
      }
      return relativeRef(spec.path, target, id, rootIds.has(id));
    };
    const body = spec.root
      ? (rewriteRefs(schemas[spec.root[0]], spec.path, resolve) as JsonSchemaObject)
      : {};
    const defs = Object.fromEntries(
      spec.defs.map(([id]) => [id, rewriteRefs(schemas[id], spec.path, resolve)]),
    );
    const document = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      $id: `${ID_BASE}/${spec.path.slice("contracts/".length)}`,
      title: spec.title,
      description: spec.description,
      ...body,
      ...(spec.defs.length > 0 ? { $defs: defs } : {}),
    };
    files.set(spec.path, `${JSON.stringify(document, null, 2)}\n`);
  }
  return files;
}
