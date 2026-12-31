import { type ModelRelayAnswer, modelRelayRequestSchema } from '@cohort-agent/schemas';
import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Inject,
  Logger,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';

import { GuardrailsService } from '../agent/model/guardrails.service.js';
import { ModelUnavailableError } from '../agent/model/model.port.js';

/**
 * `POST /internal/model/complete` — the one address the `guardrails` sidecar may
 * call (ADR-010 §8.1).
 *
 * It exists so that the rails can ask for a completion without the sidecar being
 * able to reach the Confidential Router: the Router is reached on a channel the
 * node's own evidence check pinned, with a key out of the organization pack and
 * sampling settings the privacy officer signed, and none of those are in this
 * container's neighbour.
 *
 * Three things keep it from being a proxy:
 *
 *  - **Shape.** `modelRelayRequestSchema` is messages and nothing else. A body
 *    carrying a temperature, a model name or a token limit is refused, so a rails
 *    configuration cannot change how the model is sampled — which is a claim this
 *    application publishes (`docs/local-agent.md`).
 *  - **Time.** `GuardrailsService.relay` answers only while the node is waiting on
 *    a completion it started itself. Between completions this endpoint reaches
 *    nothing, whoever calls it.
 *  - **Place.** The node binds 127.0.0.1 and the gate answers 404 for
 *    `/internal/*`, which `console-endpoints.e2e.spec.ts` asserts against a gate
 *    that is actually serving.
 *
 * Its own controller rather than a method on `InternalController`, because
 * everything there is the gate's or the console's and this is the sidecar's: one
 * caller, one route, one document.
 */
@Controller('internal/model')
export class ModelRelayController {
  readonly #logger = new Logger(ModelRelayController.name);

  constructor(@Inject(GuardrailsService) private readonly guardrails: GuardrailsService) {}

  @Post('complete')
  @HttpCode(HttpStatus.OK)
  async complete(@Body() body: unknown): Promise<ModelRelayAnswer> {
    const parsed = modelRelayRequestSchema.safeParse(body);
    if (!parsed.success) {
      // The paths and nothing from the values: a message content here is a prompt,
      // and a prompt in this application is note text.
      throw new BadRequestException({
        error: 'the relay accepts messages and nothing else',
        fields: parsed.error.issues.map((issue) => issue.path.join('.') || '<root>'),
      });
    }
    try {
      return { text: await this.guardrails.relay(parsed.data.messages) };
    } catch (cause) {
      if (cause instanceof ModelUnavailableError) {
        // 503 rather than 400: the sidecar asked correctly and the node could not
        // answer — either because no completion is in flight or because the
        // endpoint could not be reached. Its provider turns a non-200 into an
        // error of the model step, which is what both of those are.
        this.#logger.warn(`the relay refused a call: ${cause.message}`);
        throw new ServiceUnavailableException({ error: 'the relay has no completion in flight to answer for' });
      }
      throw cause;
    }
  }
}
