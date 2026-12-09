# Usage-count Worker

Stores one anonymous record per install (random ID, version, macOS, CPU, last seen; 60-day TTL).

```
cd server
npx wrangler login
npx wrangler kv namespace create USAGE      # paste the id into wrangler.toml
npx wrangler secret put ADMIN_KEY
npx wrangler deploy
```

Then build the app with the Worker URL: `GH_TELEMETRY_URL=https://grainhouse-usage.<you>.workers.dev ./build.sh`.
Stats: `curl "https://grainhouse-usage.<you>.workers.dev/stats?key=<ADMIN_KEY>"` returns `{active_30d, by_version, by_os}`.
