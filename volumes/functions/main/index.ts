// Adapted from Supabase self-hosting configuration and modified for Nuvio.
import * as jose from "https://deno.land/x/jose@v4.14.4/index.ts";
import { formatErrorForLog } from "../_shared/http.ts";
import { extractAuthToken, resolveServiceName } from "./router.ts";

console.log("main function started");

const JWT_SECRET = Deno.env.get("JWT_SECRET");
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const VERIFY_JWT = Deno.env.get("VERIFY_JWT") === "true";

// Create JWKS for ES256/RS256 tokens (newer asymmetric tokens).
let supabaseJwtKeys: ReturnType<typeof jose.createRemoteJWKSet> | null = null;
if (SUPABASE_URL) {
  try {
    supabaseJwtKeys = jose.createRemoteJWKSet(
      new URL("/auth/v1/.well-known/jwks.json", SUPABASE_URL),
    );
  } catch (error) {
    console.error("Failed to initialize JWKS from SUPABASE_URL:", formatErrorForLog(error));
  }
}

async function isValidLegacyJWT(jwt: string): Promise<boolean> {
  if (!JWT_SECRET) {
    console.error("JWT_SECRET not available for HS256 token verification");
    return false;
  }

  const secretKey = new TextEncoder().encode(JWT_SECRET);
  try {
    await jose.jwtVerify(jwt, secretKey, { algorithms: ["HS256"] });
    return true;
  } catch (error) {
    console.error("Symmetric legacy JWT verification error:", formatErrorForLog(error));
    return false;
  }
}

async function isValidAsymmetricJWT(jwt: string): Promise<boolean> {
  if (!supabaseJwtKeys) {
    console.error("JWKS not available for ES256/RS256 token verification");
    return false;
  }

  try {
    await jose.jwtVerify(jwt, supabaseJwtKeys, { algorithms: ["ES256", "RS256"] });
    return true;
  } catch (error) {
    console.error("Asymmetric JWT verification error:", formatErrorForLog(error));
    return false;
  }
}

async function isValidHybridJWT(jwt: string): Promise<boolean> {
  const { alg } = jose.decodeProtectedHeader(jwt);

  if (alg === "HS256") {
    return await isValidLegacyJWT(jwt);
  }

  if (alg === "ES256" || alg === "RS256") {
    return await isValidAsymmetricJWT(jwt);
  }

  return false;
}

function jsonError(msg: string, status: number): Response {
  return new Response(JSON.stringify({ msg }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method !== "OPTIONS" && VERIFY_JWT) {
    try {
      const token = extractAuthToken(req);
      const valid = await isValidHybridJWT(token);
      if (!valid) {
        return jsonError("Invalid JWT", 401);
      }
    } catch (error) {
      console.error("JWT authorization error:", formatErrorForLog(error));
      return jsonError("Unauthorized", 401);
    }
  }

  const serviceName = resolveServiceName(req.url);
  if (!serviceName) {
    return jsonError("missing or invalid function name in request", 400);
  }

  const servicePath = `/home/deno/functions/${serviceName}`;
  const memoryLimitMb = 150;
  const workerTimeoutMs = 60 * 1000;
  const envVarsObj = Deno.env.toObject();
  const envVars = Object.keys(envVarsObj).map((key) => [key, envVarsObj[key]]);

  try {
    const worker = await EdgeRuntime.userWorkers.create({
      servicePath,
      memoryLimitMb,
      workerTimeoutMs,
      noModuleCache: false,
      importMapPath: null,
      envVars,
    });
    return await worker.fetch(req);
  } catch (error) {
    console.error(`Failed to serve ${servicePath}:`, formatErrorForLog(error));
    return jsonError("Function invocation failed", 500);
  }
});
