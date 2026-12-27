import { BadRequestException, Body, Controller, HttpCode, Inject, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { HandshakeHello, HandshakeProve } from './handshake.contract.js';
import { HandshakeService } from './handshake.service.js';

/**
 * The handshake endpoints, served unauthenticated because they are what establishes who the
 * caller is. Everything past them needs the session this hands out.
 */
@Controller('a2a/handshake')
export class HandshakeController {
  constructor(@Inject(HandshakeService) private readonly handshake: HandshakeService) {}

  @Post('hello')
  @HttpCode(200)
  async hello(@Body() body: unknown, @Res({ passthrough: true }) response: Response): Promise<unknown> {
    const result = await this.handshake.hello(parseHello(body));
    if (result.outcome !== 'CHALLENGED') {
      response.status(statusFor(result.outcome));
    }
    return result;
  }

  @Post('prove')
  @HttpCode(200)
  async prove(@Body() body: unknown, @Res({ passthrough: true }) response: Response): Promise<unknown> {
    const result = await this.handshake.prove(parseProve(body));
    if (result.outcome === 'BLOCKED' || result.outcome === 'ERROR') {
      response.status(statusFor(result.outcome));
    }
    return result;
  }
}

/** BLOCKED is a refusal to admit the caller; ERROR is this node failing to run a check. */
function statusFor(outcome: 'BLOCKED' | 'ERROR'): number {
  return outcome === 'BLOCKED' ? 403 : 502;
}

function parseHello(body: unknown): HandshakeHello {
  const value = asObject(body);
  return {
    callerHost: text(value, 'callerHost'),
    callerKeyId: text(value, 'callerKeyId'),
    callerPolicyHash: text(value, 'callerPolicyHash'),
    callerPolicySigner: text(value, 'callerPolicySigner'),
    exchangeHash: text(value, 'exchangeHash'),
  };
}

function parseProve(body: unknown): HandshakeProve {
  const value = asObject(body);
  if (!('exchangeRequest' in value)) {
    throw new BadRequestException('exchangeRequest is required');
  }
  return {
    nonce: text(value, 'nonce'),
    jws: text(value, 'jws'),
    exchangeRequest: value.exchangeRequest,
    // Forwarded as it arrived. Its shape is checked where its meaning is (the node).
    passportChain: value.passportChain,
  };
}

function asObject(body: unknown): Record<string, unknown> {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('the request body must be a JSON object');
  }
  return body as Record<string, unknown>;
}

function text(value: Record<string, unknown>, field: string): string {
  const raw = value[field];
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new BadRequestException(`${field} is required`);
  }
  return raw;
}
