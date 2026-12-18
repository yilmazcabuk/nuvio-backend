import "jsr:@supabase/functions-js@2.108.2/edge-runtime.d.ts";
import { createAdminClient, createUserClient, readSupabaseConfig } from "../_shared/supabase.ts";
import { createDeleteAccountHandler } from "./handler.ts";

const config = readSupabaseConfig();
const adminClient = config ? createAdminClient(config) : null;

const handler = createDeleteAccountHandler({
  getUserIdFromToken: async (token) => {
    if (!config) {
      throw new Error("Supabase environment variables are not configured");
    }
    const userClient = createUserClient(config, token);
    const { data, error } = await userClient.auth.getUser();
    if (error || !data.user) {
      return null;
    }
    return data.user.id;
  },
  deleteUserById: async (userId) => {
    if (!adminClient) {
      return { ok: false, error: "Supabase environment variables are not configured" };
    }
    const { error } = await adminClient.auth.admin.deleteUser(userId);
    if (error) {
      return { ok: false, error: error.message };
    }
    return { ok: true };
  },
});

Deno.serve(handler);
