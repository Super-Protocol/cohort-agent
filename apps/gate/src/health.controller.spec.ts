import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { type Harness, harness } from './__tests__/harness.js';

let current: Harness | null = null;

afterEach(async () => {
  await current?.close();
  current = null;
});

describe('gate health', () => {
  it('answers /healthz', async () => {
    current = await harness();
    const response = await request(current.app.getHttpServer()).get('/healthz').expect(200);
    expect(response.body).toEqual({ status: 'ok', component: 'gate' });
  });
});
