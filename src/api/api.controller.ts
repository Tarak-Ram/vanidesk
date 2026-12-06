import {
  BadRequestException,
  Body,
  CanActivate,
  Controller,
  ExecutionContext,
  Get,
  Header,
  Injectable,
  Param,
  Patch,
  Post,
  Put,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import { AgentService } from '../agent/agent.service';
import { economicsReport } from '../agent/economics';
import { insights } from '../agent/insights';
import { renderMetrics } from '../agent/prometheus';
import { toolStats } from '../agent/tool-stats';
import { GeminiService } from '../agent/gemini.service';
import { TwilioService } from '../channels/twilio.service';
import { config } from '../config';
import { metrics } from '../metrics';
import { StoreService } from '../store/store.service';
import { BusinessProfile } from '../store/types';

/** Reads stay open for the demo, except full transcripts; those and every write need the owner PIN. */
@Injectable()
class WritePinGuard implements CanActivate {
  canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest();
    // Match on the handler, not the URL: routes also match other letter cases and a trailing slash.
    if (req.method === 'GET' && ctx.getHandler() !== ApiController.prototype.conversation) return true;
    const ok = config.demoPin ? req.headers['x-demo-pin'] === config.demoPin : process.env.NODE_ENV !== 'production';
    if (!ok) throw new UnauthorizedException('Owner PIN needed');
    return true;
  }
}

const PHONE = /\+\d{10,15}|(?<![\w-])[6-9]\d{4}[ -]?\d{5}(?![\w-])/g;

/** Hides all but the last 4 digits of any phone number in a response. */
function mask<T>(data: T): T {
  const hide = (s: string) => '••••••' + s.slice(-4);
  return JSON.parse(
    JSON.stringify(data ?? null, (k, v) => {
      // Phone fields are masked whatever their format; free text by pattern.
      if ((k === 'phone' || k === 'customerPhone') && v) return hide(String(v));
      return typeof v === 'string' ? v.replace(PHONE, hide) : v;
    }),
  );
}

/** JSON API for the owner dashboard. */
@Controller('api')
@UseGuards(WritePinGuard)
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
      vertex: config.gemini.vertex,
      liveModel: config.gemini.liveModel,
      textModel: config.gemini.textModel,
      twilio: this.twilio.configured,
      phoneNumber: config.twilio.phoneNumber || null,
      handoffPhone: Boolean(config.handoffPhone),
      publicUrl: config.publicUrl || null,
      activeCalls: this.agent.activeVoiceSessions,
      failures: metrics.snapshot(),
    };
  }

  /** Prometheus text format: uptime, calls, failures, HTTP counts and reply times. */
  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  prometheus() {
    return renderMetrics({
      activeCalls: this.agent.activeVoiceSessions,
      conversations: this.store.listConversations(),
      uptimeSec: Math.round(process.uptime()),
    });
  }

  /** For uptime checks. 503 when Gemini is not set up or the data file cannot be written. */
  @Get('health')
  health() {
    const checks = { gemini: this.gemini.ready, store: this.store.writable() };
    const body = { ok: checks.gemini && checks.store, ...checks, uptimeSec: Math.round(process.uptime()) };
    if (!body.ok) throw new ServiceUnavailableException(body);
    return body;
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
    const kb = b.knowledge;
    const entryOk = (e: any) => typeof e?.title === 'string' && typeof e?.text === 'string' && e.text.length <= 2000;
    if (kb !== undefined && !(Array.isArray(kb) && kb.length <= 30 && kb.every(entryOk))) {
      throw new BadRequestException('knowledge: at most 30 entries, each with a title and up to 2000 characters of text');
    }
    this.store.setBusiness(b);
    return { ok: true };
  }

  @Get('bookings')
  bookings() {
    return mask(this.store.listBookings());
  }

  @Get('conversations')
  conversations() {
    return mask(
      this.store.listConversations().map(({ transcript, toolCalls, ...c }) => ({
        ...c,
        turns: transcript.filter((t) => t.role !== 'system').length,
        lastLine: transcript.filter((t) => t.role !== 'system').at(-1)?.text,
      })),
    );
  }

  @Get('conversations/:id')
  conversation(@Param('id') id: string) {
    return mask(this.store.getConversation(id) ?? null);
  }

  /** Per-tool monitoring: how often each tool ran, failed, and how long it took. */
  @Get('tool-stats')
  toolStats() {
    return toolStats(this.store.listConversations());
  }

  @Get('follow-ups')
  followUps() {
    return mask(this.store.listFollowUps());
  }

  @Patch('follow-ups/:id')
  setFollowUp(@Param('id') id: string, @Body() body: { done: boolean }) {
    return mask(this.store.setFollowUpDone(id, Boolean(body?.done)));
  }

  @Get('economics')
  economics() {
    return economicsReport(this.store.listConversations());
  }

  /** Recurring themes. Counts only, so it is open like the economics report. */
  @Get('insights')
  insights() {
    return insights(this.store.listConversations(), this.store.listFollowUps());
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
