# VaniDesk

**A multilingual AI front desk for small businesses.** VaniDesk answers calls in the caller's own language (Telugu, Hindi, Tamil, English), can place reminder calls, and also works on WhatsApp. It books, reschedules and cancels appointments, answers FAQs, takes messages, and hands off to a human when needed. Every finished conversation gets a summary and a cost estimate on the owner's dashboard.

Built on the **Gemini Live API** (real-time voice) and **Gemini 3.5 Flash-Lite** (WhatsApp and summaries). Made for the *Build with Google Gemini* hackathon, Customer & Frontline Voice Agents track.

## Try it

Live demo: https://vanidesk-us.onrender.com (the host may sleep when idle, so the first load can take up to a minute).

- **Works now:** open **Talk**, allow the microphone, use headphones, and speak or type in English, Telugu, Hindi or Tamil. Book, reschedule or cancel an appointment, ask a clinic question, leave a message, or describe an emergency. Then look at **Bookings**, **Conversations** (summary, cost, response time), **Insights** and **Economics**.
- **Needs the owner PIN:** changing the business setup, and reading a full transcript. The PIN is in the submission notes.
- **Not connected on the live demo:** phone and WhatsApp. They need a Twilio number (see below). The demo business, bookings and caller details are invented, and the data resets when the host restarts.

## Architecture

```mermaid
flowchart LR
  subgraph callers["Customers"]
    browser["Browser mic"]
    phone["Phone"]
    whatsapp["WhatsApp"]
  end
  twilio["Twilio"]
  subgraph app["VaniDesk server (NestJS, for Cloud Run)"]
    voice["Voice session<br/>barge-in, transcripts, token usage"]
    chat["Chat agent loop"]
    tools["Tools: availability, book, find, reschedule,<br/>cancel, message, handoff, end call"]
    summary["Summary and cost"]
    store[("JSON store")]
    dash["Owner dashboard and API"]
  end
  subgraph gemini["Gemini (AI Studio key or Vertex AI)"]
    live["Gemini Live"]
    flash["Gemini 3.5 Flash-Lite"]
  end
  staff["Staff phone"]

  browser <-->|"PCM 16k in, 24k out"| voice
  phone <--> twilio
  whatsapp <--> twilio
  twilio <-->|"media stream, μ-law 8k"| voice
  twilio -->|"webhook"| chat
  voice <--> live
  chat <--> flash
  voice --> tools
  chat --> tools
  tools --> store
  voice --> summary
  chat --> summary
  summary <--> flash
  summary --> store
  dash <--> store
  tools -.->|"handoff"| twilio
  twilio -.-> staff
```

## What works

| Channel | How | Tested so far |
|---|---|---|
| 🖥️ Browser voice | Dashboard → **Talk** tab | Scripted live calls against Gemini: booking, reschedule, cancel, message, emergency handoff, barge-in. Tamil, Hindi and Telugu switching with typed input. |
| 📞 Phone (in + out) | Twilio Media Streams → `/ws/twilio` | Audio bridge and barge-in with a simulated Twilio stream. **Not yet with a real Twilio number.** |
| 💬 WhatsApp | Twilio webhook → `/twilio/whatsapp` | Webhook called locally. **Not yet with a real Twilio number.** |

**Agent tools:** `check_availability`, `book_appointment`, `find_booking`, `reschedule_appointment`, `cancel_appointment`, `take_message`, `transfer_to_human`, `end_call`.

**Owner dashboard:** live transcript, bookings, conversations with AI summaries, follow-ups and handoffs, unit economics, and business setup (hours, services, FAQs, rules). No code needed to change any of it.

## Unit economics

The **Economics** tab prices every conversation from Gemini's token usage (`usageMetadata`) and adds telephony per minute.

**Rates used** (per million tokens): Live audio $3.00 in and $12.00 out, Live text $0.75 in and $4.50 out, Flash-Lite $0.30 in and $2.50 out. USD at ₹85. Telephony at $0.005 a minute is our assumption; check your provider.

**Measured:** four browser test calls (4.8 minutes in total) cost ₹4.07 a minute for AI, or **₹4.49 a minute with telephony**. Token usage counts the conversation context again on every turn, so longer calls cost more per minute: one 89-second scripted call came to about ₹5.7 a minute. This is a small sample.

At ₹4.49 a minute, for 1,500 calls a month:

| | 2.5-minute calls (planning case) | 1.2-minute calls (test average) |
|---|---|---|
| AI per call | ₹11.2 | ₹5.4 |
| Receptionist per call | ₹12 | ₹12 |
| AI per month | ₹16,853 | about ₹8,090 |
| Receptionist per month | ₹18,000 | ₹18,000 |
| Saving | 6% | 55% |

