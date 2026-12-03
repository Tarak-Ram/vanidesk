import { Injectable, Logger } from '@nestjs/common';
import { GoogleGenAI } from '@google/genai';
import { config } from '../config';

@Injectable()
export class GeminiService {
  private readonly log = new Logger(GeminiService.name);
  readonly client: GoogleGenAI;

  constructor() {
    if (!config.gemini.apiKey) {
      this.log.warn('GEMINI_API_KEY is not set — voice and chat will fail until you add it to .env');
    }
    // The Live API is only served on v1beta; the SDK's default version returns 404.
    this.client = new GoogleGenAI({ apiKey: config.gemini.apiKey || 'missing-key', httpOptions: { apiVersion: 'v1beta' } });
  }

  get ready() {
    return Boolean(config.gemini.apiKey);
  }
}
