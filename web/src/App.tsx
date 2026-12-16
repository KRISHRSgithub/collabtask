import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, refresh } from "./api";

type Status = "TODO" | "IN_PROGRESS" | "DONE";
type Issue = { id: string; title: string; status: Status; version: number };
type Workspace = { id: string; name: string };
const columns: [Status, string][] = [["TODO", "To do"], ["IN_PROGRESS", "In progress"], ["DONE", "Done"]];
const field = "rounded border border-slate-400 bg-white px-3 py-2 text-slate-900";
const button = "rounded bg-indigo-700 px-4 py-2 text-white disabled:opacity-50";

export default function App() {
  const [signedIn, setSignedIn] = useState<boolean>();
  const qc = useQueryClient();
  useEffect(() => { refresh().then(setSignedIn); }, []);
  if (signedIn === undefined) return <p className="p-8">Loading…</p>;
  if (!signedIn) return <Login done={() => setSignedIn(true)} />;
  return <Home signOut={async () => { await api("/auth/logout", { method: "POST" }); qc.clear(); setSignedIn(false); }} />;
}

function Login({ done }: { done: () => void }) {
  const [error, setError] = useState("");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const action = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ?? "login";
    const body = JSON.stringify(Object.fromEntries(new FormData(e.currentTarget)));
    try { await api(`/auth/${action}`, { method: "POST", body }); done(); } catch (err) { setError((err as Error).message); }
  }
  return (
    <form onSubmit={submit} className="mx-auto mt-24 flex max-w-sm flex-col gap-3 p-4">
      <h1 className="text-3xl font-bold">CollabTask</h1>
      <input name="email" type="email" required placeholder="Email" className={field} />
      <input name="password" type="password" required minLength={8} placeholder="Password" className={field} />
      <button value="login" className={button}>Sign in</button>
      <button value="register" className="underline">Create account</button>
      <p role="alert" className="text-red-700">{error}</p>
    </form>
  );
}

function AddForm({ label, onAdd }: { label: string; onAdd: (value: string) => void }) {
  const [value, setValue] = useState("");
  return (
    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (value.trim()) onAdd(value.trim()); setValue(""); }}>
      <input value={value} onChange={(e) => setValue(e.target.value)} placeholder={label} aria-label={label} className={field} />
      <button className={button}>Add</button>
    </form>
  );
}

function Home({ signOut }: { signOut: () => void }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState("");
  const { data: list = [] } = useQuery({ queryKey: ["workspaces"], queryFn: () => api<Workspace[]>("/workspaces") });
  const create = useMutation({
    mutationFn: (name: string) => api<Workspace>("/workspaces", { method: "POST", body: JSON.stringify({ name }) }),
    onSuccess: (w) => { setSelected(w.id); qc.invalidateQueries({ queryKey: ["workspaces"] }); },
  });
  const wid = selected || list[0]?.id;
  return (
    <main className="min-h-screen bg-slate-100 p-4 text-slate-900">
      <header className="mb-4 flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-2xl font-bold">CollabTask</h1>
        {wid && <select aria-label="Workspace" className={field} value={wid} onChange={(e) => setSelected(e.target.value)}>
          {list.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>}
        <AddForm label="New workspace" onAdd={create.mutate} />
        <button onClick={signOut} className="underline">Sign out</button>
      </header>
      {wid ? <Board key={wid} wid={wid} /> : <p>Add a workspace to start your board.</p>}
    </main>
  );
}

function Board({ wid }: { wid: string }) {
  const qc = useQueryClient();
  const key = ["issues", wid];
  const path = `/workspaces/${wid}/issues`;
  const [error, setError] = useState("");
  const { data: issues = [] } = useQuery({ queryKey: key, queryFn: () => api<Issue[]>(path), refetchInterval: 5000 });
  const replace = (next: Issue) => qc.setQueryData<Issue[]>(key, (old) => old?.map((i) => (i.id === next.id ? next : i)));

  const add = useMutation({
    mutationFn: (v: { title: string; idem: string }) =>
      api(path, { method: "POST", headers: { "Idempotency-Key": v.idem }, body: JSON.stringify({ title: v.title }) }),
    retry: 2, // retries reuse the same key
    onError: (e, v) => setError(`"${v.title}" wasn't added: ${e.message}`),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });
  const move = useMutation({
    mutationFn: (v: { issue: Issue; status: Status }) =>
      api<Issue>(`${path}/${v.issue.id}`, { method: "PATCH", body: JSON.stringify({ status: v.status, version: v.issue.version }) }),
    onMutate: async ({ issue, status }) => {
      setError("");
      await qc.cancelQueries({ queryKey: key });
      replace({ ...issue, status });
    },
    onSuccess: replace,
    onError: (e, { issue }) => { replace(issue); setError(`Move undone: ${e.message}`); },
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });

  return (
    <>
      <AddForm label="New issue" onAdd={(title) => add.mutate({ title, idem: crypto.randomUUID() })} />
      <p role="alert" className="my-2 text-red-700">{error}</p>
      <div className="grid gap-4 md:grid-cols-3">
        {columns.map(([status, name]) => (
          <section key={status} className="rounded bg-slate-200 p-3">
            <h2 className="mb-2 font-semibold">{name}</h2>
            {issues.filter((i) => i.status === status).map((issue) => (
              <article key={issue.id} className="mb-2 rounded border border-slate-300 bg-white p-3">
                <p className="mb-2 break-words">{issue.title}</p>
                <select aria-label={`Status of ${issue.title}`} className={field} value={issue.status} disabled={move.isPending}
                  onChange={(e) => move.mutate({ issue, status: e.target.value as Status })}>
                  {columns.map(([s, n]) => <option key={s} value={s}>{n}</option>)}
                </select>
              </article>
            ))}
          </section>
        ))}
      </div>
    </>
  );
}
