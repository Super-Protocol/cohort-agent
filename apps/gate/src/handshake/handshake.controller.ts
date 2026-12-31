import { sessionIdSchema } from '@cohort-agent/schemas';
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
    // Optional, so a hello without it parses: a caller running no session of its
    // own is the normal case and was the only case before ADR-010 §5.1. Held to
    // the shape here rather than trusted — it becomes a directory name on the
    // responder, and `requesterSessionIdOf` refuses anything else.
    ...requesterSessionIdOf(value),
  };
}

/**
 * The caller's session id, where it sent one this gate will carry.
 *
 * A value that is not `s-<ULID>` is **dropped rather than refused**, and the
 * choice is deliberate: the field is a filing hint outside the proof's binding
 * (see {@link HandshakeHello.requesterSessionId}), so a caller that sends
 * nonsense gets the behaviour of a caller that sent nothing — admitted, filed
 * under this node's own session — instead of a handshake refused over something
 * no decision depends on. A refusal here would also be a way for a caller to tell
 * a `0.2.0` responder from a `0.1.8` one by sending a bad id, which is a
 * fingerprint nobody needs to hand out.
 */
function requesterSessionIdOf(value: Record<string, unknown>): { requesterSessionId?: string } {
  const raw = value.requesterSessionId;
  if (typeof raw !== 'string') return {};
  return sessionIdSchema.safeParse(raw).success ? { requesterSessionId: raw } : {};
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