**What this means:** for long calls, the AI costs about the same as one daytime receptionist. The gain is coverage: it answers at night, takes several calls at once, and speaks four languages. Covering 24 hours with people needs about three shifts (assumed ₹54,000 a month at the same salary), against which the AI is about 69% cheaper even at 2.5-minute calls.

A WhatsApp chat uses no audio tokens: a four-message test chat cost about ₹0.30.

All rates and salary figures can be changed in `.env`.

## How it handles the hard parts

- **Barge-in.** Gemini voice activity detection is tuned for noisy lines (`VAD_*` in `.env`). When the caller talks over the agent, Gemini sends `interrupted`. Twilio then gets a `clear` event, and the browser stops all scheduled audio.
- **Handoffs.** The agent calls `transfer_to_human` when the caller asks for a person, is angry, has an emergency (urgency `high`), has a billing or complaint issue, or was not understood twice. Every handoff creates a follow-up. On a phone call with `HANDOFF_PHONE` set, the call is moved to staff with `<Dial>`.
- **No double booking.** The agent can only book times the server reports as free, and the server checks the time, date, service, name and phone again before saving.

## Run it locally

```bash
cp .env.example .env        # add GEMINI_API_KEY
npm install
npm run dev                 # http://localhost:8080
npm test
```

Open http://localhost:8080 → **Talk** → tap the call button. Use headphones so the agent does not hear itself.

### Get a Gemini API key
1. Go to https://aistudio.google.com/apikey and create a key in your Google Cloud project.
2. Put it in `.env` as `GEMINI_API_KEY`. Never commit `.env`.
3. If `gemini-3.1-flash-live-preview` is not available on your key, set `GEMINI_LIVE_MODEL=gemini-2.5-flash-native-audio-preview-12-2025`.

### Or use Vertex AI
Set `GOOGLE_GENAI_USE_VERTEXAI=true` and `GOOGLE_CLOUD_PROJECT`. No API key is needed; credentials come from Google Cloud. The Live model defaults to `gemini-3.8-live` in `asia-south1`. This mode has not yet been tested against a live Google Cloud project.

## Phone + WhatsApp (Twilio)

Twilio needs a public HTTPS URL. Use **ngrok** locally, or Cloud Run (below).

```bash
ngrok http 8080            # copy the https URL into PUBLIC_URL in .env, restart
```

1. Create a Twilio account and get a voice number. A trial account can only call verified numbers.
2. Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` and `HANDOFF_PHONE` in `.env`.
3. Number → Voice → **A call comes in** → `POST {PUBLIC_URL}/twilio/voice`.
4. WhatsApp sandbox → **When a message comes in** → `POST {PUBLIC_URL}/twilio/whatsapp`.

Twilio signature checking is on by default. Set `TWILIO_VALIDATE_SIGNATURE=false` only for local tests without Twilio.

**Exotel** is cheaper for Indian numbers and has a similar voice-streaming API. It is the next adapter to add.

## Deploy to Google Cloud Run

Replace the capitalised values:

```bash
gcloud services enable run.googleapis.com cloudbuild.googleapis.com aiplatform.googleapis.com

gcloud projects add-iam-policy-binding PROJECT_ID \
  --member="serviceAccount:PROJECT_NUMBER-compute@developer.gserviceaccount.com" \
  --role="roles/aiplatform.user"

gcloud run deploy vanidesk --source . --region asia-south1 --allow-unauthenticated \
  --timeout 3600 --session-affinity --min-instances 1 --max-instances 1 --no-cpu-throttling \
  --set-env-vars GOOGLE_GENAI_USE_VERTEXAI=true,GOOGLE_CLOUD_PROJECT=PROJECT_ID,DEMO_PIN=LONG_PIN

gcloud run services update vanidesk --region asia-south1 \
  --update-env-vars PUBLIC_URL=https://YOUR_SERVICE_URL
