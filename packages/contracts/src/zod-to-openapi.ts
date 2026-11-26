import { z } from "zod";

export type OpenApiSchemaObject = Record<string, unknown>;
export type AnyZodSchema = z.ZodType<unknown, z.ZodTypeDef, unknown>;

export interface ConversionContext {
  readonly componentNames: ReadonlyMap<AnyZodSchema, string>;
}

function unwrapSchema(schema: AnyZodSchema): {
  readonly inner: AnyZodSchema;
  readonly optional: boolean;
  readonly nullable: boolean;
} {
  let current: AnyZodSchema = schema;
  let optional = false;
  let nullable = false;

  while (true) {
    if (current instanceof z.ZodOptional) {
      optional = true;
      current = current._def.innerType;
      continue;
    }
    if (current instanceof z.ZodNullable) {
      nullable = true;
      current = current._def.innerType;
      continue;
    }
    if (current instanceof z.ZodEffects) {
      current = current._def.schema;
      continue;
    }
    break;
  }

  return { inner: current, optional, nullable };
}

function convertStringSchema(schema: z.ZodString): OpenApiSchemaObject {
  const result: OpenApiSchemaObject = { type: "string" };
  for (const check of schema._def.checks) {
    if (check.kind === "min") {
      result.minLength = check.value;
    } else if (check.kind === "max") {
      result.maxLength = check.value;
    } else if (check.kind === "regex") {
      result.pattern = check.regex.source;
    } else if (check.kind === "url") {
      result.format = "uri";
    }
  }
  return result;
}

function convertNumberSchema(schema: z.ZodNumber): OpenApiSchemaObject {
  const result: OpenApiSchemaObject = { type: "number" };
  for (const check of schema._def.checks) {
    if (check.kind === "int") {
      result.type = "integer";
    } else if (check.kind === "min") {
      result.minimum = check.value;
    } else if (check.kind === "max") {
      result.maximum = check.value;
    }
  }
  return result;
}

function convertObjectSchema(
  schema: z.ZodObject<z.ZodRawShape>,
  ctx: ConversionContext,
): OpenApiSchemaObject {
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
    additionalProperties: schema._def.unknownKeys !== "strict",
    properties,
  };
  if (required.length > 0) {
    out.required = required;
  }
  return out;
}

function convertArraySchema(
  schema: z.ZodArray<AnyZodSchema>,
  ctx: ConversionContext,
): OpenApiSchemaObject {
  const out: OpenApiSchemaObject = {
    type: "array",
    items: convertSchemaNode(schema.element, ctx, true),
  };
  if (schema._def.minLength !== null) {
    out.minItems = schema._def.minLength.value;
  }
  if (schema._def.maxLength !== null) {
    out.maxItems = schema._def.maxLength.value;
  }
  return out;
}

function convertDiscriminatedUnion(
  schema: z.ZodDiscriminatedUnion<string, z.ZodDiscriminatedUnionOption<string>[]>,
  ctx: ConversionContext,
): OpenApiSchemaObject {
  const options = schema.options.map((opt) => convertSchemaNode(opt, ctx, true));
  return {
    oneOf: options,
    discriminator: { propertyName: schema.discriminator },
  };
}

function convertPrimitiveOrComposite(
  inner: AnyZodSchema,
  ctx: ConversionContext,
): OpenApiSchemaObject {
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
    return { const: inner._def.value };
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
  schema: AnyZodSchema,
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
