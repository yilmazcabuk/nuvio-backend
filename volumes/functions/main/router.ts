const SERVICE_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const RESERVED_SERVICES = new Set(["main"]);

export function extractAuthToken(req: Request): string {
  const authHeader = req.headers.get("authorization");
  if (!authHeader) {
    throw new Error("Missing authorization header");
  }

  const trimmed = authHeader.trim();
  const match = /^Bearer\s+(\S+)$/.exec(trimmed);
  if (!match) {
    throw new Error("Auth header is not 'Bearer {token}'");
  }

  return match[1];
}

export function resolveServiceName(requestUrl: string): string | null {
  const { pathname } = new URL(requestUrl);
  const pathParts = pathname.split("/");
  const serviceName = pathParts[1];

  if (!serviceName) {
    return null;
  }

  if (!SERVICE_NAME_PATTERN.test(serviceName) || RESERVED_SERVICES.has(serviceName)) {
    return null;
  }

  return serviceName;
}
