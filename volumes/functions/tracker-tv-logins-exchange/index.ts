// Edge function invoked by the phone companion web app after it finishes
// OAuth against MyAnimeList, AniList, or Kitsu. The phone posts the tokens
// here; this function stashes them into the TV's pending session row so the
// TV's next `poll_tracker_tv_login_session` returns them.
import "jsr:@supabase/functions-js@2.108.2/edge-runtime.d.ts";
import { createAdminClient, createUserClient, readSupabaseConfig } from "../_shared/supabase.ts";
import {
  createTrackerTvLoginExchangeHandler,
  type TrackerLoginSession,
} from "./handler.ts";

const config = readSupabaseConfig();
const adminClient = config ? createAdminClient(config) : null;

const handler = createTrackerTvLoginExchangeHandler({
  getUserIdFromToken: async (token) => {
    if (!config) {
      throw new Error("Supabase environment variables are not configured");
    }
    const userClient = createUserClient(config, token);
    const { data, error } = await userClient.auth.getUser();
    if (error || !data?.user) {
      return null;
    }
    return data.user.id;
  },
  findSession: async (code, tracker) => {
    if (!adminClient) {
      return { ok: false, error: "Supabase environment variables are not configured" };
    }
    const { data, error } = await adminClient
      .from("tracker_tv_login_sessions")
      .select("code, tracker, owner_user_id, status, expires_at")
      .eq("code", code)
      .eq("tracker", tracker)
      .maybeSingle();
    if (error) {
      return { ok: false, error: error.message };
    }
    return { ok: true, session: (data as TrackerLoginSession | null) ?? null };
  },
  deleteExpiredSession: async (code, ownerUserId) => {
    if (!adminClient) return;
    await adminClient
      .from("tracker_tv_login_sessions")
      .delete()
      .eq("code", code)
      .eq("owner_user_id", ownerUserId);
  },
  markSessionReady: async (payload) => {
    if (!adminClient) {
      return { ok: false, error: "Supabase environment variables are not configured" };
    }
    const { data, error } = await adminClient
      .from("tracker_tv_login_sessions")
      .update({
        status: "ready",
        access_token: payload.accessToken,
        refresh_token: payload.refreshToken,
        expires_in: payload.expiresIn,
        tracker_user_id: payload.trackerUserId,
        tracker_username: payload.username,
      })
      .eq("code", payload.code)
      .eq("tracker", payload.tracker)
      .eq("owner_user_id", payload.ownerUserId)
      .eq("status", "pending")
      .select("code");
    if (error) {
      return { ok: false, error: error.message };
    }
    return { ok: true, updated: Array.isArray(data) && data.length === 1 };
  },
});

Deno.serve(handler);
