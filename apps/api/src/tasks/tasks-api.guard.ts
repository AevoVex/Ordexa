import { timingSafeEqual } from "node:crypto";
import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Environment } from "../environment";

@Injectable()
export class TasksApiGuard implements CanActivate {
  constructor(private readonly config: ConfigService<Environment, true>) {}

  canActivate(context: ExecutionContext): boolean {
    const key = this.config.get("TASKS_API_KEY", { infer: true });
    if (!key) throw new ServiceUnavailableException("Task API is disabled");

    const { headers } = context.switchToHttp().getRequest<{ headers: { authorization?: string } }>();
    const expected = Buffer.from(key);
    const supplied = Buffer.from(/^Bearer (\S+)$/i.exec(headers.authorization ?? "")?.[1] ?? "");
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      throw new UnauthorizedException();
    }

    return true;
  }
}
