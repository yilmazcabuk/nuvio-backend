import {
  asNonEmptyString,
  asOptionalFiniteNumber,
  asOptionalString,
  DEFAULT_CORS_HEADERS,
  extractBearerToken,
  formatErrorForLog,
  jsonResponse,
  parseJsonObject,
  preflightResponse,
} from "../_shared/http.ts";

const CORS_HEADERS = { ...DEFAULT_CORS_HEADERS };
const SUPPORTED_TRACKERS = new Set(["mal", "anilist", "kitsu"]);

export type SupportedTracker = "mal" | "anilist" | "kitsu";

export interface TrackerLoginSession {
  code: string;
  tracker: SupportedTracker;
  owner_user_id: string;
  status: string;
  expires_at: string;
}

export interface TrackerSessionUpdatePayload {
  code: string;
  tracker: SupportedTracker;
  ownerUserId: string;
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number | null;
  trackerUserId: string | null;
  username: string | null;
}

export interface TrackerTvLoginExchangeDeps {
  getUserIdFromToken: (token: string) => Promise<string | null>;
  findSession: (
    code: string,
    tracker: SupportedTracker,
  ) => Promise<{ ok: true; session: TrackerLoginSession | null } | { ok: false; error: string }>;
  deleteExpiredSession: (code: string, ownerUserId: string) => Promise<void>;
  markSessionReady: (
    payload: TrackerSessionUpdatePayload,
  ) => Promise<{ ok: true; updated: boolean } | { ok: false; error: string }>;
  now?: () => Date;
  logError?: (message: string, detail?: string) => void;
}

export function createTrackerTvLoginExchangeHandler(deps: TrackerTvLoginExchangeDeps) {
  const now = deps.now ?? (() => new Date());
  const logError = deps.logError ?? ((msg, detail) => console.error(msg, detail ?? ""));

  return async (req: Request): Promise<Response> => {
    if (req.method === "OPTIONS") {
      return preflightResponse(CORS_HEADERS, 204);
    }

    if (req.method !== "POST") {
      return jsonResponse({ error: "method_not_allowed" }, 405, CORS_HEADERS);
    }

    const token = extractBearerToken(req);
    if (!token) {
      return jsonResponse({ error: "unauthorized" }, 401, CORS_HEADERS);
    }

    const parsedBody = await parseJsonObject(req);
    if (!parsedBody.ok) {
      return jsonResponse({ error: "bad_json" }, 400, CORS_HEADERS);
    }

    const code = asNonEmptyString(parsedBody.data.code);
    const tracker = asNonEmptyString(parsedBody.data.tracker);
    const accessToken = asNonEmptyString(parsedBody.data.access_token);
    const refreshToken = asOptionalString(parsedBody.data.refresh_token);
    const expiresIn = asOptionalFiniteNumber(parsedBody.data.expires_in);
    const trackerUserId = asOptionalString(parsedBody.data.tracker_user_id);
    const username = asOptionalString(parsedBody.data.username);

    if (!code || !tracker || !accessToken) {
      return jsonResponse({ error: "missing_required_field" }, 400, CORS_HEADERS);
    }

    if (!SUPPORTED_TRACKERS.has(tracker)) {
      return jsonResponse({ error: "bad_tracker" }, 400, CORS_HEADERS);
    }

    const validatedTracker = tracker as SupportedTracker;

    try {
      const userId = await deps.getUserIdFromToken(token);
      if (!userId) {
        return jsonResponse({ error: "unauthorized" }, 401, CORS_HEADERS);
      }

      const lookup = await deps.findSession(code, validatedTracker);
      if (!lookup.ok) {
        logError("tracker-tv-logins-exchange lookup failed:", lookup.error);
        return jsonResponse({ error: "lookup_failed" }, 500, CORS_HEADERS);
      }

      const session = lookup.session;
      if (!session) {
        return jsonResponse({ error: "session_not_found" }, 404, CORS_HEADERS);
      }

      // Check ownership before mutating or revealing expiration state.
      if (session.owner_user_id !== userId) {
        return jsonResponse({ error: "owner_mismatch" }, 403, CORS_HEADERS);
      }

      if (new Date(session.expires_at) < now()) {
        await deps.deleteExpiredSession(code, userId);
        return jsonResponse({ error: "session_expired" }, 410, CORS_HEADERS);
      }

      if (session.status !== "pending") {
        return jsonResponse({ error: "session_already_used" }, 409, CORS_HEADERS);
      }

      const updated = await deps.markSessionReady({
        code,
        tracker: validatedTracker,
        ownerUserId: userId,
        accessToken,
        refreshToken,
        expiresIn,
        trackerUserId,
        username,
      });

      if (!updated.ok) {
        logError("tracker-tv-logins-exchange update failed:", updated.error);
        return jsonResponse({ error: "update_failed" }, 500, CORS_HEADERS);
      }

      if (!updated.updated) {
        return jsonResponse({ error: "session_already_used" }, 409, CORS_HEADERS);
      }

      return jsonResponse({ ok: true }, 200, CORS_HEADERS);
    } catch (error) {
      logError("tracker-tv-logins-exchange unexpected error:", formatErrorForLog(error));
      return jsonResponse({ error: "server_error" }, 500, CORS_HEADERS);
    }
  };
}
