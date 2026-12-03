# VaniDesk hardening plan

Status: ready to build, **partially reviewed** (see [Review status](#review-status)). Baseline: commit f29c564. Findings come from reading the code; none were reproduced against a running server, and the existing tests have not been run (`node_modules` is not installed).

## Problem

VaniDesk is a hackathon prototype that the README exposes publicly (ngrok, or Cloud Run with `--allow-unauthenticated`). It stores caller names, phone numbers and call transcripts, and it can place paid phone calls.

| # | Gap | Where |
|---|-----|-------|
| G1 | Dashboard API has no login: anyone can read bookings and transcripts, edit the business profile, and place outbound calls to any number with their own note | `src/api/api.controller.ts`, `src/main.ts` |
| G2 | `/ws/browser` and `/ws/twilio` accept any client: free Gemini usage; `/ws/twilio` also trusts client-supplied `customerPhone`, `bookingId`, `note` and `callSid` | `src/main.ts`, `src/channels/twilio-media.ts` |
| G3 | Twilio signature check is off unless `TWILIO_VALIDATE_SIGNATURE=true`, so webhooks (including WhatsApp sender identity) can be forged | `src/config.ts`, `src/channels/twilio.service.ts` |
| G4 | A caller can find any booking by partial name or a spoken phone number, then cancel or reschedule any booking by id | `src/agent/tools.ts`, `src/store/store.service.ts` |
| G5 | A socket message such as `null`, a `start` event with no `start` object, or an unparsable upgrade path throws and may crash the process | `src/channels/*.ts`, `src/main.ts` |
| G6 | Business profile and tool arguments are not validated, and the dashboard inserts some values into HTML unescaped (stored XSS) | `src/api/api.controller.ts`, `src/agent/tools.ts`, `public/app.js` |
| G7 | An unreadable data file is silently replaced by an empty database; data also resets on redeploy | `src/store/store.service.ts`, `README.md` |
| G8 | Duplicate `start` messages open two Gemini sessions; a stop or close during connect leaves a session running | `src/channels/browser-voice.ts`, `src/channels/twilio-media.ts` |

## Goal

On a public URL, only holders of the owner password see data or spend money through the dashboard, only Twilio reaches the phone and WhatsApp paths, and a caller can touch only their own bookings. The demo flow keeps working, with the setup described in item 8. Demo judges get a temporary password, which grants full owner access.

## Implementation

### 1. Owner login (G1)

- The server exits at startup, naming the variable, unless `DASHBOARD_PASSWORD` is set and at least 12 characters. This applies in every environment: there is no open mode, because a tunnel such as ngrok reaches a loopback server.
- `POST /api/login` compares in constant time and sets a cookie with `HttpOnly`, `SameSite=Strict`, `Path=/` (so the socket upgrade receives it) and `Max-Age=43200`. `Secure` is set when the socket is encrypted, or when `TRUST_PROXY=true` and the last `X-Forwarded-Proto` value is `https`.
- A session is a random 256-bit id held in server memory for 12 hours. `POST /api/logout` (dashboard button) removes it. A restart signs everyone out.
- Logout and expiry close that session's live browser sockets.
- One guard protects every `/api` route except login. The dashboard shows a login form on 401. A browser cannot read why a socket upgrade failed, so when the socket closes before opening, the dashboard calls `/api/status` and shows the login form on 401.
- Throttle: five failures from one address in a 15-minute window, starting at the first failure, block every attempt from it (correct ones included) with 429 until the window ends. Success clears the count. Track at most 10,000 addresses, dropping the oldest.
- Client address is the socket address, or the last `X-Forwarded-For` entry only when `TRUST_PROXY=true`.

### 2. Socket access (G2, G5, G8)

- The upgrade handler catches all errors (unparsable path, malformed cookie or `Origin`, raw socket errors) and destroys only that socket.
- `/ws/browser` requires a valid session and an `Origin` whose host equals the request `Host`.
- `streamTwiml` sends Twilio only a random 256-bit single-use token. The stream parameters stay in server memory under it for 5 minutes, and session parameters come from that entry only. A restart voids pending tokens.
- `callSid` and `streamSid` are read from the `start` event after the token is accepted. An inbound entry stores the webhook `CallSid`, which the event must match. An outbound entry has none, because it does not exist when the TwiML is built.
- A `/ws/twilio` socket with no valid `start` within 5 seconds is closed. Media before it is discarded.
- Parse and type-check every message; an error closes that socket only.
- Only one session may start per socket. A `stop` message or event, or a socket close, during connect cancels the pending start and ends any session that finishes connecting.

### 3. Twilio webhooks (G3)

- Every webhook is validated; `TWILIO_VALIDATE_SIGNATURE` is removed.
- `TWILIO_AUTH_TOKEN` and `PUBLIC_URL` must both be set, otherwise webhooks return 401 and log why.

### 4. Booking ownership (G4)

- A **usable caller number** is `+` followed by 10 to 15 digits and is not a Twilio placeholder for withheld callers (+266696687, +7378742833, +8656696, +86282452253, +2562533; confirm this list against Twilio documentation).
- An unusable number is treated as absent everywhere: it is never saved as a booking or follow-up phone, and the prompt asks the caller for a number.
- On phone and WhatsApp the caller number is the inbound sender. On outbound calls it is the destination stored with the stream token.
- New bookings store the caller number in full as `callerPhone`, separate from the contact `phone`.
- A caller owns a booking when their full number equals `callerPhone`, or when the caller number starts with `+91` and its last 10 digits equal the contact `phone`.
- `find_booking`, `reschedule_appointment` and `cancel_appointment` act only on owned bookings. A booking that is not owned returns the same "Booking not found". Name search and spoken numbers do not widen access; the agent offers handoff or a message instead.
- Update the `find_booking` declaration ("by phone or name") and the instructions in `src/agent/prompt.ts` to match.
- The browser channel keeps full access.
- Caller ID can be spoofed. The README states this remaining risk.

### 5. Input validation and escaping (G6)

API input is rejected with 400 naming the field. Strings are trimmed before length checks, and unknown fields are dropped.

| Field | Rule |
|---|---|
| Business name, type, address | 1-200 |
| greeting | 0-500 |
| languages | 1-10 items of 1-40 |
| slotMinutes | integer 5-240 |
| hours | keys mon-sun; each an even-length, strictly ascending list of at most 8 `HH:mm` values, 00:00-23:59 |
| services | 1-50; unique names of 1-80; durationMin integer 5-480; optional priceInr integer 0-1000000 |
| faqs | 0-50; q 1-300, a 1-1000 |
| policies | 0-30 of 1-300 |
| Outbound destination | strip spaces, hyphens, brackets; 10 digits gets `+91`; result must be `+` and 10-15 digits |
| Outbound bookingId, note | at most 16 and 400 |
| Follow-up `done` | boolean |
| Unknown bookingId or follow-up id | 404 |

Tool arguments return a tool error when a required value is missing or invalid:

- name 1-80, language at most 40, message 1-500
- date a valid `YYYY-MM-DD`, time `HH:mm`, service an existing one, booking_id a string of at most 16
- a phone that is not 10-15 digits, or a non-string optional value, is ignored
- a handoff is never refused: missing `urgency` becomes `normal`, an invalid one becomes `high`, and `reason` is cut to 300 characters or defaulted

Line breaks become spaces in names and outbound notes before they reach `buildSystemPrompt`. Escape every interpolated value in `public/app.js`.

A refused reschedule leaves the booking's previous status unchanged.

### 6. Data safety and shutdown (G7)

- Valid data is an object with a `business` object and arrays `bookings`, `conversations` and `followUps`, whose items are objects with a string `id` (conversations also need `transcript` and `toolCalls` arrays).
- On load, the stored business is checked only for what would crash or hang the server (wrong types, non-positive `slotMinutes` or `durationMin`). The stricter limits in item 5 apply to new saves, so existing data does not block startup.
- Invalid data stops startup, naming the file and field. The file is not modified and nothing is flushed. The README explains the fix: edit the file, or delete it to start fresh. A missing file starts with default data.
- Shutdown belongs to one provider that knows the socket servers and live sessions: flush, close sockets, wait at most 5 seconds for call summaries, flush again, then exit explicitly. Remove the separate `SIGTERM` listener.

### 7. Logging

Log rejected logins, socket upgrades, stream tokens and signatures with the reason (signature failures with the URL used). Log each outbound call with the destination's last 4 digits. Never log passwords, session ids, stream tokens or auth tokens.

### 8. Docs

- `.env.example`: remove `TWILIO_VALIDATE_SIGNATURE`; add `DASHBOARD_PASSWORD` and `TRUST_PROXY`.
- README local setup includes the password. ngrok and Cloud Run instructions set `TRUST_PROXY=true`; without it, every tunnel client shares one address and five bad guesses lock out the owner.
- Remove the old "set signature validation to true" step.
- The deploy command includes the password and `--max-instances 1`, and explains setting `PUBLIC_URL` after the first deploy.
- Say that data is ephemeral on Cloud Run, and that changing the password redeploys and wipes it.
- Demo script: to reschedule by WhatsApp, book by phone from the same number, or give the WhatsApp `+91` number as the contact number during a browser booking.

## Tests

Vitest, in `test/`:

- Startup: password unset, short, valid.
- Login: guard accept and reject, upgrade using the login response's cookie, expiry and logout (including open sockets), sixth attempt refused, other address unaffected, spoofed forwarding header ignored.
- Sockets: bad path, wrong origin, malformed cookie, malformed messages, double start, stop and close during connect on both channels.
- Stream token: valid inbound and outbound, expired, reused, unknown, CallSid mismatch, silent socket.
- Webhooks: unsigned, wrong, correct, missing token, missing URL.
- Ownership: other caller refused for find, cancel and reschedule; booker keeps access to a booking made for another phone; each placeholder refused and never stored; foreign number with matching last 10 digits refused; legacy booking matched on `phone`.
- Validation: one rejection per field group, tool argument cases, invalid urgency still hands off, refused reschedule keeps status.
- XSS: add `happy-dom` as a dev dependency, load the dashboard with a stubbed `fetch` returning raw payloads, and assert they render as text.
- Data: bad JSON, wrong shape, bad item, file bytes unchanged.
- Logs contain no secrets.
- Existing tests still pass; move the hardcoded `/tmp` path in `test/core.spec.ts` to the OS temp directory.

Test seams: export an app factory that accepts config (today `config` is read once at import), and share one session-check function between the API guard and the upgrade handler. If Vitest does not emit decorator metadata for Nest injection, use the SWC plugin.

Manual check in a Linux container: `SIGTERM` during an open call exits and keeps the data.

## Out of scope

PostgreSQL or Firestore, multiple owners or businesses, general rate limiting beyond login, spend caps, maximum call duration, security response headers and content security policy, serialising concurrent WhatsApp messages per sender, the Exotel adapter, data retention, and new agent features.

## Review status

| Review | State |
|---|---|
| Spec review 1 | Failed, 5/10. Findings applied. |
| Spec review 2 | Failed, 6/10. Findings applied; **not re-verified**. |
| CEO review sections and second opinion | Not run |
| Developer-experience review | Not run |
| Engineering review (architecture, tests, performance) | Not run |
| Codex outside review | Unavailable (not installed) |

The review stopped here at the owner's choice. `/autoplan` did not complete, so this plan is not approved by it.

Choices made during review that you may want to change:

- A password is required even for local use.
- Signature checking has no off switch for debugging.
- Judges get full owner access through a temporary password. A recorded demo is the alternative.
- Ownership by `+91` contact number assumes Indian callers.
