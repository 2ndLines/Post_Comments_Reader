import { z } from "zod";
import {
  CacheDomainSchema,
  DensityTierSchema,
  EmotionTagSchema,
  ErrorCodeSchema,
  EvidenceModeSchema,
  PlaybackStyleSchema,
  RegionCodeSchema,
  TierCodeSchema,
  UtteranceKindSchema,
} from "./common.ts";
import { CLIENT_API_ROUTES } from "./routes.ts";
import {
  AudioDescriptorSchema,
  DirectorPrefsSchema,
  HandoverUnitSchema,
  MeteringCheckpointEventSchema,
  MeteringStageSchema,
  QuotaExhaustedHandoverEventSchema,
  ResumeCursorSchema,
  UtteranceReadyEventSchema,
  WindowPausedEventSchema,
} from "./streams.ts";
import { type ZodNode, readCheckDefs } from "./zod-introspection.ts";

interface SwiftEnumSpec {
  readonly name: string;
  readonly schema: z.ZodEnum;
}

interface SwiftStructSpec {
  readonly name: string;
  readonly schema: z.ZodObject;
  readonly emitPublicInit: boolean;
}

const SWIFT_TYPE_BY_SCHEMA = new Map<ZodNode, string>([
  [RegionCodeSchema, "ConvergedRegionCode"],
  [TierCodeSchema, "ConvergedTierCode"],
  [CacheDomainSchema, "ConvergedCacheDomain"],
  [EmotionTagSchema, "ConvergedEmotionTag"],
  [DensityTierSchema, "ConvergedDensityTier"],
  [PlaybackStyleSchema, "ConvergedPlaybackStyle"],
  [EvidenceModeSchema, "ConvergedEvidenceMode"],
  [UtteranceKindSchema, "ConvergedUtteranceKind"],
  [MeteringStageSchema, "ConvergedMeteringStage"],
  [ResumeCursorSchema, "ConvergedResumeCursor"],
  [AudioDescriptorSchema, "ConvergedAudioDescriptor"],
  [HandoverUnitSchema, "ConvergedHandoverUnit"],
]);

const SWIFT_ENUMS: readonly SwiftEnumSpec[] = [
  { name: "ConvergedRegionCode", schema: RegionCodeSchema },
  { name: "ConvergedTierCode", schema: TierCodeSchema },
  { name: "ConvergedCacheDomain", schema: CacheDomainSchema },
  { name: "ConvergedEmotionTag", schema: EmotionTagSchema },
  { name: "ConvergedDensityTier", schema: DensityTierSchema },
  { name: "ConvergedPlaybackStyle", schema: PlaybackStyleSchema },
  { name: "ConvergedEvidenceMode", schema: EvidenceModeSchema },
  { name: "ConvergedUtteranceKind", schema: UtteranceKindSchema },
  { name: "ConvergedMeteringStage", schema: MeteringStageSchema },
];

const SWIFT_STRUCTS: readonly SwiftStructSpec[] = [
  { name: "ConvergedDirectorPrefs", schema: DirectorPrefsSchema, emitPublicInit: true },
  { name: "ConvergedResumeCursor", schema: ResumeCursorSchema, emitPublicInit: true },
  { name: "ConvergedAudioDescriptor", schema: AudioDescriptorSchema, emitPublicInit: false },
  {
    name: "ConvergedUtteranceReadyEvent",
    schema: UtteranceReadyEventSchema,
    emitPublicInit: false,
  },
  { name: "ConvergedWindowPausedEvent", schema: WindowPausedEventSchema, emitPublicInit: false },
  {
    name: "ConvergedMeteringCheckpointEvent",
    schema: MeteringCheckpointEventSchema,
    emitPublicInit: false,
  },
  { name: "ConvergedHandoverUnit", schema: HandoverUnitSchema, emitPublicInit: false },
  {
    name: "ConvergedQuotaExhaustedHandoverEvent",
    schema: QuotaExhaustedHandoverEventSchema,
    emitPublicInit: false,
  },
];

const SWIFT_RESERVED_CASE_ALIASES: Readonly<Record<string, string>> = {
  public: "publicDomain",
  private: "privateDomain",
};

