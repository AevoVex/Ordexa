import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { ApiOkResponse, ApiServiceUnavailableResponse, type SchemaObject } from "@nestjs/swagger";
import { healthResponseSchema, type HealthResponse } from "@ordexa/contracts";
import { PrismaService } from "./prisma/prisma.service";
import { event, errorFields } from "./observability/events";

@Controller("health")
export class HealthController {
  private available?: boolean;
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOkResponse({
    schema: healthResponseSchema.toJSONSchema({ target: "openapi-3.0" }) as SchemaObject,
  })
  @ApiServiceUnavailableResponse({ description: "PostgreSQL is unavailable" })
  async check(): Promise<HealthResponse> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch (error) {
      if (this.available !== false) event("postgres.unavailable", { ...errorFields(error), hint: "check database connectivity and docker compose ps db" }, "error");
      this.available = false;
      throw new ServiceUnavailableException("PostgreSQL is unavailable");
    }

    if (!this.available) event("postgres.available");
    this.available = true;
    return { status: "ok" };
  }
}
