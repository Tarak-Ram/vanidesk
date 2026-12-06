import { Logger } from '@nestjs/common';
import { WebSocket, RawData } from 'ws';
import { AgentService } from '../agent/agent.service';
import { LiveAgentSession } from '../agent/live-session';
import { geminiToTwilio, twilioToGemini } from '../audio/codec';
import { config } from '../config';
import { StoreService } from '../store/store.service';
import { TwilioService } from './twilio.service';

/**
 * Bridges a Twilio Media Stream (phone call) to a Gemini Live session.
 * Barge-in: when Gemini says the caller interrupted, we send Twilio a "clear"
 * so any agent audio still buffered on the line is dropped immediately.
 */
export function handleTwilioSocket(ws: WebSocket, agent: AgentService, twilio: TwilioService, store: StoreService) {
  const log = new Logger('TwilioMedia');
  let session: LiveAgentSession | undefined;
  let streamSid = '';
  let callSid = '';
  let transferring = false;
  let stopped = false; // caller may hang up while Gemini is still connecting
  const early: Buffer[] = [];

  const send = (obj: unknown) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(obj));

  ws.on('message', async (data: RawData) => {
    let msg: any;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    switch (msg?.event) {
      case 'start': {
        if (!msg.start) break;
        if (msg.start.customParameters?.token !== config.streamToken) {
          log.warn('Rejected a media stream with a missing or wrong token');
          ws.close(1008);
          break;
        }
        streamSid = msg.start.streamSid;
        callSid = msg.start.callSid;
        const p = msg.start.customParameters ?? {};
        const booking = p.bookingId ? store.getBooking(p.bookingId) : undefined;
        log.log(`Call ${callSid} started (${p.direction ?? 'inbound'})`);
        try {
          const s = await agent.startVoice(
            {
              channel: 'phone',
              direction: p.direction === 'outbound' ? 'outbound' : 'inbound',
              customerPhone: p.customerPhone,
              purpose: p.purpose,
              booking,
              note: p.note,
            },
            {
              onHandoff: async (reason) => {
                // Let the agent finish its short "connecting you" line first.
                await new Promise((r) => setTimeout(r, 2500));
                transferring = await twilio.transfer(callSid, reason);
                return transferring;
              },
              onEndCall: () => void twilio.hangUp(callSid),
            },
          );
          if (stopped || ws.readyState !== ws.OPEN) {
            await s.end();
            break;
          }
          session = s;
          session.on('audio', (pcm: Buffer) => {
            if (transferring) return;
            send({ event: 'media', streamSid, media: { payload: geminiToTwilio(pcm) } });
          });
          session.on('interrupted', () => send({ event: 'clear', streamSid }));
          for (const b of early.splice(0)) session.sendAudio(b);
        } catch (e: any) {
          if (e?.message === 'BUSY') log.warn(`All lines busy, hanging up call ${callSid}`);
          else log.error(`Could not start agent for call ${callSid}: ${e}`);
          void twilio.hangUp(callSid);
        }
        break;
      }
      case 'media': {
        if (typeof msg.media?.payload !== 'string') break;
        if (msg.media.track && msg.media.track !== 'inbound') break;
        const pcm = twilioToGemini(msg.media.payload);
        if (session) session.sendAudio(pcm);
        else if (early.length < 100) early.push(pcm); // ~2s buffered while Gemini connects
        break;
      }
      case 'stop':
        log.log(`Call ${callSid} stream stopped`);
        stopped = true;
        await session?.end();
        break;
    }
  });

  ws.on('close', () => void session?.end());
  ws.on('error', () => void session?.end());
}
