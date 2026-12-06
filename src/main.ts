import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import type { IncomingMessage } from 'http';
import type { Duplex } from 'stream';
import { WebSocketServer } from 'ws';
import { AgentService } from './agent/agent.service';
import { AppModule } from './app.module';
import { handleBrowserSocket } from './channels/browser-voice';
import { handleTwilioSocket } from './channels/twilio-media';
import { TwilioService } from './channels/twilio.service';
import { config } from './config';
import { accessLog } from './http-log';
import { installProcessHandlers } from './process-handlers';
import { StoreService } from './store/store.service';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  app.useBodyParser('urlencoded', { extended: false }); // Twilio webhooks
  app.use(accessLog);
  app.enableShutdownHooks();

  const agent = app.get(AgentService);
  const twilio = app.get(TwilioService);
  const store = app.get(StoreService);

  // Two raw WebSocket endpoints share the HTTP server.
  const browserWss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
  const twilioWss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
  browserWss.on('connection', (ws) => handleBrowserSocket(ws, agent));
  twilioWss.on('connection', (ws) => handleTwilioSocket(ws, agent, twilio, store));

  const server = app.getHttpServer();
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (req.url ?? '/').split('?')[0]; // new URL() can throw on junk input
    const wss = path === '/ws/browser' ? browserWss : path === '/ws/twilio' ? twilioWss : undefined;
    if (!wss) return socket.destroy();
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  process.on('SIGTERM', () => store.flush());
  installProcessHandlers(process, store);
  await app.listen(config.port, '0.0.0.0');
  Logger.log(`VaniDesk running on http://localhost:${config.port}`, 'Bootstrap');
}

void bootstrap();
