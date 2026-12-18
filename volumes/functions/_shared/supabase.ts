import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.108.2";

export interface SupabaseEnvConfig {
  url: string;
  anonKey: string;
  serviceRoleKey: string;
}

const SERVER_CLIENT_OPTIONS = {
  auth: {
    autoRefreshToken: false,
    persistSession: false,
  },
} as const;

export function readSupabaseConfig(
  getEnv: (name: string) => string | undefined = (name) => Deno.env.get(name),
): SupabaseEnvConfig | null {
  const url = getEnv("SUPABASE_URL")?.trim();
  const anonKey = getEnv("SUPABASE_ANON_KEY")?.trim();
  const serviceRoleKey = getEnv("SUPABASE_SERVICE_ROLE_KEY")?.trim();

  if (!url || !anonKey || !serviceRoleKey) {
    return null;
  }

  return { url, anonKey, serviceRoleKey };
}

export function createAdminClient(config: Pick<SupabaseEnvConfig, "url" | "serviceRoleKey">): SupabaseClient {
  return createClient(config.url, config.serviceRoleKey, SERVER_CLIENT_OPTIONS);
}

export function createAnonClient(config: Pick<SupabaseEnvConfig, "url" | "anonKey">): SupabaseClient {
  return createClient(config.url, config.anonKey, SERVER_CLIENT_OPTIONS);
}

export function createUserClient(
  config: Pick<SupabaseEnvConfig, "url" | "anonKey">,
  accessToken: string,
): SupabaseClient {
  return createClient(config.url, config.anonKey, {
    ...SERVER_CLIENT_OPTIONS,
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });
}
