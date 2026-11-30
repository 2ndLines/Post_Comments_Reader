import { z } from "zod";

export type OpenApiSchemaObject = Record<string, unknown>;
/** A schema as route specs and callers see it (classic API, e.g. `safeParse`). */
export type AnyZodSchema = z.ZodType;

/** Any schema node, including the core types `unwrap()` returns; used by the converters. */
export type ZodNode = z.core.$ZodType;

/** A schema check's definition as a plain record (zod 4 keeps it at `check._zod.def`). */
export type ZodCheckDefRecord = Readonly<Record<string, unknown>>;

/** Returns the definitions of the checks attached to a schema, in declaration order. */
export function readCheckDefs(schema: ZodNode): readonly ZodCheckDefRecord[] {
  const checks = schema._zod.def.checks ?? [];
  return checks.map((check) => check._zod.def as unknown as ZodCheckDefRecord);
}

function numberField(def: ZodCheckDefRecord, key: string): number | undefined {
  const value = def[key];
  return typeof value === "number" ? value : undefined;
}

export interface ConversionContext {
  readonly componentNames: ReadonlyMap<ZodNode, string>;
}

function unwrapSchema(schema: ZodNode): {
  readonly inner: ZodNode;
  readonly optional: boolean;
  readonly nullable: boolean;
} {
  let current: ZodNode = schema;
  let optional = false;
  let nullable = false;

  while (true) {
    if (current instanceof z.ZodOptional) {
      optional = true;
      current = current.unwrap();
      continue;
    }
    if (current instanceof z.ZodNullable) {
      nullable = true;
      current = current.unwrap();
      continue;
    }
    break;
  }

  return { inner: current, optional, nullable };
}

function applyStringFormatCheck(result: OpenApiSchemaObject, def: ZodCheckDefRecord): void {
  if (def.format === "regex" && def.pattern instanceof RegExp) {
    result.pattern = def.pattern.source;
  } else if (def.format === "url") {
    result.format = "uri";
  }
}

function convertStringSchema(schema: z.ZodString): OpenApiSchemaObject {
  const result: OpenApiSchemaObject = { type: "string" };
  for (const def of readCheckDefs(schema)) {
    if (def.check === "min_length") {
      result.minLength = numberField(def, "minimum");
    } else if (def.check === "max_length") {
      result.maxLength = numberField(def, "maximum");
    } else if (def.check === "string_format") {
      applyStringFormatCheck(result, def);
    }
  }
  return result;
}

function convertNumberSchema(schema: z.ZodNumber): OpenApiSchemaObject {
  const result: OpenApiSchemaObject = { type: "number" };
  // Read explicit bound checks only: zod 4 reports safe-integer limits through `minValue`/`maxValue` for `.int()`.
  for (const def of readCheckDefs(schema)) {
    if (def.check === "number_format" && (def.format === "safeint" || def.format === "int32")) {
      result.type = "integer";
    } else if (def.check === "greater_than") {
      result.minimum = numberField(def, "value");
    } else if (def.check === "less_than") {
      result.maximum = numberField(def, "value");
    }
  }
  return result;
}

function convertObjectSchema(schema: z.ZodObject, ctx: ConversionContext): OpenApiSchemaObject {
  const shape = schema.shape;
  const properties: Record<string, OpenApiSchemaObject> = {};
  const required: string[] = [];

  for (const key of Object.keys(shape)) {
    const fieldSchema = shape[key];
    if (!fieldSchema) {
      continue;
    }
    const { optional } = unwrapSchema(fieldSchema);
    properties[key] = convertSchemaNode(fieldSchema, ctx, true);
    if (!optional) {
      required.push(key);
    }
  }

  const out: OpenApiSchemaObject = {
    type: "object",
    additionalProperties: !(schema._zod.def.catchall instanceof z.ZodNever),
    properties,
  };
  if (required.length > 0) {
    out.required = required;
  }
  return out;
}

function convertArraySchema(schema: z.ZodArray, ctx: ConversionContext): OpenApiSchemaObject {
  const out: OpenApiSchemaObject = {
    type: "array",
    items: convertSchemaNode(schema.element, ctx, true),
  };
  for (const def of readCheckDefs(schema)) {
    if (def.check === "min_length") {
      out.minItems = numberField(def, "minimum");
    } else if (def.check === "max_length") {
      out.maxItems = numberField(def, "maximum");
    }
  }
  return out;
}

function convertDiscriminatedUnion(
  schema: z.ZodDiscriminatedUnion,
  ctx: ConversionContext,
): OpenApiSchemaObject {
  const options = schema.options.map((opt) => convertSchemaNode(opt, ctx, true));
  return {
    oneOf: options,
    discriminator: { propertyName: schema._zod.def.discriminator },
  };
}

function convertPrimitiveOrComposite(inner: ZodNode, ctx: ConversionContext): OpenApiSchemaObject {
  if (inner instanceof z.ZodString) {
    return convertStringSchema(inner);
  }
  if (inner instanceof z.ZodNumber) {
    return convertNumberSchema(inner);
  }
  if (inner instanceof z.ZodBoolean) {
    return { type: "boolean" };
  }
  if (inner instanceof z.ZodLiteral) {
    return { const: inner.value };
  }
  if (inner instanceof z.ZodEnum) {
    return { type: "string", enum: [...inner.options] };
  }
  if (inner instanceof z.ZodArray) {
    return convertArraySchema(inner, ctx);
  }
  if (inner instanceof z.ZodObject) {
    return convertObjectSchema(inner, ctx);
  }
  if (inner instanceof z.ZodDiscriminatedUnion) {
    return convertDiscriminatedUnion(inner, ctx);
  }
  throw new Error(`Unsupported Zod schema type in OpenAPI converter: ${inner.constructor.name}`);
}

function applyNullableWrapper(base: OpenApiSchemaObject, nullable: boolean): OpenApiSchemaObject {
  if (!nullable) {
    return base;
  }
  if (typeof base.type === "string") {
    return { ...base, type: [base.type, "null"] };
  }
  return { anyOf: [base, { type: "null" }] };
}

export function convertSchemaNode(
  schema: ZodNode,
  ctx: ConversionContext,
  allowRef: boolean,
): OpenApiSchemaObject {
  if (allowRef) {
    const directRef = ctx.componentNames.get(schema);
    if (directRef) {
      return { $ref: `#/components/schemas/${directRef}` };
    }
  }
  const { inner, nullable } = unwrapSchema(schema);
  if (allowRef) {
    const innerRef = ctx.componentNames.get(inner);
    if (innerRef) {
      return applyNullableWrapper({ $ref: `#/components/schemas/${innerRef}` }, nullable);
    }
  }
  const base = convertPrimitiveOrComposite(inner, ctx);
  return applyNullableWrapper(base, nullable);
}
