import { type CallHandler, type ExecutionContext, HttpException, type NestInterceptor } from "@nestjs/common";
import { performance } from "node:perf_hooks";
import { tap } from "rxjs";
import { errorFields, event } from "./events";

export class HttpLog implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const controller = context.getClass().name;
    if (controller === "HealthController") return next.handle();
    const route = context.getHandler().name;
    const http = context.switchToHttp();
    const started = performance.now();
    const fields = { controller, route, method: http.getRequest<{ method: string }>().method };
    return next.handle().pipe(tap({
      complete: () => event("http.finished", { ...fields, status: http.getResponse<{ statusCode: number }>().statusCode, durationMs: Math.round(performance.now() - started) }),
      error: (error: unknown) => event("http.failed", { ...fields, status: error instanceof HttpException ? error.getStatus() : 500,
        ...errorFields(error), durationMs: Math.round(performance.now() - started) }, "warn"),
    }));
  }
}
