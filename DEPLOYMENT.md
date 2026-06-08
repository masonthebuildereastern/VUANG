# VUANG — Deployment Guide

## Prerequisites
- Node.js 18+ installed
- Git installed
- GitHub account
- Vercel account (free tier works)
- Supabase account (free tier works)
- Groq account (free tier works)
- Discord server with webhook permissions
- TradingView account (Pro or higher required for webhook alerts)

---

## STEP 1 — Supabase Setup

1. Go to https://supabase.com and create a new project
2. Wait for the project to provision (~2 min)
3. Navigate to **SQL Editor** (left sidebar)
4. Paste the entire contents of `schema.sql` and click **Run**
5. Verify: go to **Table Editor** — you should see `signals` and `tf_state`
6. Go to **Settings → API**
7. Copy:
   - **Project URL** → this is `SUPABASE_URL`
   - **service_role** key (under "Project API keys") → this is `SUPABASE_KEY`
   - ⚠️ Use the `service_role` key, NOT the `anon` key — RLS policies require it

---

## STEP 2 — Discord Webhooks

Create three webhooks (one per channel):

1. Open your Discord server → right-click the channel → **Edit Channel**
2. **Integrations → Webhooks → New Webhook**
3. Name it (e.g. "VUANG Daily"), copy the webhook URL
4. Repeat for all three channels:
   - `#daily` → `DISCORD_WEBHOOK_DAILY`
   - `#3-6-9` → `DISCORD_WEBHOOK_369`
   - `#macro`  → `DISCORD_WEBHOOK_MACRO`

---

## STEP 3 — Groq API Key

1. Go to https://console.groq.com
2. Sign up / log in
3. **API Keys → Create API Key**
4. Copy the key → `GROQ_API_KEY`
   - Free tier: 14,400 tokens/min, 30 req/min on llama-3.1-70b-versatile
   - Sufficient for VUANG's use case (max 6 timeframes/day)

---

## STEP 4 — Coinglass API Key (optional)

1. Go to https://www.coinglass.com/pricing
2. Free tier gives limited access to funding rate data
3. Create account → **API → Generate Key**
4. Copy → `COINGLASS_API_KEY`
   - If not configured, VUANG continues without funding data (graceful degradation)

---

## STEP 5 — Create .env File

```
cp .env.example .env
```

Fill in all values in `.env`:

```
GROQ_API_KEY=gsk_...
DISCORD_WEBHOOK_DAILY=https://discord.com/api/webhooks/...
DISCORD_WEBHOOK_369=https://discord.com/api/webhooks/...
DISCORD_WEBHOOK_MACRO=https://discord.com/api/webhooks/...
COINGLASS_API_KEY=...
SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_KEY=eyJ...
TRADINGVIEW_SECRET=choose-any-strong-random-string-here
PORT=3000
```

**Generate a strong TRADINGVIEW_SECRET** — e.g. run in terminal:
```
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## STEP 6 — Install Dependencies & Test Locally

```bash
cd path/to/vuang
npm install
```

Start the local server:
```bash
npm run dev
```

In a second terminal, run unit tests (no live server required):
```bash
TEST_LIVE=false npm test
```

To run full integration tests with local server:
```bash
npm test
```

---

## STEP 7 — GitHub Setup

```bash
# Initialize repo
git init
git add .
git commit -m "initial: VUANG production build"

# Create private GitHub repo named "vuang"
# Go to https://github.com/new
# Name: vuang
# Visibility: Private
# Do NOT initialize with README (you already have code)

# Add remote and push
git remote add origin https://github.com/YOUR_USERNAME/vuang.git
git branch -M main
git push -u origin main
```

---

## STEP 8 — Vercel Deployment

### Option A: Vercel CLI (recommended)

```bash
# Install Vercel CLI
npm i -g vercel

# Deploy
vercel

