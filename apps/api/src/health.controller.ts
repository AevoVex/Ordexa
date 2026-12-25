import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { ApiOkResponse, ApiServiceUnavailableResponse, type SchemaObject } from "@nestjs/swagger";
import { healthResponseSchema, type HealthResponse } from "@ordexa/contracts";
import { PrismaService } from "./prisma/prisma.service";

@Controller("health")
export class HealthController {
  constructor(private readonly prisma: PrismaService) {}

  @Get()
  @ApiOkResponse({
    schema: healthResponseSchema.toJSONSchema({ target: "openapi-3.0" }) as SchemaObject,
  })
  @ApiServiceUnavailableResponse({ description: "PostgreSQL is unavailable" })
  async check(): Promise<HealthResponse> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
    } catch {
      throw new ServiceUnavailableException("PostgreSQL is unavailable");
    }

    return { status: "ok" };
  }
}
