import { Logger } from '@nestjs/common';
import { WebSocket, RawData } from 'ws';
import { AgentService } from '../agent/agent.service';
import { LiveAgentSession } from '../agent/live-session';

/**
 * Browser "talk to the agent" channel.
 * Client → server: binary PCM16 16 kHz mic audio; JSON {type:'start'|'text'|'stop'}.
 * Server → client: binary PCM16 24 kHz agent audio; JSON events.
 */
export function handleBrowserSocket(ws: WebSocket, agent: AgentService) {
  const log = new Logger('BrowserVoice');
  let session: LiveAgentSession | undefined;
  let starting = false;
  let stopped = false; // caller pressed stop, possibly while Gemini was still connecting
  const send = (obj: unknown) => ws.readyState === ws.OPEN && ws.send(JSON.stringify(obj));

  const start = async () => {
    if (session || starting) return;
    starting = true;
    stopped = false;
    try {
      const s = await agent.startVoice(
        { channel: 'browser', direction: 'inbound' },
        {
          // In the browser demo there is no phone line to bridge, so we show the handoff
          // in the UI and create a follow-up for staff. Returning false tells the agent so.
          onHandoff: () => false,
        },
      );
      if (stopped || ws.readyState !== ws.OPEN) return void (await s.end());
      session = s;
      send({ type: 'started', conversationId: session.conversation.id });
      session.on('audio', (pcm: Buffer) => ws.readyState === ws.OPEN && ws.send(pcm));
      session.on('interrupted', () => send({ type: 'interrupted' }));
      session.on('transcript', (t) => send({ type: 'transcript', ...t }));
      session.on('tool', (t) => send({ type: 'tool', ...t }));
      session.on('handoff', (h) => send({ type: 'handoff', ...h }));
      session.on('latency', (l) => send({ type: 'latency', ...l }));
      session.on('ended', (c) => {
        send({ type: 'ended', conversationId: c.id });
        session = undefined;
      });
    } catch (e: any) {
      if (e?.message === 'BUSY') {
        log.warn('All lines busy, browser call refused');
        send({ type: 'error', message: 'All lines are busy, please try again in a minute.' });
      } else {
        log.error(e);
        send({ type: 'error', message: e?.message ?? String(e) });
      }
      session = undefined;
    } finally {
      starting = false;
    }
  };

  ws.on('message', async (data: RawData, isBinary: boolean) => {
    if (isBinary) {
      session?.sendAudio(Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer));
      return;
    }
    let msg: any;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'start') await start();
    else if (msg.type === 'text' && typeof msg.text === 'string') session?.sendText(msg.text.slice(0, 500));
    else if (msg.type === 'stop') {
      stopped = true;
      await session?.end();
    }
  });

  ws.on('close', () => void session?.end());
  ws.on('error', () => void session?.end());
}
