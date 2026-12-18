import "jsr:@supabase/functions-js@2.108.2/edge-runtime.d.ts";
import { createAdminClient, createAnonClient, readSupabaseConfig } from "../_shared/supabase.ts";
import {
  createTvLoginExchangeHandler,
  extractTokenHashFromLinkProperties,
} from "./handler.ts";

const config = readSupabaseConfig();
const adminClient = config ? createAdminClient(config) : null;
const anonClient = config ? createAnonClient(config) : null;

const handler = createTvLoginExchangeHandler({
  consumeSession: async (code, deviceNonce) => {
    if (!adminClient) {
      throw new Error("Supabase environment variables are not configured");
    }
    const { data, error } = await adminClient.rpc("consume_tv_login_session", {
      p_code: code,
      p_device_nonce: deviceNonce,
    });
    if (error) {
      return { ok: false, error: error.message };
    }
    const row = Array.isArray(data) ? data[0] : data;
    const approvedUserId = typeof row?.approved_user_id === "string" ? row.approved_user_id : "";
    if (!approvedUserId) {
      return { ok: false, error: "No approved user found" };
    }
    return { ok: true, approvedUserId };
  },
  getUserEmailById: async (userId) => {
    if (!adminClient) {
      throw new Error("Supabase environment variables are not configured");
    }
    const { data, error } = await adminClient.auth.admin.getUserById(userId);
    if (error || !data?.user?.email) {
      return null;
    }
    return data.user.email;
  },
  generateMagicLinkTokenHash: async (email) => {
    if (!adminClient) {
      throw new Error("Supabase environment variables are not configured");
    }
    const { data, error } = await adminClient.auth.admin.generateLink({
      type: "magiclink",
      email,
      options: { redirectTo: "https://example.com/ignore" },
    });
    if (error) {
      return { ok: false, error: error.message };
    }
    const properties = (data as { properties?: { hashed_token?: string; action_link?: string } } | null)?.properties;
    const tokenHash = extractTokenHashFromLinkProperties(properties);
    if (!tokenHash) {
      return { ok: false, error: "Failed to extract token_hash from generated magic link" };
    }
    return { ok: true, tokenHash };
  },
  verifyMagicLinkTokenHash: async (tokenHash) => {
    if (!anonClient) {
      throw new Error("Supabase environment variables are not configured");
    }
    const { data, error } = await anonClient.auth.verifyOtp({
      type: "magiclink",
      token_hash: tokenHash,
    });
    if (error || !data?.session) {
      return { ok: false, error: error?.message ?? "Missing session in verifyOtp response" };
    }
    return {
      ok: true,
      session: {
        access_token: data.session.access_token,
        refresh_token: data.session.refresh_token,
        token_type: data.session.token_type,
        expires_in: data.session.expires_in,
      },
    };
  },
});

Deno.serve(handler);
