import {
  createCorsHeaders,
  formatErrorForLog,
  jsonResponse,
  preflightResponse,
} from "../_shared/http.ts";

const HEALTH_CORS_HEADERS = createCorsHeaders("GET, HEAD, OPTIONS", "Content-Type");
const SLOW_LATENCY_THRESHOLD_MS = 3000;

export interface HealthCheckDeps {
  pingDatabase: () => Promise<{ ok: true } | { ok: false; error: string }>;
  now?: () => number;
  logError?: (message: string, detail?: string) => void;
}

export function createHealthCheckHandler(deps: HealthCheckDeps) {
  const now = deps.now ?? (() => Date.now());
  const logError = deps.logError ?? ((msg, detail) => console.error(msg, detail ?? ""));

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
      return preflightResponse(HEALTH_CORS_HEADERS, 204);
    }

    if (req.method !== "GET" && req.method !== "HEAD") {
      return jsonResponse({ error: "Method not allowed" }, 405, HEALTH_CORS_HEADERS);
    }

    const start = now();

    try {
      const result = await deps.pingDatabase();
      const latencyMs = Math.max(0, now() - start);
      const timestamp = new Date(now()).toISOString();

      if (!result.ok) {
        logError("health-check database query failed:", result.error);
        return jsonResponse(
          {
            status: "degraded",
            database: "error",
            latency_ms: latencyMs,
            timestamp,
          },
          503,
          HEALTH_CORS_HEADERS,
        );
      }

      return jsonResponse(
        {
          status: latencyMs < SLOW_LATENCY_THRESHOLD_MS ? "healthy" : "slow",
          database: "connected",
          latency_ms: latencyMs,
          timestamp,
        },
        200,
        HEALTH_CORS_HEADERS,
      );
    } catch (error) {
      const latencyMs = Math.max(0, now() - start);
      logError("health-check database unreachable:", formatErrorForLog(error));
      return jsonResponse(
        {
          status: "down",
          database: "unreachable",
          latency_ms: latencyMs,
          timestamp: new Date(now()).toISOString(),
        },
        503,
        HEALTH_CORS_HEADERS,
      );
    }
  };
}
