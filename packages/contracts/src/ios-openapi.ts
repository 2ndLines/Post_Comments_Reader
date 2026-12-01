/**
 * Builds the OpenAPI document the iOS client generator consumes (D-I, `ios/ConvergedAPI/openapi.json`):
 *
 * - only the operations already migrated to the generated client, plus the components they reference;
 * - without `additionalProperties: false`, so a field the server adds later is ignored by shipped
 *   apps instead of failing decoding. The server still enforces strict request bodies;
 * - with nullable `$ref` properties expressed as optional (see `rewriteNullableRefs`).
 */

/** Operations served by the generated Swift client. Extend this list as more domains migrate. */
export const IOS_GENERATED_OPERATION_IDS: readonly string[] = [
  "account_me",
  "feed_recommended",
  "feed_post_canonical",
  "account_post_canonical",
  // Phase 3i, batch A
  "account_posts",
  "account_preferences",
  "compliance_complaints_list",
  "account_data_export_latest",
  // Phase 3i, batch B (auth_login is debug-only and stays out of release builds)
  "auth_email_code_send",
  "auth_email_code_verify",
  "auth_apple",
  "auth_refresh",
  "auth_logout",
  "client_diagnostics_batch",
  // Phase 3i, batch C (HMAC v3 signed by RequestSigningMiddleware)
  "account_subscription_sync",
  "account_feedback_submit",
  "compliance_complaint_submit",
  "account_data_export_create",
  "account_erasure",
  // Binary download (`application/octet-stream`, read as `HTTPBody`).
  "account_data_export_download",
];

/**
 * Response fields the iOS client has always tolerated being absent (older servers did not send
 * them; `QuotaGuideAndFilingViewTests` pins the fallback). They stay required in the server
 * contract; only the iOS copy marks them optional, and the app supplies the old fallbacks.
 */
export const IOS_TOLERATED_ABSENT_FIELDS: Readonly<Record<string, readonly string[]>> = {
  ClientAccountSummary: ["support_code", "remaining_quota_pct", "quota_reset_at_epoch_ms"],
  AccountMeResponse: ["quota_reference_rates"],
};

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

function isObject(value: Json | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectRefs(node: Json, found: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node) {
      collectRefs(item, found);
    }
    return;
  }
  if (!isObject(node)) {
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === "$ref" && typeof value === "string") {
      found.add(value.slice(value.lastIndexOf("/") + 1));
    } else {
      collectRefs(value, found);
    }
  }
}

function stripClosedObjects(node: Json): Json {
  if (Array.isArray(node)) {
    return node.map(stripClosedObjects);
  }
  if (!isObject(node)) {
    return node;
  }
  return Object.fromEntries(
    Object.entries(node)
      .filter(([key, value]) => !(key === "additionalProperties" && value === false))
      .map(([key, value]) => [key, stripClosedObjects(value)]),
  );
}

function isNullableRef(value: Json | undefined): value is { anyOf: Json[] } {
  if (!isObject(value) || !Array.isArray(value.anyOf) || value.anyOf.length !== 2) {
    return false;
  }
  const [first, second] = value.anyOf;
  return (
    isObject(first) &&
    typeof first.$ref === "string" &&
    isObject(second) &&
    second.type === "null" &&
    Object.keys(second).length === 1
  );
}

/**
 * swift-openapi-generator skips `{ type: "null" }` inside `anyOf`, which drops the whole property.
 * Rewrite each nullable `$ref` property as a plain `$ref` that is not `required`: the Swift
 * property becomes optional, and an explicit JSON `null` still decodes to `nil`.
 */
