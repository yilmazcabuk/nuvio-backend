import "jsr:@supabase/functions-js@2.108.2/edge-runtime.d.ts";
import { createAdminClient, readSupabaseConfig } from "../_shared/supabase.ts";
import { createHealthCheckHandler } from "./handler.ts";

const config = readSupabaseConfig();
const adminClient = config ? createAdminClient(config) : null;

const handler = createHealthCheckHandler({
  pingDatabase: async () => {
    if (!adminClient) {
      return { ok: false, error: "Supabase environment variables are not configured" };
    }
    const { error } = await adminClient.rpc("health_ping").maybeSingle();
    if (error) {
      return { ok: false, error: error.message };
    }
    return { ok: true };
  },
});

Deno.serve(handler);
