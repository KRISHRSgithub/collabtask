import express, { type RequestHandler, type ErrorRequestHandler } from "express";
import cookies from "cookie-parser";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { randomUUID } from "node:crypto";
import { z, ZodError } from "zod";
import { PrismaClient, Prisma, Role } from "@prisma/client";
import { Redis } from "ioredis";

export const db = new PrismaClient();
export const redis = new Redis(process.env.REDIS_URL!);
const ACCESS = process.env.ACCESS_SECRET!, REFRESH = process.env.REFRESH_SECRET!;
if (!ACCESS || !REFRESH) throw new Error("JWT secrets are required");
const WEEK = 7 * 86400;

export const app = express();
app.set("trust proxy", 1);
app.use(express.json({ limit: "32kb" }), cookies());

const limit = (name: string, max: number): RequestHandler => async (req, res, next) => {
  const key = `rl:${name}:${req.ip}`;
  const [[, n]] = (await redis.multi().incr(key).expire(key, 60, "NX").exec()) as [[null, number]];
  if (n > max) return void res.status(429).json({ error: "Too many requests" });
  next();
};

async function issueTokens(res: express.Response, userId: string, sid: string = randomUUID()) {
  const jti = randomUUID();
  await redis.set(`rt:${jti}`, sid, "EX", WEEK);
  res.cookie("rt", jwt.sign({ sub: userId, sid, jti }, REFRESH, { expiresIn: WEEK }), {
    httpOnly: true, sameSite: "strict", secure: process.env.COOKIE_SECURE === "true", path: "/api/auth", maxAge: WEEK * 1000,
  });
  res.json({ accessToken: jwt.sign({ sub: userId, sid }, ACCESS, { expiresIn: "15m" }) });
}
const revoke = (sid: string) => redis.set(`bl:${sid}`, "1", "EX", WEEK);

const Creds = z.object({ email: z.string().email().toLowerCase(), password: z.string().min(8).max(72) });
app.post("/api/auth/register", limit("auth", 10), async (req, res) => {
  const { email, password } = Creds.parse(req.body);
  const user = await db.user.create({ data: { email, password: await bcrypt.hash(password, 12) } });
  await issueTokens(res, user.id);
});
app.post("/api/auth/login", limit("auth", 10), async (req, res) => {
  const { email, password } = Creds.parse(req.body);
  const user = await db.user.findUnique({ where: { email } });
  if (!user || !(await bcrypt.compare(password, user.password))) return void res.status(401).json({ error: "Wrong email or password" });
  await issueTokens(res, user.id);
});
app.post("/api/auth/refresh", limit("refresh", 60), async (req, res) => {
  let t: { sub: string; sid: string; jti: string };
  try { t = jwt.verify(req.cookies.rt, REFRESH) as typeof t; } catch { return void res.status(401).json({ error: "Sign in again" }); }
  const unused = await redis.getdel(`rt:${t.jti}`); // atomic: each refresh token works once
  if (!unused) await revoke(t.sid); // reuse suggests theft, so end the session
  if (!unused || (await redis.exists(`bl:${t.sid}`))) return void res.status(401).json({ error: "Sign in again" });
  await issueTokens(res, t.sub, t.sid);
});
app.post("/api/auth/logout", async (req, res) => {
  try { await revoke((jwt.verify(req.cookies.rt, REFRESH) as { sid: string }).sid); } catch { /* already signed out */ }
  res.clearCookie("rt", { path: "/api/auth" }).sendStatus(204);
});

const auth: RequestHandler = async (req, res, next) => {
  let t: { sub: string; sid: string };
  try { t = jwt.verify(req.headers.authorization?.slice(7) ?? "", ACCESS) as typeof t; } catch { return void res.status(401).json({ error: "Unauthorized" }); }
  if (await redis.exists(`bl:${t.sid}`)) return void res.status(401).json({ error: "Session ended" });
  res.locals.userId = t.sub;
  next();
};

const rank: Record<Role, number> = { VIEWER: 0, MEMBER: 1, ADMIN: 2 };
const requireRole = (min: Role): RequestHandler<{ wid: string }> => async (req, res, next) => {
  const m = await db.member.findUnique({ where: { workspaceId_userId: { workspaceId: req.params.wid, userId: res.locals.userId } } });
  if (!m) return void res.status(404).json({ error: "Not found" });
  if (rank[m.role] < rank[min]) return void res.status(403).json({ error: "Your role can't do this" });
  next();
};
const log = (workspaceId: string, actorId: string, action: string, targetId: string) => ({ workspaceId, actorId, action, targetId });
const Name = z.object({ name: z.string().trim().min(1).max(80) });

