import {
  asNonEmptyString,
  DEFAULT_CORS_HEADERS,
  formatErrorForLog,
  jsonResponse,
  parseJsonObject,
  preflightResponse,
} from "../_shared/http.ts";

const CORS_HEADERS = { ...DEFAULT_CORS_HEADERS };

export interface TvLoginSessionTokens {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
}

export interface TvLoginExchangeDeps {
  consumeSession: (
    code: string,
    deviceNonce: string,
  ) => Promise<{ ok: true; approvedUserId: string } | { ok: false; error: string }>;
  getUserEmailById: (userId: string) => Promise<string | null>;
  generateMagicLinkTokenHash: (
    email: string,
  ) => Promise<{ ok: true; tokenHash: string } | { ok: false; error: string }>;
  verifyMagicLinkTokenHash: (
    tokenHash: string,
  ) => Promise<{ ok: true; session: TvLoginSessionTokens } | { ok: false; error: string }>;
  logError?: (message: string, detail?: string) => void;
}

export function extractTokenHashFromLinkProperties(properties?: {
  hashed_token?: string | null;
  action_link?: string | null;
}): string | null {
  if (typeof properties?.hashed_token === "string" && properties.hashed_token.length > 0) {
    return properties.hashed_token;
  }

  if (typeof properties?.action_link === "string" && properties.action_link.length > 0) {
    try {
      const tokenHash = new URL(properties.action_link).searchParams.get("token_hash");
      return tokenHash && tokenHash.length > 0 ? tokenHash : null;
    } catch {
      return null;
    }
  }

  return null;
}

export function createTvLoginExchangeHandler(deps: TvLoginExchangeDeps) {
  const logError = deps.logError ?? ((msg, detail) => console.error(msg, detail ?? ""));

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
      return preflightResponse(CORS_HEADERS, 204);
    }

    if (req.method !== "POST") {
      return jsonResponse({ error: "Method not allowed" }, 405, CORS_HEADERS);
    }

    const parsedBody = await parseJsonObject(req);
    if (!parsedBody.ok) {
      return jsonResponse({ error: "Invalid JSON body" }, 400, CORS_HEADERS);
    }

    const code = asNonEmptyString(parsedBody.data.code);
    const deviceNonce = asNonEmptyString(parsedBody.data.device_nonce);
    if (!code || !deviceNonce) {
      return jsonResponse({ error: "code and device_nonce are required" }, 400, CORS_HEADERS);
    }

    try {
      const consumed = await deps.consumeSession(code, deviceNonce);
      if (!consumed.ok) {
        return jsonResponse({ error: consumed.error }, 400, CORS_HEADERS);
      }

      const email = await deps.getUserEmailById(consumed.approvedUserId);
      if (!email) {
        return jsonResponse({ error: "Approved user email not found" }, 400, CORS_HEADERS);
      }

      const link = await deps.generateMagicLinkTokenHash(email);
      if (!link.ok) {
        logError("tv-logins-exchange generateLink failed:", link.error);
        return jsonResponse({ error: "Failed to create login token" }, 500, CORS_HEADERS);
      }

      const verified = await deps.verifyMagicLinkTokenHash(link.tokenHash);
      if (!verified.ok) {
        logError("tv-logins-exchange verifyOtp failed:", verified.error);
        return jsonResponse({ error: "Session exchange failed" }, 500, CORS_HEADERS);
      }

      return jsonResponse(verified.session, 200, CORS_HEADERS);
    } catch (error) {
      logError("tv-logins-exchange unexpected error:", formatErrorForLog(error));
      return jsonResponse({ error: "Internal server error" }, 500, CORS_HEADERS);
    }
  };
}
