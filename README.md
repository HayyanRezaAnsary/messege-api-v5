# Messege Api (Render-ready)

Zero dependencies — only Node.js 18+. No `npm install` needed.

## Deploy on Render (free)
1. Create a GitHub repo and upload **the contents of this folder** so that `server.js`, `package.json` and the `public` folder are at the TOP level of the repo. Do NOT upload `.env`.
2. On render.com: **New → Web Service** → pick your repo.
3. Settings:
   - Runtime: **Node**
   - Build Command: `echo ok`  (or leave `npm install` — it does nothing)
   - Start Command: `node server.js`
   - Instance type: **Free**
4. **Environment** → add:
   - `ACCESS_PASSWORD` = a strong password (login for /app and the API; username is `admin`)
   - `WHATSAPP_TOKEN` = your Meta access token
   - `PHONE_NUMBER_ID` = your Meta phone number ID
5. Create Web Service. When it says "Live", open your `https://xxxx.onrender.com` URL.

Check it works: open `https://YOUR-URL/healthz` → shows `ok`.

The free plan sleeps when idle; the first visit afterwards takes ~30–60 s.

## Run locally
`node server.js`, then open http://localhost:3000 (copy `.env.example` to `.env` first to set credentials).

## Endpoints (JSON)
- `GET /api/status`
- `POST /api/messages`  `{ "to": "919876543210", "body": "Hello" }`
- `POST /api/templates` `{ "to": "919876543210", "name": "hello_world", "language": "en_US" }`
- `POST /api/bulk`      `{ "recipients": [...], "body": "Hello" }` or `{ "recipients": [...], "template": { "name": "...", "language": "en_US" } }`

If `ACCESS_PASSWORD` is set, `/app` and `/api/*` need HTTP Basic auth (username `admin`).

## Troubleshooting
- Text saying "Site files are missing" → the `public` folder wasn't uploaded next to `server.js`.
- Dashboard says "Setup required" → add `WHATSAPP_TOKEN` and `PHONE_NUMBER_ID` in Render's Environment tab, then redeploy.
- Text message fails but templates work → free-form text only works within 24 h of the customer's last message.
