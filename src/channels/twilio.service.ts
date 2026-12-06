import { Injectable, Logger } from '@nestjs/common';
import twilio, { Twilio } from 'twilio';
import { config } from '../config';

/** Thin wrapper around the Twilio REST client: outbound calls, transfer, hang up. */
@Injectable()
export class TwilioService {
  private readonly log = new Logger(TwilioService.name);
  private client?: Twilio;

  get configured() {
    return Boolean(config.twilio.accountSid && config.twilio.authToken && config.twilio.phoneNumber);
  }

  private get api(): Twilio {
    if (!this.configured) throw new Error('Twilio is not configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and TWILIO_PHONE_NUMBER.');
    this.client ??= twilio(config.twilio.accountSid, config.twilio.authToken);
    return this.client;
  }

  /** TwiML that connects a call to our media-stream WebSocket. */
  streamTwiml(params: Record<string, string | undefined>): string {
    if (!config.publicUrl) throw new Error('PUBLIC_URL is not set');
    const wsUrl = config.publicUrl.replace(/^http/, 'ws') + '/ws/twilio';
    const r = new twilio.twiml.VoiceResponse();
    const stream = r.connect().stream({ url: wsUrl });
    for (const [name, value] of Object.entries(params)) {
      if (value) stream.parameter({ name, value });
    }
    stream.parameter({ name: 'token', value: config.streamToken });
    return r.toString();
  }

  async callOut(to: string, params: Record<string, string | undefined>) {
    const call = await this.api.calls.create({
      to,
      from: config.twilio.phoneNumber,
      twiml: this.streamTwiml({ ...params, direction: 'outbound', customerPhone: to }),
    });
    return { callSid: call.sid, status: call.status };
  }

  /** Live transfer: replace the AI stream with a dial to staff. Returns false if no staff number. */
  async transfer(callSid: string, reason: string): Promise<boolean> {
    if (!config.handoffPhone || !this.configured) return false;
    const r = new twilio.twiml.VoiceResponse();
    r.say({ voice: 'Polly.Aditi', language: 'en-IN' }, 'Connecting you to our staff. Please hold.');
    const dial = r.dial({ callerId: config.twilio.phoneNumber, timeout: 25 });
    dial.number(config.handoffPhone);
    // If staff do not answer, fall back gracefully.
    r.say({ voice: 'Polly.Aditi', language: 'en-IN' }, 'Sorry, our staff are busy. We will call you back shortly. Thank you.');
    try {
      await this.api.calls(callSid).update({ twiml: r.toString() });
      this.log.log(`Transferred ${callSid} to staff: ${reason}`);
      return true;
    } catch (e) {
      this.log.error(`Transfer failed: ${e}`);
      return false;
    }
  }

  async hangUp(callSid: string) {
    try {
      await this.api.calls(callSid).update({ status: 'completed' });
    } catch (e) {
      this.log.warn(`Hang up failed: ${e}`);
    }
  }

  validate(signature: string | undefined, url: string, params: Record<string, string>): boolean {
    if (!config.twilio.validateSignature) return true;
    return Boolean(signature) && twilio.validateRequest(config.twilio.authToken, signature!, url, params);
  }
}
