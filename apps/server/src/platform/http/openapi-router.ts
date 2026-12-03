import { createRoute, OpenAPIHono, type RouteConfig } from "@hono/zod-openapi";
import type { ApiRouteSpec, ErrorCode } from "@pcr/contracts";
import { toRouteConfig } from "@pcr/contracts/codegen";
import type { Context, Env, MiddlewareHandler } from "hono";
import { HTTPException } from "hono/http-exception";
import type { BlankEnv } from "hono/types";
import type { ZodError, ZodType, z } from "zod";

export type ToOpenApiPath<TPath extends string> = TPath extends `${infer Prefix}:${infer Rest}`
  ? Rest extends `${infer Param}/${infer Tail}`
    ? `${Prefix}{${Param}}/${ToOpenApiPath<Tail>}`
    : `${Prefix}{${Rest}}`
  : TPath;

type ExtractPathParamNames<TPath extends string> = TPath extends `${string}:${infer Rest}`
  ? Rest extends `${infer Param}/${infer Tail}`
    ? Param | ExtractPathParamNames<Tail>
    : Rest
  : never;

type ContractParamsZod<TPath extends string> = z.ZodObject<{
  [K in ExtractPathParamNames<TPath>]: z.ZodString;
}>;

type EffectiveRequestSchema<
  TSpec extends ApiRouteSpec,
  TReqOverride extends ZodType | undefined,
> = TReqOverride extends ZodType
  ? TReqOverride
  : TSpec extends { readonly requestSchema: infer S extends ZodType }
    ? S
    : undefined;

type ContractRequestField<TPath extends string, TReqSchema extends ZodType | undefined> = [
  ExtractPathParamNames<TPath>,
] extends [never]
  ? TReqSchema extends ZodType
    ? {
        readonly request: {
          readonly body: {
            readonly required: true;
            readonly content: {
              readonly "application/json": {
                readonly schema: TReqSchema;
              };
            };
          };
        };
      }
    : Record<never, never>
  : TReqSchema extends ZodType
    ? {
        readonly request: {
          readonly params: ContractParamsZod<TPath>;
          readonly body: {
            readonly required: true;
            readonly content: {
              readonly "application/json": {
                readonly schema: TReqSchema;
              };
            };
          };
        };
      }
    : {
        readonly request: {
          readonly params: ContractParamsZod<TPath>;
        };
      };

export type TypedContractRouteConfig<
  TSpec extends ApiRouteSpec,
  TReqOverride extends ZodType | undefined = undefined,
> = Omit<RouteConfig, "method" | "path" | "request"> & {
  readonly method: Lowercase<TSpec["method"]>;
  readonly path: ToOpenApiPath<TSpec["path"]>;
} & ContractRequestField<TSpec["path"], EffectiveRequestSchema<TSpec, TReqOverride>>;

export interface ContractRouteOptions<TReqOverride extends ZodType | undefined = undefined> {
  readonly requestSchemaOverride?: TReqOverride;
  readonly middleware?: readonly MiddlewareHandler[];
}

/**
 * Builds a `@hono/zod-openapi` route directly from an `@pcr/contracts` `ApiRouteSpec`
 * via `toRouteConfig(spec)` (ADR 0010 D-H), preserving compile-time path param and
 * request JSON schema types while ensuring route middleware (auth, region, HMAC v3)
 * executes strictly before Zod body/param parsing.
 */
export function createContractRoute<
  const TSpec extends ApiRouteSpec,
  TReqOverride extends ZodType | undefined = undefined,
>(
  spec: TSpec,
  options?: ContractRouteOptions<TReqOverride>,
): TypedContractRouteConfig<TSpec, TReqOverride> & {
  getRoutingPath(): string;
} {
  const base = toRouteConfig(spec);
  const overrideSchema = options?.requestSchemaOverride;
  const request =
    overrideSchema !== undefined
      ? {
          ...base.request,
          body: {
            required: true,
            content: { "application/json": { schema: overrideSchema } },
          },
        }
      : base.request;

  const config: RouteConfig & { middleware?: MiddlewareHandler[] } = {
    ...base,
    ...(request !== undefined ? { request } : {}),
    ...(options?.middleware !== undefined ? { middleware: [...options.middleware] } : {}),
  };
  return createRoute(config) as unknown as TypedContractRouteConfig<TSpec, TReqOverride> & {
    getRoutingPath(): string;
  };
}

export function formatZodValidationMessage(error: ZodError, fallback: string): string {
  const firstIssue = error.issues[0];
  if (!firstIssue) {
    return fallback;
  }
  const pathLabel = firstIssue.path.length > 0 ? `${firstIssue.path.join(".")}: ` : "";
  return `${pathLabel}${firstIssue.message}`;
}

export interface OpenApiServerAppOptions {
  readonly validationError: (c: Context, message: string) => Response;
  readonly httpExceptionError: (
    c: Context,
    status: 400 | 401 | 403,
    code: ErrorCode,
    message: string,
  ) => Response;
  readonly unexpectedError: (c: Context, err: unknown) => Response;
}

function mapHttpExceptionStatus(
  c: Context,
  err: HTTPException,
  options: OpenApiServerAppOptions,
): Response {
  if (err.status === 400 || err.status === 415) {
    return options.httpExceptionError(c, 400, "INVALID_PAYLOAD", err.message || "Invalid payload");
  }
  if (err.status === 401) {
    return options.httpExceptionError(
      c,
      401,
      "AUTH_UNAUTHENTICATED",
      err.message || "Unauthenticated",
    );
  }
  if (err.status === 403) {
    return options.httpExceptionError(c, 403, "REGION_MISMATCH", err.message || "Forbidden");
  }
  return options.unexpectedError(c, err);
}

/**
 * Instantiates an `OpenAPIHono` server router with unified `ApiError` validation failure
 * formatting (`defaultHook`) and fail-closed `HTTPException` handling.
 */
export type ServerOpenApiApp = OpenAPIHono<BlankEnv>;

export function createOpenApiServerApp<E extends Env = BlankEnv>(
  options: OpenApiServerAppOptions,
): OpenAPIHono<E> {
  const app = new OpenAPIHono<E>({
    defaultHook: (result, c) => {
      if (!result.success) {
        const message = formatZodValidationMessage(result.error, "Invalid request payload");
        return options.validationError(c, message);
      }
      return undefined;
    },
  });

  app.onError((err, c) => {
    if (err instanceof HTTPException) {
      return mapHttpExceptionStatus(c, err, options);
    }
    return options.unexpectedError(c, err);
  });

  return app;
}

/**
 * Validates outgoing JSON response payloads against the route's contract `responseSchema`
 * at both compile time and runtime before serializing.
 */
export function jsonContractOk<TSpec extends ApiRouteSpec>(
  c: Context,
  spec: TSpec,
  payload: z.input<TSpec["responseSchema"]>,
): Response {
  const parsed = spec.responseSchema.parse(payload);
  return c.json(parsed, 200);
}
