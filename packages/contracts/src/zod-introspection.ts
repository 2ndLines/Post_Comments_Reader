import type { z } from "zod";

/** A schema as route specs and callers see it (classic API, e.g. `safeParse`). */
export type AnyZodSchema = z.ZodType;

/** Any schema node, including the core types `unwrap()` returns. */
export type ZodNode = z.core.$ZodType;

/** A schema check's definition as a plain record (zod 4 keeps it at `check._zod.def`). */
export type ZodCheckDefRecord = Readonly<Record<string, unknown>>;

/** Returns the definitions of the checks attached to a schema, in declaration order. */
export function readCheckDefs(schema: ZodNode): readonly ZodCheckDefRecord[] {
  const checks = schema._zod.def.checks ?? [];
  return checks.map((check) => check._zod.def as unknown as ZodCheckDefRecord);
}
