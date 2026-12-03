import Anthropic, { type ClientOptions } from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { Config } from '../config';
import { TRANSLATION_SYSTEM_PROMPT, TranslationOutput, buildTranslationUserMessage, toResult } from './prompt';
import type { TranslateInput, TranslateResult, Translator } from './types';

export class ClaudeTranslator implements Translator {
  readonly name: string;
  private client: Anthropic;

  constructor(
    private config: Config,
    clientOptions: ClientOptions = {},
  ) {
    this.client = new Anthropic({ apiKey: config.ANTHROPIC_API_KEY, timeout: 20_000, maxRetries: 1, ...clientOptions });
    this.name = `anthropic:${config.ANTHROPIC_MODEL}`;
  }

  async translate(input: TranslateInput): Promise<TranslateResult> {
    return toResult(await this.complete(buildTranslationUserMessage(input)), input);
  }

  private async complete(userMessage: string): Promise<TranslationOutput> {
    const response = await this.client.beta.messages.parse({
      model: this.config.ANTHROPIC_MODEL,
      max_tokens: 4000,
      // Server-side fallback: if the model declines (rare false positives on ordinary
      // speech), the API retries on a fallback model within the same call.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: {
        effort: this.config.ANTHROPIC_EFFORT,
        format: betaZodOutputFormat(TranslationOutput),
      },
      system: TRANSLATION_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: userMessage }],
    });
    if (response.stop_reason === 'refusal') {
      throw new Error(`Translation declined (${response.stop_details?.category ?? 'unspecified'})`);
    }
    if (response.stop_reason === 'max_tokens' || !response.parsed_output) {
      throw new Error(`Translation response was incomplete (stop_reason=${response.stop_reason})`);
    }
    return response.parsed_output;
  }
}
