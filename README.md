# VaniDesk

**A multilingual AI front desk for small businesses.** VaniDesk answers calls and makes calls in the caller's own language (Telugu, Hindi, Tamil, English and more), and it also works on WhatsApp. It books, reschedules and cancels appointments, answers FAQs, takes messages, and hands off to a human when needed. Every conversation gets a summary and a cost estimate on the owner's dashboard.

Built on **Gemini Live API** (real-time voice) + **Gemini Flash** (WhatsApp and summaries). Made for the *Build with Google Gemini* hackathon, in the Customer & Frontline Voice Agents track.

## What works

| Channel | How | Notes |
|---|---|---|
| 🖥️ Browser voice | Dashboard → **Talk** tab | Mic → WebSocket → Gemini Live. Best for the demo. |
| 📞 Phone (in + out) | Twilio Media Streams → `/ws/twilio` | μ-law 8 kHz ↔ PCM 16/24 kHz. Outbound reminder calls from the Bookings tab. |
| 💬 WhatsApp | Twilio WhatsApp → `/twilio/whatsapp` | Text model with the same tools; no audio tokens, so it's very cheap. |

**Agent tools:** `check_availability`, `book_appointment`, `find_booking`, `reschedule_appointment`, `cancel_appointment`, `take_message`, `transfer_to_human`, `end_call`.

**Owner dashboard:** live transcript, bookings, conversations with AI summaries, follow-ups and handoffs, unit economics, and business setup (hours, services, FAQs, rules). No code needed to change any of it.

## Answers to the judges' feedback

1. **Unit economics: AI cost vs a human receptionist.** The **Economics** tab measures real token usage from Gemini's `usageMetadata` for every call and adds telephony cost per minute. It then compares the monthly total with a receptionist's salary. Before 3 real calls exist, it uses a planning model (25 audio tokens per second, context re-reads included). Default planning numbers: about **₹1.3 per minute** including telephony. That is about ₹4,900 a month for 1,500 calls of 2.5 minutes each, against ₹18,000 for a receptionist, a **~73% saving**. The AI also works 24/7 and in every language at once. All rates are in `.env`.
2. **Noisy-line barge-in.** Gemini Live voice activity detection is tuned for phone lines (`VAD_*` in `.env`). Low start sensitivity ignores background noise, and the prefix padding and silence window are tuned too. When the caller talks over the agent, Gemini sends `interrupted`. We then drop queued audio at once: Twilio gets a `clear` event, and the browser stops all scheduled audio buffers. The agent stops mid-sentence and listens.
3. **Edge-case handoffs during a call.** The agent calls `transfer_to_human` in these cases: the caller asks for a person, the caller is angry, it's an emergency (severe pain, bleeding, accident → urgency `high`), it's a billing or complaint issue, or the agent failed to understand twice. On a phone call, the live call is moved to `HANDOFF_PHONE` with `<Dial>`. If staff don't answer, the caller hears a polite fallback. With no staff line, the agent promises a call back. Every handoff creates a **follow-up** on the dashboard.

## Run it locally

```bash
cp .env.example .env        # add GEMINI_API_KEY
npm install
npm run dev                 # http://localhost:8080
npm test                    # unit tests (audio codec, slots, tools, economics)
```

Open http://localhost:8080 → **Talk** → tap the call button. Use headphones so the agent doesn't hear itself.

### Get a Gemini API key
1. Go to https://aistudio.google.com/apikey and create a key in the Google Cloud project where you redeemed the hackathon credits.
2. Put it in `.env` as `GEMINI_API_KEY`. Never commit `.env`.
3. If `gemini-3.1-flash-live-preview` isn't available on your key, set `GEMINI_LIVE_MODEL=gemini-2.5-flash-native-audio-preview-12-2025`.

## Phone + WhatsApp (Twilio)

Twilio needs a public HTTPS URL. Use **ngrok** for local testing, or deploy to Cloud Run (below).

```bash
ngrok http 8080            # copy the https URL into PUBLIC_URL in .env, restart
```

1. Create a Twilio account and buy or claim a voice number. On a trial account you can only call numbers you have verified.
2. Set `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` and `HANDOFF_PHONE` in `.env`.
3. Number → Voice → **A call comes in** → Webhook `POST {PUBLIC_URL}/twilio/voice`.
4. WhatsApp sandbox (Messaging → Try it out → WhatsApp) → **When a message comes in** → `POST {PUBLIC_URL}/twilio/whatsapp`.
5. Set `TWILIO_VALIDATE_SIGNATURE=true` once it works.

**Exotel** is cheaper for Indian numbers. It has a similar voice-streaming API and is the next adapter to add. The bridge in `src/channels/twilio-media.ts` is the only part that changes.

## Deploy to Google Cloud Run

```bash
gcloud run deploy vanidesk --source . --region asia-south1 --allow-unauthenticated \
  --timeout 3600 --session-affinity --min-instances 1 \
  --set-env-vars GEMINI_API_KEY=...,PUBLIC_URL=https://<your-service-url>
```
Cloud Run supports WebSockets. The `--timeout` setting allows long calls. Then point the Twilio webhooks at the Cloud Run URL. Note: the prototype keeps data in a JSON file, which resets on redeploy. Move it to PostgreSQL or Firestore for production.

## How it's built

```
src/
  agent/
    live-session.ts   Gemini Live session: audio in/out, barge-in, transcripts, tool calls, usage
    agent.service.ts  Starts voice sessions; WhatsApp chat loop with function calling
    tools.ts          Tool declarations + execution (booking engine, handoff, messages)
    prompt.ts         Short, stable system prompt (keeps token cost low)
    summary.service.ts  Post-call summary with Gemini Flash (JSON schema output)
    economics.ts      Cost per call and AI-vs-receptionist report
  audio/codec.ts      μ-law ↔ PCM16, resampling 8k/16k/24k
  channels/           Browser WebSocket, Twilio media stream, Twilio webhooks
  store/              JSON-file store, slot calculation
  api/                Dashboard REST API
public/               Dashboard (plain HTML/JS, no build step)
```

**How it stays cheap:**
- The system prompt is short and stable.
- WhatsApp uses the text model, not audio.
- Summaries use Flash with no thinking budget.
- Chat history is capped at 20 turns.
- Older call context is compressed with a sliding window.

## Demo video script (1–2 minutes)

1. **Show the dashboard (5s):** the clinic's setup, hours and FAQs.
2. **Telugu booking call (30s):** "Naaku repu teeth cleaning appointment kavali". The agent checks free slots and books. Show the booking appearing in the Bookings tab.
3. **Barge-in (10s):** while the agent is listing times, interrupt with "Saayantram 5 ki". The agent stops at once and adapts.
4. **Hindi FAQ (10s):** "Kya aap insurance lete ho?"
5. **Emergency handoff (15s):** "Bahut dard ho raha hai, blood aa raha hai". The agent marks it urgent and transfers. Show the follow-up appearing.
6. **WhatsApp (10s):** reschedule the same booking by chat.
7. **Economics tab (15s):** ₹/min, cost per call, and AI vs receptionist.
