import { BadRequestException, Body, Controller, Get, Param, Patch, Post, Put } from '@nestjs/common';
import { AgentService } from '../agent/agent.service';
import { economicsReport } from '../agent/economics';
import { toolStats } from '../agent/tool-stats';
import { GeminiService } from '../agent/gemini.service';
import { TwilioService } from '../channels/twilio.service';
import { config } from '../config';
import { StoreService } from '../store/store.service';
import { BusinessProfile } from '../store/types';

/** JSON API for the owner dashboard. */
@Controller('api')
export class ApiController {
  constructor(
    private readonly store: StoreService,
    private readonly agent: AgentService,
    private readonly gemini: GeminiService,
    private readonly twilio: TwilioService,
  ) {}

  @Get('status')
  status() {
    return {
      gemini: this.gemini.ready,
      liveModel: config.gemini.liveModel,
      textModel: config.gemini.textModel,
      twilio: this.twilio.configured,
      phoneNumber: config.twilio.phoneNumber || null,
      handoffPhone: Boolean(config.handoffPhone),
      publicUrl: config.publicUrl || null,
      activeCalls: this.agent.activeVoiceSessions,
    };
  }

  @Get('business')
  business() {
    return this.store.getBusiness();
  }

  @Put('business')
  saveBusiness(@Body() b: BusinessProfile) {
    if (!b?.name || !Array.isArray(b.services) || !Array.isArray(b.faqs) || typeof b.hours !== 'object') {
      throw new BadRequestException('name, hours, services and faqs are required');
    }
    this.store.setBusiness(b);
    return { ok: true };
  }

  @Get('bookings')
  bookings() {
    return this.store.listBookings();
  }

  @Get('conversations')
  conversations() {
    return this.store.listConversations().map(({ transcript, toolCalls, ...c }) => ({
      ...c,
      turns: transcript.filter((t) => t.role !== 'system').length,
      lastLine: transcript.filter((t) => t.role !== 'system').at(-1)?.text,
    }));
  }

  @Get('conversations/:id')
  conversation(@Param('id') id: string) {
    return this.store.getConversation(id) ?? null;
  }

  /** Per-tool monitoring: how often each tool ran, failed, and how long it took. */
  @Get('tool-stats')
  toolStats() {
    return toolStats(this.store.listConversations());
  }

  @Get('follow-ups')
  followUps() {
    return this.store.listFollowUps();
  }

  @Patch('follow-ups/:id')
  setFollowUp(@Param('id') id: string, @Body() body: { done: boolean }) {
    return this.store.setFollowUpDone(id, Boolean(body?.done));
  }

  @Get('economics')
  economics() {
    return economicsReport(this.store.listConversations());
  }

  /** Start an outbound call, e.g. an appointment reminder. */
  @Post('calls/outbound')
  async outbound(@Body() body: { to?: string; bookingId?: string; note?: string }) {
    const booking = body.bookingId ? this.store.getBooking(body.bookingId) : undefined;
    let to = body.to || (booking?.phone ? `+91${booking.phone.slice(-10)}` : '');
    if (/^\d{10}$/.test(to)) to = `+91${to}`;
    if (!/^\+\d{10,15}$/.test(to)) throw new BadRequestException('Give a phone number like +919876543210');
    return this.twilio.callOut(to, {
      purpose: booking ? 'reminder' : 'custom',
      bookingId: booking?.id,
      note: body.note,
    });
  }
}