function toSwiftCamelCase(raw: string): string {
  const parts = raw.split(/[-_]+/).filter((part) => part.length > 0);
  const camel = parts
    .map((part, idx) => {
      const lower = part.toLowerCase();
      if (idx === 0) {
        return lower;
      }
      return `${lower.slice(0, 1).toUpperCase()}${lower.slice(1)}`;
    })
    .join("");
  if (Object.hasOwn(SWIFT_RESERVED_CASE_ALIASES, camel)) {
    return SWIFT_RESERVED_CASE_ALIASES[camel] ?? camel;
  }
  return camel;
}

function unwrapSwiftField(schema: ZodNode): {
  readonly inner: ZodNode;
  readonly optional: boolean;
} {
  let current: ZodNode = schema;
  let optional = false;
  while (true) {
    if (current instanceof z.ZodOptional || current instanceof z.ZodNullable) {
      optional = true;
      current = current.unwrap();
      continue;
    }
    // `.default(...)` only changes what a missing key parses to; the Swift field type is unchanged.
    if (current instanceof z.ZodDefault) {
      current = current.unwrap();
      continue;
    }
    break;
  }
  return { inner: current, optional };
}

function isIntegerNumberSchema(schema: z.ZodNumber): boolean {
  return readCheckDefs(schema).some(
    (def) => def.check === "number_format" && (def.format === "safeint" || def.format === "int32"),
  );
}

function resolveSwiftScalarType(inner: ZodNode): string {
  const mapped = SWIFT_TYPE_BY_SCHEMA.get(inner);
  if (mapped) {
    return mapped;
  }
  if (inner instanceof z.ZodString || inner instanceof z.ZodEnum) {
    return "String";
  }
  if (inner instanceof z.ZodLiteral) {
    return typeof inner.value === "number" ? "Int" : "String";
  }
  if (inner instanceof z.ZodNumber) {
    return isIntegerNumberSchema(inner) ? "Int" : "Double";
  }
  if (inner instanceof z.ZodBoolean) {
    return "Bool";
  }
  if (inner instanceof z.ZodArray) {
    return `[${resolveSwiftType(inner.element)}]`;
  }
  throw new Error(`Unsupported Zod type for Swift emitter: ${inner.constructor.name}`);
}

function resolveSwiftType(schema: ZodNode): string {
  const { inner, optional } = unwrapSwiftField(schema);
  const baseType = resolveSwiftScalarType(inner);
  return optional ? `${baseType}?` : baseType;
}

function emitSwiftEnum(spec: SwiftEnumSpec): string {
  const lines: string[] = [
    `public enum ${spec.name}: String, Codable, Sendable, Equatable, CaseIterable {`,
  ];
  for (const rawValue of spec.schema.options) {
    const caseName = toSwiftCamelCase(String(rawValue));
    lines.push(`  case ${caseName} = "${rawValue}"`);
  }
  lines.push("}");
  return lines.join("\n");
}

function emitCodingKeys(
  fields: readonly { readonly camel: string; readonly jsonKey: string }[],
): string[] {
  const lines: string[] = ["  enum CodingKeys: String, CodingKey {"];
  for (const field of fields) {
    if (field.camel === field.jsonKey) {
      lines.push(`    case ${field.camel}`);
    } else {
      lines.push(`    case ${field.camel} = "${field.jsonKey}"`);
    }
  }
  lines.push("  }");
  return lines;
}

function wrapSwiftParamLines(params: readonly string[], maxWidth: number): string[] {
  const lines: string[] = [];
  let current = "    ";
  for (let i = 0; i < params.length; i += 1) {
    const token = `${params[i] ?? ""}${i < params.length - 1 ? "," : ""}`;
    const candidate = current === "    " ? `    ${token}` : `${current} ${token}`;
    if (candidate.length > maxWidth && current !== "    ") {
      lines.push(current);
      current = `    ${token}`;
    } else {
      current = candidate;
    }
  }
  if (current !== "    ") {
    lines.push(current);
  }
  return lines;
}

function emitPublicInit(
  fields: readonly { readonly camel: string; readonly swiftType: string }[],
): string[] {
  const paramTokens = fields.map((f) => `${f.camel}: ${f.swiftType}`);
  const singleLine = `  public init(${paramTokens.join(", ")}) {`;
  const header =
    singleLine.length <= 100
      ? [singleLine]
      : ["  public init(", ...wrapSwiftParamLines(paramTokens, 100), "  ) {"];
  const body = fields.map((f) => `    self.${f.camel} = ${f.camel}`);
  return [...header, ...body, "  }"];
}

