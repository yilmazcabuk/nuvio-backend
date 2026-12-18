import test from "node:test";
import assert from "node:assert/strict";

import { extractAuthToken, resolveServiceName } from "../../volumes/functions/main/router.ts";
import { createHealthCheckHandler } from "../../volumes/functions/health-check/handler.ts";
import { createDeleteAccountHandler } from "../../volumes/functions/delete-account/handler.ts";
import {
  createTvLoginExchangeHandler,
  extractTokenHashFromLinkProperties,
} from "../../volumes/functions/tv-logins-exchange/handler.ts";
import { createTrackerTvLoginExchangeHandler } from "../../volumes/functions/tracker-tv-logins-exchange/handler.ts";

const noopLog = () => {};

test("main router validates service names and rejects reserved/unsafe names", () => {
  assert.equal(resolveServiceName("http://functions:9000/health-check"), "health-check");
  assert.equal(resolveServiceName("http://functions:9000/tv-logins-exchange/extra"), "tv-logins-exchange");
  assert.equal(resolveServiceName("http://functions:9000/"), null);
  assert.equal(resolveServiceName("http://functions:9000/main"), null);
  assert.equal(resolveServiceName("http://functions:9000/_shared"), null);
  assert.equal(resolveServiceName("http://functions:9000/..%2fetc"), null);
  assert.equal(resolveServiceName("http://functions:9000/UPPER"), null);
});

test("main router extracts strict Bearer tokens", () => {
  const validReq = new Request("http://functions:9000/health-check", {
    headers: { Authorization: "Bearer header.payload.sig" },
  });
  assert.equal(extractAuthToken(validReq), "header.payload.sig");

  assert.throws(
    () => extractAuthToken(new Request("http://functions:9000/health-check")),
    /Missing authorization header/,
  );
  assert.throws(
    () =>
      extractAuthToken(
        new Request("http://functions:9000/health-check", {
          headers: { Authorization: "Bearer" },
        }),
      ),
    /Auth header is not/,
  );
  assert.throws(
    () =>
      extractAuthToken(
        new Request("http://functions:9000/health-check", {
          headers: { Authorization: "Basic abc123" },
        }),
      ),
    /Auth header is not/,
  );
});

test("health-check handles healthy, slow, degraded, down, and method restrictions", async () => {
  let time = 1000;
  const healthyHandler = createHealthCheckHandler({
    pingDatabase: async () => {
      time += 25;
      return { ok: true };
    },
    now: () => time,
    logError: noopLog,
  });

  const optRes = await healthyHandler(new Request("http://localhost/health-check", { method: "OPTIONS" }));
  assert.equal(optRes.status, 204);

  const postRes = await healthyHandler(new Request("http://localhost/health-check", { method: "POST" }));
  assert.equal(postRes.status, 405);

  const okRes = await healthyHandler(new Request("http://localhost/health-check", { method: "GET" }));
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.status, "healthy");
  assert.equal(okBody.database, "connected");
  assert.equal(okBody.latency_ms, 25);

  const degradedHandler = createHealthCheckHandler({
    pingDatabase: async () => ({ ok: false, error: "secret internal pg error" }),
    now: () => 5000,
    logError: noopLog,
  });
  const degradedRes = await degradedHandler(new Request("http://localhost/health-check"));
  assert.equal(degradedRes.status, 503);
  const degradedBody = await degradedRes.json();
  assert.equal(degradedBody.status, "degraded");
  assert.equal(degradedBody.error, undefined);

  const downHandler = createHealthCheckHandler({
    pingDatabase: async () => {
      throw new Error("ECONNREFUSED 10.0.0.5:5432");
    },
    now: () => 5000,
    logError: noopLog,
  });
  const downRes = await downHandler(new Request("http://localhost/health-check"));
  assert.equal(downRes.status, 503);
  const downBody = await downRes.json();
  assert.equal(downBody.status, "down");
  assert.equal(downBody.error, undefined);
});

test("delete-account enforces auth and deletes authenticated user without leaking internals", async () => {
  const deletedUsers = [];
  const handler = createDeleteAccountHandler({
    getUserIdFromToken: async (token) => (token === "valid-jwt" ? "user-123" : null),
    deleteUserById: async (userId) => {
      deletedUsers.push(userId);
      return { ok: true };
    },
    logError: noopLog,
  });

  assert.equal((await handler(new Request("http://localhost/delete-account", { method: "GET" }))).status, 405);
  assert.equal((await handler(new Request("http://localhost/delete-account", { method: "POST" }))).status, 401);

  const badAuthRes = await handler(
    new Request("http://localhost/delete-account", {
      method: "POST",
      headers: { Authorization: "Bearer invalid-jwt" },
    }),
  );
  assert.equal(badAuthRes.status, 401);

  const okRes = await handler(
    new Request("http://localhost/delete-account", {
      method: "POST",
      headers: { Authorization: "Bearer valid-jwt" },
    }),
  );
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { success: true });
  assert.deepEqual(deletedUsers, ["user-123"]);

  const failingHandler = createDeleteAccountHandler({
    getUserIdFromToken: async () => "user-123",
    deleteUserById: async () => ({ ok: false, error: "pg internal stack" }),
    logError: noopLog,
  });
  const failRes = await failingHandler(
    new Request("http://localhost/delete-account", {
      method: "POST",
      headers: { Authorization: "Bearer valid-jwt" },
    }),
  );
  assert.equal(failRes.status, 500);
  assert.deepEqual(await failRes.json(), { error: "Failed to delete account" });
});

