import {
  DEFAULT_CORS_HEADERS,
  extractBearerToken,
  formatErrorForLog,
  jsonResponse,
  preflightResponse,
} from "../_shared/http.ts";

const CORS_HEADERS = { ...DEFAULT_CORS_HEADERS };

export interface DeleteAccountDeps {
  getUserIdFromToken: (token: string) => Promise<string | null>;
  deleteUserById: (userId: string) => Promise<{ ok: true } | { ok: false; error: string }>;
  logError?: (message: string, detail?: string) => void;
}

export function createDeleteAccountHandler(deps: DeleteAccountDeps) {
  const logError = deps.logError ?? ((msg, detail) => console.error(msg, detail ?? ""));

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
      return preflightResponse(CORS_HEADERS, 204);
    }

    if (req.method !== "POST") {
      return jsonResponse({ error: "Method not allowed" }, 405, CORS_HEADERS);
    }

    const token = extractBearerToken(req);
    if (!token) {
      return jsonResponse({ error: "Missing Authorization header" }, 401, CORS_HEADERS);
    }

    try {
      const userId = await deps.getUserIdFromToken(token);
      if (!userId) {
        return jsonResponse({ error: "Invalid or expired session" }, 401, CORS_HEADERS);
      }

      const deletion = await deps.deleteUserById(userId);
      if (!deletion.ok) {
        logError("delete-account failed:", deletion.error);
        return jsonResponse({ error: "Failed to delete account" }, 500, CORS_HEADERS);
      }

      return jsonResponse({ success: true }, 200, CORS_HEADERS);
    } catch (error) {
      logError("delete-account unexpected error:", formatErrorForLog(error));
      return jsonResponse({ error: "Internal server error" }, 500, CORS_HEADERS);
    }
  };
}