# Follow prompts:
# - Set up and deploy? Yes
# - Which scope? (your account)
# - Link to existing project? No
# - Project name: vuang
# - In which directory? ./  (current)
# - Override settings? No
```

### Option B: Vercel Dashboard

1. Go to https://vercel.com/new
2. Import from GitHub → select your `vuang` repo
3. Framework preset: **Other**
4. Root directory: `/`
5. Click **Deploy**

### Add Environment Variables in Vercel

After first deploy:
1. Vercel Dashboard → your project → **Settings → Environment Variables**
2. Add each variable from your `.env` file:
   - Select **Production** (and optionally Preview + Development)
   - Add one by one:

| Name | Value | Environment |
|------|-------|-------------|
| GROQ_API_KEY | gsk_... | Production |
| DISCORD_WEBHOOK_DAILY | https://discord.com/... | Production |
| DISCORD_WEBHOOK_369 | https://discord.com/... | Production |
| DISCORD_WEBHOOK_MACRO | https://discord.com/... | Production |
| COINGLASS_API_KEY | ... | Production |
| SUPABASE_URL | https://xxxx.supabase.co | Production |
| SUPABASE_KEY | eyJ... | Production |
| TRADINGVIEW_SECRET | your-secret | Production |

3. After adding all vars, go to **Deployments → Redeploy** to apply them

### Get Your Webhook URL

After deploy, your webhook URL is:
```
https://vuang-XXXX.vercel.app/webhook
```
(Find this in Vercel Dashboard → Domains)

Verify it's live:
```
curl https://vuang-XXXX.vercel.app/health
```
Should return: `{"status":"ok","db":true,...}`

---

## STEP 9 — TradingView Alert Setup

### Add the Pine Script

1. Open TradingView → chart of **BTCUSDT.P** (Binance perpetual)
2. **Pine Script Editor** (bottom panel) → paste entire contents of `pineScript.pine`
3. **Add to chart**
4. In the indicator settings (gear icon):
   - Set **Webhook Secret** to match your `TRADINGVIEW_SECRET`
5. The VUANG dashboard table should appear in top-right of chart

### Create Alerts (one per timeframe)

Repeat these steps 6 times — once for each timeframe:

1. Right-click chart → **Add Alert** (or press `Alt+A`)
2. **Condition**: Select `VUANG Ichimoku Monitor` → `VUANG Webhook`
3. **Options → Trigger**: `Once Per Bar Close`
4. **Alert Name**: `VUANG 1D` (change per timeframe)
5. **Webhook URL**: `https://vuang-XXXX.vercel.app/webhook`
6. **Message**: Leave blank or use `{{strategy.order.alert_message}}`
   - The Pine Script `alertcondition` message IS the JSON payload — it auto-fills
7. Click **Create**

| Alert Name | Timeframe | TradingView Chart TF |
|------------|-----------|---------------------|
| VUANG 1D   | 1D        | 1D                  |
| VUANG 3D   | 3D        | 3D                  |
| VUANG 6D   | 6D        | Set chart to 6D*    |
| VUANG 9D   | 9D        | Set chart to 9D*    |
| VUANG 1W   | 1W        | 1W                  |
| VUANG 1M   | 1M        | 1M                  |

*6D and 9D may require TradingView Premium for custom timeframes.

---

## STEP 10 — Verify End-to-End

1. Wait for a bar to close on any configured timeframe
2. Check your Vercel function logs:
   - Vercel Dashboard → Deployments → Latest → **Functions** tab
3. Check Discord — the alert should appear in the correct channel
4. Check Supabase Table Editor → `signals` table — a new row should appear

To manually trigger a test:
```bash
curl -X POST https://vuang-XXXX.vercel.app/webhook \
  -H "Content-Type: application/json" \
  -d '{
    "secret": "YOUR_TRADINGVIEW_SECRET",
    "ticker": "BTCUSDT.P",
    "timeframe": "1D",
    "close": 94200,
    "high": 95100,
    "low": 93800,
    "volume": 18400,
    "chikou": 94200,
    "kijun": 91500,
    "tenkan": 92800,
    "senkou_a": 89200,
    "senkou_b": 87400,
    "btcd_chikou_vs_price": "above",
    "btcd_chikou_vs_cloud": "above",
    "btcd_tk": "bull",
    "btcd_kijun_slope": "rising",
    "es1_chikou_vs_price": "above",
    "es1_chikou_vs_cloud": "above",
    "es1_tk": "bull",
    "es1_kijun_slope": "rising"
  }'
```

Expected response: `{"status":"accepted","timeframe":"1D"}`

---

## Monitoring

- **Uptime**: Vercel Dashboard → Analytics
- **Logs**: Vercel Dashboard → Deployments → Functions → Real-time logs
- **Signals history**: Supabase Table Editor → `signals`
- **Current state**: `GET https://vuang-XXXX.vercel.app/states`
- **Health**: `GET https://vuang-XXXX.vercel.app/health`

---

## Troubleshooting

| Issue | Fix |
|-------|-----|
| 401 on webhook | Wrong TRADINGVIEW_SECRET in Vercel env vars |
| Discord alert not sending | Check DISCORD_WEBHOOK_* vars, verify channel permissions |
| Groq timeout | Free tier rate limits — add retry delay in agent.js |
| Supabase 403 | Use service_role key, not anon key |
| Vercel function timeout | Increase maxDuration in vercel.json (max 60s on hobby plan) |
| Pine Script "study" error | Make sure you're using Pine Script v5, not v4 |
| Alert not firing | Set frequency to "Once Per Bar Close", not "Every X minutes" |