function rewriteNullableRefs(node: Json): Json {
  if (Array.isArray(node)) {
    return node.map(rewriteNullableRefs);
  }
  if (!isObject(node)) {
    return node;
  }
  const result: JsonObject = Object.fromEntries(
    Object.entries(node).map(([key, value]) => [key, rewriteNullableRefs(value)]),
  );
  const properties = node.properties;
  if (!isObject(properties)) {
    return result;
  }
  const nullable = Object.keys(properties).filter((key) => isNullableRef(properties[key]));
  if (nullable.length === 0) {
    return result;
  }
  const rewritten: JsonObject = { ...(result.properties as JsonObject) };
  for (const key of nullable) {
    const value = properties[key] as { anyOf: Json[] };
    rewritten[key] = value.anyOf[0] ?? null;
  }
  result.properties = rewritten;
  if (Array.isArray(node.required)) {
    result.required = node.required.filter((key) => !nullable.includes(String(key)));
  }
  return result;
}

function selectPaths(paths: JsonObject, operationIds: ReadonlySet<string>): JsonObject {
  const selected: JsonObject = {};
  for (const [path, item] of Object.entries(paths)) {
    if (!isObject(item)) {
      continue;
    }
    const operations = Object.entries(item).filter(
      ([, operation]) => isObject(operation) && operationIds.has(String(operation.operationId)),
    );
    if (operations.length > 0) {
      selected[path] = Object.fromEntries(operations);
    }
  }
  return selected;
}

/** Follows `$ref`s from the selected paths until every referenced component is included. */
function closeOverComponents(paths: JsonObject, schemas: JsonObject): JsonObject {
  const pending = new Set<string>();
  collectRefs(paths, pending);
  const included = new Map<string, Json>();
  while (pending.size > 0) {
    const [name] = pending;
    pending.delete(name ?? "");
    if (name === undefined || included.has(name)) {
      continue;
    }
    const schema = schemas[name];
    if (schema === undefined) {
      throw new Error(`iOS OpenAPI subset references a missing component: ${name}`);
    }
    included.set(name, schema);
    const nested = new Set<string>();
    collectRefs(schema, nested);
    for (const ref of nested) {
      if (!included.has(ref)) {
        pending.add(ref);
      }
    }
  }
  return Object.fromEntries(
    Object.keys(schemas)
      .filter((n) => included.has(n))
      .map((n) => [n, included.get(n) ?? null]),
  );
}

function relaxToleratedFields(schemas: JsonObject): JsonObject {
  const result: JsonObject = { ...schemas };
  for (const [name, fields] of Object.entries(IOS_TOLERATED_ABSENT_FIELDS)) {
    const schema = result[name];
    const required = isObject(schema) && Array.isArray(schema.required) ? schema.required : null;
    if (!isObject(schema) || required === null) {
      throw new Error(`iOS tolerated fields refer to a missing schema: ${name}`);
    }
    const notRequired = fields.filter((field) => !required.includes(field));
    if (notRequired.length > 0) {
      throw new Error(
        `iOS tolerated fields are not required in ${name}: ${notRequired.join(", ")}`,
      );
    }
    result[name] = { ...schema, required: required.filter((key) => !fields.includes(String(key))) };
  }
  return result;
}

export function generateIosOpenApiDocument(document: Record<string, unknown>): string {
  const source = JSON.parse(JSON.stringify(document)) as JsonObject;
  const operationIds = new Set(IOS_GENERATED_OPERATION_IDS);
  const paths = selectPaths(isObject(source.paths) ? source.paths : {}, operationIds);
  const found = Object.values(paths).flatMap((item) =>
    isObject(item)
      ? Object.values(item).map((op) => (isObject(op) ? String(op.operationId) : ""))
      : [],
  );
  const missing = IOS_GENERATED_OPERATION_IDS.filter((id) => !found.includes(id));
  if (missing.length > 0) {
    throw new Error(`iOS OpenAPI subset is missing operations: ${missing.join(", ")}`);
  }
  const components = isObject(source.components) ? source.components : {};
  const schemas = relaxToleratedFields(
    closeOverComponents(paths, isObject(components.schemas) ? components.schemas : {}),
  );
  const subset = rewriteNullableRefs(
    stripClosedObjects({
      openapi: source.openapi ?? "3.1.0",
      info: source.info ?? {},
      paths,
      components: { schemas },
    }),
  );
  return `${JSON.stringify(subset, null, 2)}\n`;
}
