import { Body, Controller, Header, Headers, HttpCode, Logger, Post, Req, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import twilio from 'twilio';
import { AgentService } from '../agent/agent.service';
import { config } from '../config';
import { TwilioService } from './twilio.service';

/**
 * Twilio webhooks.
 *  - POST /twilio/voice     → set as the phone number's "A call comes in" webhook
 *  - POST /twilio/whatsapp  → set as the WhatsApp sender / sandbox "When a message comes in" webhook
 */
@Controller('twilio')
export class TwilioController {
  private readonly log = new Logger(TwilioController.name);

  constructor(
    private readonly twilio: TwilioService,
    private readonly agent: AgentService,
  ) {}

  private check(req: Request, signature: string | undefined, body: Record<string, string>) {
    const url = config.publicUrl + req.originalUrl;
    if (!this.twilio.validate(signature, url, body)) throw new UnauthorizedException('Bad Twilio signature');
  }

  @Post('voice')
  @HttpCode(200)
  @Header('Content-Type', 'text/xml')
  voice(@Req() req: Request, @Headers('x-twilio-signature') sig: string, @Body() body: Record<string, string>) {
    this.check(req, sig, body);
    return this.twilio.streamTwiml({ direction: 'inbound', customerPhone: body.From });
  }

  @Post('whatsapp')
  @HttpCode(200)
  @Header('Content-Type', 'text/xml')
  async whatsapp(@Req() req: Request, @Headers('x-twilio-signature') sig: string, @Body() body: Record<string, string>) {
    this.check(req, sig, body);
    const from = (body.From || '').replace(/^whatsapp:/, '');
    const text = (body.Body || '').trim();
    const r = new twilio.twiml.MessagingResponse();
    if (!text) {
      r.message('Sorry, I can only read text messages for now. Please type your question.');
      return r.toString();
    }
    try {
      r.message(await this.agent.chat(from, text));
    } catch (e) {
      this.log.error(e);
      r.message('Sorry, something went wrong. Our staff will reply soon.');
    }
    return r.toString();
  }
}
