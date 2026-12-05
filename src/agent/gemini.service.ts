import { Injectable, Logger } from '@nestjs/common';
import { GoogleGenAI } from '@google/genai';
import { config } from '../config';

@Injectable()
export class GeminiService {
  private readonly log = new Logger(GeminiService.name);
  /** Live API (voice). */
  readonly client: GoogleGenAI;
  /** generateContent (WhatsApp, summaries). */
  readonly textClient: GoogleGenAI;

  constructor() {
    const g = config.gemini;
    if (g.vertex) {
      // Credentials come from the Cloud Run service account (role roles/aiplatform.user).
      if (!g.project) this.log.warn('GOOGLE_CLOUD_PROJECT is not set — Vertex AI calls will fail');
      this.client = new GoogleGenAI({ vertexai: true, project: g.project, location: g.location });
      this.textClient = new GoogleGenAI({ vertexai: true, project: g.project, location: g.textLocation });
      this.log.log(`Using Vertex AI: live in ${g.location}, text in ${g.textLocation}`);
      return;
    }
    if (!g.apiKey) {
      this.log.warn('GEMINI_API_KEY is not set — voice and chat will fail until you add it to .env');
    }
    // The Live API is only served on v1beta; the SDK's default version returns 404.
    this.client = new GoogleGenAI({ apiKey: g.apiKey || 'missing-key', httpOptions: { apiVersion: 'v1beta' } });
    this.textClient = this.client;
  }

  get ready() {
    return config.gemini.vertex ? Boolean(config.gemini.project) : Boolean(config.gemini.apiKey);
  }
}