app.use("/api/workspaces", auth, limit("api", 300));
app.get("/api/workspaces", async (_req, res) => {
  res.json(await db.workspace.findMany({ where: { members: { some: { userId: res.locals.userId } } } }));
});
app.post("/api/workspaces", async (req, res) => {
  const { name } = Name.parse(req.body);
  res.status(201).json(await db.workspace.create({ data: { name, members: { create: { userId: res.locals.userId, role: "ADMIN" } } } }));
});
app.post("/api/workspaces/:wid/members", requireRole("ADMIN"), async (req, res) => {
  const { email, role } = z.object({ email: z.string().email().toLowerCase(), role: z.nativeEnum(Role) }).parse(req.body);
  const user = await db.user.findUnique({ where: { email } });
  if (!user) return void res.status(404).json({ error: "No user with that email" });
  const workspaceId = req.params.wid;
  const [m] = await db.$transaction([
    db.member.create({ data: { workspaceId, userId: user.id, role } }),
    db.auditLog.create({ data: log(workspaceId, res.locals.userId, `member.add:${role}`, user.id) }),
  ]);
  res.status(201).json(m);
});
app.get("/api/workspaces/:wid/sprints", requireRole("VIEWER"), async (req, res) => {
  res.json(await db.sprint.findMany({ where: { workspaceId: req.params.wid }, orderBy: { startsAt: "desc" } }));
});
app.post("/api/workspaces/:wid/sprints", requireRole("ADMIN"), async (req, res) => {
  const data = Name.extend({ startsAt: z.coerce.date(), endsAt: z.coerce.date() })
    .refine((s) => s.endsAt > s.startsAt, "Sprint must end after it starts").parse(req.body);
  res.status(201).json(await db.sprint.create({ data: { ...data, workspaceId: req.params.wid } }));
});

app.get("/api/workspaces/:wid/issues", requireRole("VIEWER"), async (req, res) => {
  const q = z.object({ status: z.enum(["TODO", "IN_PROGRESS", "DONE"]).optional(), sprintId: z.string().uuid().optional() }).parse(req.query);
  res.json(await db.issue.findMany({ where: { workspaceId: req.params.wid, ...q }, orderBy: { updatedAt: "desc" }, take: 200 }));
});
app.post("/api/workspaces/:wid/issues", requireRole("MEMBER"), async (req, res) => {
  const body = z.object({ title: z.string().trim().min(1).max(200), sprintId: z.string().uuid().optional() }).parse(req.body);
  const key = z.string().uuid().parse(req.headers["idempotency-key"]);
  const workspaceId = req.params.wid, creatorId: string = res.locals.userId, id = randomUUID();
  if (body.sprintId && !(await db.sprint.findFirst({ where: { id: body.sprintId, workspaceId } }))) return void res.status(400).json({ error: "Unknown sprint" });
  try {
    const [issue] = await db.$transaction([
      db.issue.create({ data: { ...body, id, workspaceId, creatorId, idempotencyKey: key } }),
      db.auditLog.create({ data: log(workspaceId, creatorId, "issue.create", id) }),
    ]);
    res.status(201).json(issue);
  } catch (e) {
    if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")) throw e;
    const prior = await db.issue.findUniqueOrThrow({ where: { workspaceId_creatorId_idempotencyKey: { workspaceId, creatorId, idempotencyKey: key } } });
    if (prior.title !== body.title) return void res.status(409).json({ error: "Key already used for a different request" });
    res.json(prior);
  }
});
app.patch("/api/workspaces/:wid/issues/:id", requireRole("MEMBER"), async (req, res) => {
  const { status, version } = z.object({ status: z.enum(["TODO", "IN_PROGRESS", "DONE"]), version: z.number().int() }).parse(req.body);
  const { wid: workspaceId, id } = req.params as { wid: string; id: string };
  const issue = await db.$transaction(async (tx) => {
    const { count } = await tx.issue.updateMany({ where: { id, workspaceId, version }, data: { status, version: { increment: 1 } } });
    if (!count) return null;
    await tx.auditLog.create({ data: log(workspaceId, res.locals.userId, `issue.status:${status}`, id) });
    return tx.issue.findUnique({ where: { id } });
  });
  if (!issue) return void res.status(409).json({ error: "Someone else changed this issue" });
  res.json(issue);
});

const onError: ErrorRequestHandler = (e, _req, res, _next) => {
  if (e instanceof ZodError) return void res.status(400).json({ error: e.issues[0].message });
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return void res.status(409).json({ error: "Already exists" });
  console.error(e);
  res.status(500).json({ error: "Server error" });
};
app.use(onError);