test("tv-logins-exchange validates payloads, extracts token hashes, and returns session tokens", async () => {
  assert.equal(extractTokenHashFromLinkProperties({ hashed_token: "abc" }), "abc");
  assert.equal(
    extractTokenHashFromLinkProperties({ action_link: "https://example.com/verify?token_hash=xyz" }),
    "xyz",
  );
  assert.equal(extractTokenHashFromLinkProperties({ action_link: "not-a-url" }), null);
  assert.equal(extractTokenHashFromLinkProperties(undefined), null);

  const handler = createTvLoginExchangeHandler({
    consumeSession: async (code, nonce) =>
      code === "CODE1" && nonce === "NONCE1"
        ? { ok: true, approvedUserId: "user-1" }
        : { ok: false, error: "Invalid code" },
    getUserEmailById: async (id) => (id === "user-1" ? "user@example.test" : null),
    generateMagicLinkTokenHash: async () => ({ ok: true, tokenHash: "hash-1" }),
    verifyMagicLinkTokenHash: async () => ({
      ok: true,
      session: {
        access_token: "at-1",
        refresh_token: "rt-1",
        token_type: "bearer",
        expires_in: 7200,
      },
    }),
    logError: noopLog,
  });

  const badJsonRes = await handler(
    new Request("http://localhost/tv-logins-exchange", { method: "POST", body: "{not-json" }),
  );
  assert.equal(badJsonRes.status, 400);

  const badTypesRes = await handler(
    new Request("http://localhost/tv-logins-exchange", {
      method: "POST",
      body: JSON.stringify({ code: 123, device_nonce: true }),
    }),
  );
  assert.equal(badTypesRes.status, 400);

  const okRes = await handler(
    new Request("http://localhost/tv-logins-exchange", {
      method: "POST",
      body: JSON.stringify({ code: "CODE1", device_nonce: "NONCE1" }),
    }),
  );
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), {
    access_token: "at-1",
    refresh_token: "rt-1",
    token_type: "bearer",
    expires_in: 7200,
  });
});

test("tracker-tv-logins-exchange enforces ownership before expiration delete and rejects non-pending sessions", async () => {
  const deleted = [];
  const sessions = new Map([
    [
      "expired-other",
      {
        code: "expired-other",
        tracker: "anilist",
        owner_user_id: "other-user",
        status: "pending",
        expires_at: "2020-01-01T00:00:00Z",
      },
    ],
    [
      "expired-mine",
      {
        code: "expired-mine",
        tracker: "anilist",
        owner_user_id: "user-1",
        status: "pending",
        expires_at: "2020-01-01T00:00:00Z",
      },
    ],
    [
      "already-ready",
      {
        code: "already-ready",
        tracker: "anilist",
        owner_user_id: "user-1",
        status: "ready",
        expires_at: "2099-01-01T00:00:00Z",
      },
    ],
    [
      "valid-code",
      {
        code: "valid-code",
        tracker: "anilist",
        owner_user_id: "user-1",
        status: "pending",
        expires_at: "2099-01-01T00:00:00Z",
      },
    ],
  ]);

  const handler = createTrackerTvLoginExchangeHandler({
    getUserIdFromToken: async (token) => (token === "jwt-1" ? "user-1" : null),
    findSession: async (code, tracker) => {
      const s = sessions.get(code);
      return { ok: true, session: s && s.tracker === tracker ? s : null };
    },
    deleteExpiredSession: async (code, ownerUserId) => {
      deleted.push({ code, ownerUserId });
    },
    markSessionReady: async () => ({ ok: true, updated: true }),
    now: () => new Date("2026-01-01T00:00:00Z"),
    logError: noopLog,
  });

  // Ownership mismatch must return 403 and MUST NOT delete another user's expired session
  const otherRes = await handler(
    new Request("http://localhost/tracker-tv-logins-exchange", {
      method: "POST",
      headers: { Authorization: "Bearer jwt-1" },
      body: JSON.stringify({ code: "expired-other", tracker: "anilist", access_token: "tok" }),
    }),
  );
  assert.equal(otherRes.status, 403);
  assert.equal(deleted.length, 0);

  // Own expired session returns 410 and deletes
  const expiredRes = await handler(
    new Request("http://localhost/tracker-tv-logins-exchange", {
      method: "POST",
      headers: { Authorization: "Bearer jwt-1" },
      body: JSON.stringify({ code: "expired-mine", tracker: "anilist", access_token: "tok" }),
    }),
  );
  assert.equal(expiredRes.status, 410);
  assert.deepEqual(deleted, [{ code: "expired-mine", ownerUserId: "user-1" }]);

  // Already-ready session cannot be overwritten (409)
  const readyRes = await handler(
    new Request("http://localhost/tracker-tv-logins-exchange", {
      method: "POST",
      headers: { Authorization: "Bearer jwt-1" },
      body: JSON.stringify({ code: "already-ready", tracker: "anilist", access_token: "tok" }),
    }),
  );
  assert.equal(readyRes.status, 409);

  // Valid pending session succeeds with 200 { ok: true } and includes apikey/x-client-info in CORS
  const okRes = await handler(
    new Request("http://localhost/tracker-tv-logins-exchange", {
      method: "POST",
      headers: { Authorization: "Bearer jwt-1" },
      body: JSON.stringify({ code: "valid-code", tracker: "anilist", access_token: "tok" }),
    }),
  );
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { ok: true });
  assert.match(okRes.headers.get("access-control-allow-headers") ?? "", /apikey/i);
});