function emitSwiftStruct(spec: SwiftStructSpec): string {
  const shape = spec.schema.shape;
  const fields: { readonly camel: string; readonly jsonKey: string; readonly swiftType: string }[] =
    [];
  for (const jsonKey of Object.keys(shape)) {
    const fieldSchema = shape[jsonKey];
    if (!fieldSchema) {
      continue;
    }
    fields.push({
      camel: toSwiftCamelCase(jsonKey),
      jsonKey,
      swiftType: resolveSwiftType(fieldSchema),
    });
  }

  const lines: string[] = [`public struct ${spec.name}: Codable, Sendable, Equatable {`];
  for (const field of fields) {
    lines.push(`  public let ${field.camel}: ${field.swiftType}`);
  }
  if (spec.emitPublicInit) {
    lines.push(...emitPublicInit(fields));
  }
  if (fields.some((f) => f.camel !== f.jsonKey)) {
    lines.push(...emitCodingKeys(fields));
  }
  lines.push("}");
  return lines.join("\n");
}

function emitSwiftHeader(): string {
  return [
    "// GENERATED BY @pcr/contracts — DO NOT EDIT MANUALLY.",
    "// Run `pnpm contracts:gen` to regenerate and `pnpm contracts:check` to verify sync.",
    "import Foundation",
  ].join("\n");
}

export function generateSwiftContractsSource(): string {
  const sections: string[] = [
    emitSwiftHeader(),
    ...SWIFT_ENUMS.map(emitSwiftEnum),
    ...SWIFT_STRUCTS.map(emitSwiftStruct),
  ];
  return `${sections.join("\n\n")}\n`;
}

function emitApiRouteEnum(): string {
  const routeCases = CLIENT_API_ROUTES.map((route) => `  case ${toSwiftCamelCase(route.id)}`);
  const pathEntries = CLIENT_API_ROUTES.map(
    (route) => `    .${toSwiftCamelCase(route.id)}: "${route.path}",`,
  );
  const methodEntries = CLIENT_API_ROUTES.map(
    (route) => `    .${toSwiftCamelCase(route.id)}: "${route.method}",`,
  );
  const hmacEntries = CLIENT_API_ROUTES.filter((route) => route.hmacRequired).map(
    (route) => `    .${toSwiftCamelCase(route.id)},`,
  );
  return [
    "public enum ConvergedApiRoute: CaseIterable, Sendable, Hashable {",
    ...routeCases,
    "",
    "  private static let pathsByRoute: [ConvergedApiRoute: String] = [",
    ...pathEntries,
    "  ]",
    "",
    "  private static let methodsByRoute: [ConvergedApiRoute: String] = [",
    ...methodEntries,
    "  ]",
    "",
    "  private static let hmacRoutes: Set<ConvergedApiRoute> = [",
    ...hmacEntries,
    "  ]",
    "",
    "  public var rawValue: String {",
    '    Self.pathsByRoute[self] ?? "/"',
    "  }",
    "",
    "  public var method: String {",
    '    Self.methodsByRoute[self] ?? "GET"',
    "  }",
    "",
    "  public var requiresRequestHmac: Bool {",
    "    Self.hmacRoutes.contains(self)",
    "  }",
    "",
    "  public var relativePath: String {",
    "    String(rawValue.dropFirst())",
    "  }",
    "",
    "  public func relativePath(substituting params: [String: String]) -> String {",
    "    var path = relativePath",
    "    for (key, value) in params {",
    "      let encoded = value.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? value",
    '      path = path.replacingOccurrences(of: ":\\(key)", with: encoded)',
    "    }",
    "    return path",
    "  }",
    "}",
  ].join("\n");
}

export function generateSwiftApiRoutesSource(): string {
  const sections: string[] = [
    emitSwiftHeader(),
    emitSwiftEnum({ name: "ConvergedErrorCode", schema: ErrorCodeSchema }),
    emitApiRouteEnum(),
  ];
  return `${sections.join("\n\n")}\n`;
}
