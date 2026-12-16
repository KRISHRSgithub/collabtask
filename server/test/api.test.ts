import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { app, db, redis } from "../src/app";

const server = app.listen(0);
const base = `http://localhost:${(server.address() as { port: number }).port}/api`;
after(async () => { server.close(); redis.disconnect(); await db.$disconnect(); });
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const signup = async () => {
  const r = await post("/auth/register", { email: `${randomUUID()}@test.dev`, password: "password123" });
  const { accessToken } = await r.json();
  return { auth: { Authorization: `Bearer ${accessToken}` }, cookie: r.headers.get("set-cookie")!.split(";")[0] };
};

test("isolation, idempotency and token rotation", async () => {
  const a = await signup(), b = await signup();
  const ws = await (await post("/workspaces", { name: "A" }, a.auth)).json();
  const path = `/workspaces/${ws.id}/issues`, key = { "Idempotency-Key": randomUUID() };
  const one = await (await post(path, { title: "Bug" }, { ...a.auth, ...key })).json();
  const two = await (await post(path, { title: "Bug" }, { ...a.auth, ...key })).json();
  assert.equal(one.id, two.id);
  assert.equal((await fetch(base + path, { headers: b.auth })).status, 404);
  assert.equal((await post("/auth/refresh", {}, { Cookie: a.cookie })).status, 200);
  assert.equal((await post("/auth/refresh", {}, { Cookie: a.cookie })).status, 401);
});
