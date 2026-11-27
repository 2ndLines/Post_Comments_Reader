import type { ErrorCode } from "@pcr/contracts";

export class OpsClosureError extends Error {
  readonly statusCode: 400 | 403 | 404 | 409;
  readonly errorCode: ErrorCode;

  constructor(statusCode: 400 | 403 | 404 | 409, errorCode: ErrorCode, message: string) {
    super(message);
    this.name = "OpsClosureError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
  }
}