```

- To use an AI Studio key instead of Vertex AI, pass `GEMINI_API_KEY=...,DEMO_PIN=...` as the environment variables.
- `--max-instances 1`: data and chat history live in one instance.
- `--no-cpu-throttling`: call summaries run after the call has ended.
- `--timeout 3600`: allows long WebSocket calls.

The prototype keeps data in a JSON file, which resets on every redeploy. Firestore or PostgreSQL is the production step.

## Security

- Changing anything through the dashboard API, or reading a full conversation, needs the owner PIN (`DEMO_PIN`). With no PIN set, a production server refuses both.
- On the phone and WhatsApp, a customer can only see and change bookings under their own number. The browser demo has no caller ID, so it asks for the booking's phone number (this is not proof of identity).
- Phone fields in API responses are masked.
- **Voice cost guards** (set in `.env`):
  - `MAX_CONCURRENT_CALLS` (default 3): further callers are told the lines are busy (browser) or are hung up on (phone).
  - `MAX_CALL_SECONDS` (default 300): the agent then says goodbye and hangs up.
  - `STREAM_TOKEN`: the secret that `/ws/twilio` requires. A random value is made at each start if empty; set it if you run more than one instance.
- **Prototype limits:** names, bookings, conversation summaries and last lines are readable without a PIN, and the browser voice socket (`/ws/browser`) is open to anyone, within the limits above. Use invented data only.

## Failure handling

Each part has a limit, and a defined result when it fails. The prototype does not retry model calls: a failed step ends cleanly and tells the customer.

| Part | Limit | When it fails |
|---|---|---|
| Voice line (browser or phone) | `MAX_CONCURRENT_CALLS`, `MAX_CALL_SECONDS`, 1 MiB per WebSocket frame, 500 characters per typed message | A new caller gets "busy". At the time limit the agent says goodbye, then hangs up. |
| Gemini Live connect | 10 s | The call is refused and the line is freed. A session that connects late is closed. |
| Gemini Live, mid-call | None | If Gemini closes the session, the call ends and is summarised. There is no reconnect. |
| WhatsApp reply | 12 s, 5 tool rounds, 400 output tokens | The whole turn is dropped from history, so later messages still work. The customer is asked to send it again. |
| Tools | Input checks on date, time, service and phone | An error goes back to the model and nothing is changed. A reschedule restores the old slot if the new one is not free. |
| Post-call summary | 20 s | The call is saved without a summary. |
| JSON store | Written 200 ms after a change, to a temp file, then renamed | A failed write is logged and tried again every 5 s. Data stays in memory meanwhile. A crash can lose the last 200 ms. |

The JSON file resets on every redeploy (see above). It has no size limit, and `/api` and `/ws/browser` have no per-IP rate limit.

## Monitoring

| Where | What it gives you |
|---|---|
| `GET /api/health` | `200` with `{ok, gemini, store, uptimeSec}`. `503` if Gemini is not set up or the data file cannot be written. Point the host's health check here (`/health` is only the web page). |
| `GET /api/status` | Active calls, and `failures`: counts since the server started (summary, Gemini Live connect, WhatsApp, saves, busy refusals, unhandled errors). Counts reset on restart. |
| `GET /api/metrics` | The same counts, plus HTTP requests by status class, saved conversations by channel, and reply times (voice and WhatsApp), in Prometheus text format. It holds no names or numbers. |
| `GET /api/tool-stats` | Calls, errors and average time per tool. |
| Logs | Failures carry `conversation=<id>`, so an error can be tied to a conversation. HTTP failures (4xx, 5xx), writes and requests over 1 s are logged without the query string. |

A rejected promise that nothing handled is logged and counted, and the server keeps running. An uncaught exception is logged, the data is saved, and the process exits so the host restarts it.

## How it's built

```
src/
  agent/
    live-session.ts   Gemini Live session: audio, barge-in, transcripts, tool calls, usage
    agent.service.ts  Starts voice sessions; WhatsApp chat loop with function calling
    tools.ts          Tool declarations and execution (booking, handoff, messages)
    prompt.ts         System prompt
    summary.service.ts  Post-call summary (JSON schema output)
    timeout.ts        withTimeout(): gives up on a slow Gemini call
    prometheus.ts     Text for GET /api/metrics
    economics.ts      Cost per call and AI-vs-receptionist report
  audio/codec.ts      μ-law ↔ PCM16, resampling 8k/16k/24k
  channels/           Browser WebSocket, Twilio media stream, Twilio webhooks
  store/              JSON-file store, slot calculation
  api/                Dashboard REST API
public/               Dashboard (plain HTML/JS, no build step)
```

**Keeping cost down:** WhatsApp uses the text model, not audio. Chat history is capped at 20 messages. Long calls use sliding-window context compression.

## Demo video script (1–2 minutes)

1. **Dashboard (5s):** the clinic's setup, hours and FAQs.
2. **Telugu booking call (30s):** "Naaku repu teeth cleaning appointment kavali". The agent checks free slots and books. Show it in the Bookings tab.
3. **Barge-in (10s):** while the agent lists times, interrupt with "Saayantram 5 ki".
4. **Hindi FAQ (10s):** "Kya aap insurance lete ho?"
5. **Emergency handoff (15s):** "Bahut dard ho raha hai, blood aa raha hai". The agent marks it urgent. Show the follow-up.
6. **WhatsApp or typed chat (10s):** reschedule the booking.
7. **Economics tab (15s):** cost per minute and the comparison.
