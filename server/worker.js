// Anonymous usage count. POST {id, v, os, arch} stores one record per install; GET /stats?key=ADMIN_KEY summarises.
const TTL = 60 * 86400, DAY = 86400000;
const str = (x) => (typeof x === "string" ? x.slice(0, 40) : "?");

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "POST") {
      let b;
      try { b = await req.json(); } catch { return new Response("bad json", { status: 400 }); }
      if (typeof b.id !== "string" || !/^[0-9A-Fa-f-]{36}$/.test(b.id)) return new Response("bad id", { status: 400 });
      await env.USAGE.put(b.id, JSON.stringify({ v: str(b.v), os: str(b.os), arch: str(b.arch), last: Date.now() }), { expirationTtl: TTL });
      return new Response("ok");
    }
    if (req.method === "GET" && url.pathname === "/stats") {
      if (!env.ADMIN_KEY || url.searchParams.get("key") !== env.ADMIN_KEY) return new Response("forbidden", { status: 403 });
      const out = { active_30d: 0, by_version: {}, by_os: {} };
      let cursor;
      do {
        const page = await env.USAGE.list({ cursor });
        for (const k of page.keys) {
          const r = JSON.parse((await env.USAGE.get(k.name)) || "null");
          if (!r || Date.now() - r.last > 30 * DAY) continue;
          out.active_30d++;
          out.by_version[r.v] = (out.by_version[r.v] || 0) + 1;
          out.by_os[r.os] = (out.by_os[r.os] || 0) + 1;
        }
        cursor = page.list_complete ? undefined : page.cursor;
      } while (cursor);
      return Response.json(out);
    }
    return new Response("not found", { status: 404 });
  },
};
