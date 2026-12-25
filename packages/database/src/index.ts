import { PrismaPg } from "@prisma/adapter-pg";

export { Prisma, PrismaClient } from "./generated/prisma/client";

export function createPostgresAdapter(connectionString: string): PrismaPg {
  return new PrismaPg({ connectionString, connectionTimeoutMillis: 3000 });
}
