/* eslint-disable no-console */
// ═══════════════════════════════════════════════════════════════
// 🦅 GymFlow SaaS — Structured Multi-Tenant Observability Logger
// Lightweight, low-overhead JSON telemetry tagging tenantId & branchId
// ═══════════════════════════════════════════════════════════════

export type LogLevel = "info" | "warn" | "error" | "debug";

export interface LogContext {
  tenantId?: string;
  branchId?: string;
  userId?: string;
  path?: string;
  durationMs?: number;
  [key: string]: unknown;
}

const MAX_LOG_STRING_LEN = 2000;

function sanitizeLogString(value: string): string {
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, " ");
  return cleaned.length > MAX_LOG_STRING_LEN
    ? cleaned.slice(0, MAX_LOG_STRING_LEN) + "...[truncated]"
    : cleaned;
}

function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[max-depth]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return sanitizeLogString(value);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeLogValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const safeObj: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 30)) {
      safeObj[sanitizeLogString(k)] = sanitizeLogValue(v, depth + 1);
    }
    return safeObj;
  }
  return sanitizeLogString(String(value));
}

function normalizeArgs(arg1: unknown, arg2?: unknown): { msg: string; ctx?: LogContext } {
  if (typeof arg1 === "string") {
    return {
      msg: sanitizeLogString(arg1),
      ctx:
        typeof arg2 === "object" && arg2 !== null
          ? (sanitizeLogValue(arg2) as LogContext)
          : undefined,
    };
  }
  if (typeof arg1 === "object" && arg1 !== null) {
    const msg = typeof arg2 === "string" ? sanitizeLogString(arg2) : "Log event";
    return {
      msg,
      ctx: sanitizeLogValue(arg1) as LogContext,
    };
  }
  return { msg: sanitizeLogString(String(arg1)), ctx: undefined };
}

function formatLog(level: LogLevel, arg1: unknown, arg2?: unknown) {
  const timestamp = new Date().toISOString();
  const { msg, ctx } = normalizeArgs(arg1, arg2);

  // Extract safe routing metadata while preventing context keys from overwriting reserved log fields
  const { tenantId, branchId, userId, path, durationMs, ...restCtx } = ctx ?? {};

  const entry = {
    timestamp,
    level,
    message: msg,
    ...(tenantId !== undefined ? { tenantId } : {}),
    ...(branchId !== undefined ? { branchId } : {}),
    ...(userId !== undefined ? { userId } : {}),
    ...(path !== undefined ? { path } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(Object.keys(restCtx).length > 0 ? { context: restCtx } : {}),
  };

  if (process.env.NODE_ENV === "production") {
    return JSON.stringify(entry);
  }

  const prefix = `[${timestamp}] [${level.toUpperCase()}]`;
  const tenantTag = tenantId ? ` [tenant:${String(tenantId)}]` : "";
  const branchTag = branchId ? ` [branch:${String(branchId)}]` : "";
  return `${prefix}${tenantTag}${branchTag} ${msg}`;
}

export const logger = {
  info(arg1: unknown, arg2?: unknown) {
    console.log(formatLog("info", arg1, arg2));
  },
  warn(arg1: unknown, arg2?: unknown) {
    console.warn(formatLog("warn", arg1, arg2));
  },
  error(arg1: unknown, arg2?: unknown, arg3?: unknown) {
    if (arg1 instanceof Error) {
      const errCtx = {
        errorName: arg1.name,
        errorMessage: arg1.message,
        stack: arg1.stack,
        ...(typeof arg2 === "object" && arg2 !== null ? (arg2 as object) : {}),
      };
      const msg = typeof arg2 === "string" ? arg2 : typeof arg3 === "string" ? arg3 : arg1.message;
      console.error(formatLog("error", msg, errCtx));
    } else {
      console.error(formatLog("error", arg1, arg2));
    }
  },
  debug(arg1: unknown, arg2?: unknown) {
    if (process.env.NODE_ENV !== "production" || process.env.DEBUG === "true") {
      console.debug(formatLog("debug", arg1, arg2));
    }
  },
};

export default logger;
