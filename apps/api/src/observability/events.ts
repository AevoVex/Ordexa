import { Logger } from "@nestjs/common";
import { AsyncLocalStorage } from "node:async_hooks";
import { createWriteStream, mkdirSync, type WriteStream } from "node:fs";
import { isIP } from "node:net";
import { resolve } from "node:path";
import { GrammyError, HttpError } from "grammy";

type Fields = Record<string, string | number | boolean | undefined>;
const context = new AsyncLocalStorage<Fields>();
const logger = new Logger("Ordexa");
let directory = "";
let day = "";
let stream: WriteStream | undefined;

export function configureEventLog(path: string) {
  directory = path;
  day = "";
  stream?.end();
  stream = undefined;
}

export function withLogContext<T>(fields: Fields, run: () => T): T {
  return context.run({ ...context.getStore(), ...fields }, run);
}

function fileUnavailable() {
  directory = "";
  logger.warn("Cannot write diagnostic file; continuing on stdout");
}

export function event(name: string, fields: Fields = {}, level: "log" | "warn" | "error" = "log") {
  const timestamp = new Date().toISOString();
  const line = JSON.stringify({ timestamp, level: level === "log" ? "info" : level, event: name, ...context.getStore(), ...fields });
  logger[level](line);
  if (!directory) return;
  try {
    if (day !== timestamp.slice(0, 10)) {
      day = timestamp.slice(0, 10);
      stream?.end();
      mkdirSync(directory, { recursive: true });
      stream = createWriteStream(resolve(directory, `ordexa-${day}.jsonl`), { flags: "a" });
      stream.on("error", fileUnavailable);
    }
    stream?.write(line + "\n");
  } catch {
    fileUnavailable();
  }
}

// Only diagnostic fields. Error messages, URLs and stacks may contain tokens or user text.
export function errorFields(error: unknown, databasePort?: number): Fields {
  if (error instanceof GrammyError) return { component: "telegram", method: error.method, telegramCode: error.error_code };
  if (error instanceof HttpError) return { ...errorFields(error.error), component: "telegram" };
  const fields: Fields = {};
  const endpoints = new Set<string>();
  const codes = new Set<string>();
  const visited = new Set<object>();
  function inspect(value: unknown, depth: number) {
    if (!value || typeof value !== "object" || depth > 4 || visited.has(value)) return;
    visited.add(value);
    if (value instanceof Error && !fields.errorType && /^[\w.]{1,80}$/.test(value.name)) fields.errorType = value.name;
    if (value instanceof Error && !fields.location) {
      const frame = value.stack?.split("\n").find(line => /^\s+at /.test(line) && /[\\/]apps[\\/]api[\\/](src|dist)[\\/]/.test(line));
      const location = frame?.match(/[\\/]apps[\\/]api[\\/](?:src|dist)[\\/]([\w./\\-]+\.[jt]s:\d+:\d+)\)?$/)?.[1];
      if (location) fields.location = location.replaceAll("\\", "/");
    }
    if ("code" in value && typeof value.code === "string" && /^[A-Z0-9_]{1,40}$/.test(value.code)) {
      codes.add(value.code);
      if (/^P\d{4}$/.test(value.code)) fields.component = "postgres";
    }
    if ("syscall" in value && value.syscall === "connect" && "port" in value && typeof value.port === "number") {
      const addr = "address" in value && typeof value.address === "string" && isIP(value.address) ? value.address : "?";
      endpoints.add(`${addr.includes(":") ? "[" + addr + "]" : addr}:${value.port}`);
      if (value.port === databasePort && !fields.component) fields.hint = "check PostgreSQL connectivity and docker compose ps db";
    }
    if ("cause" in value) inspect(value.cause, depth + 1);
    if ("errors" in value && Array.isArray(value.errors)) value.errors.slice(0, 4).forEach(item => inspect(item, depth + 1));
  }
  inspect(error, 0);
  if (codes.size) fields.codes = [...codes].join(",");
  if (endpoints.size) fields.connectTo = [...endpoints].join(",");
  if (codes.has("P2021") || codes.has("P2022")) fields.hint = "check prisma migrate status";
  return fields;
}
