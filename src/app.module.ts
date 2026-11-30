import { Module } from '@nestjs/common';
import { ServeStaticModule } from '@nestjs/serve-static';
import { join } from 'path';
import { AgentService } from './agent/agent.service';
import { GeminiService } from './agent/gemini.service';
import { SummaryService } from './agent/summary.service';
import { ApiController } from './api/api.controller';
import { TwilioController } from './channels/twilio.controller';
import { TwilioService } from './channels/twilio.service';
import { StoreService } from './store/store.service';

@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: join(__dirname, '..', 'public'),
      exclude: ['/api/{*path}', '/twilio/{*path}'],
    }),
  ],
  controllers: [ApiController, TwilioController],
  providers: [StoreService, GeminiService, SummaryService, AgentService, TwilioService],
})
export class AppModule {}
