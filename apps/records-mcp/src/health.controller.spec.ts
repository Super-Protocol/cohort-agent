import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AppModule } from './app.module.js';

/**
 * The container the chart runs beside `gate` and `node` has to stay up and say
 * which component it is: a records-mcp that exits leaves a Pod restarting
 * forever and a node pair that never becomes ready (SUP-1269).
 */
describe('records-mcp health', () => {
  let app: Awaited<ReturnType<typeof createApp>>;

  const createApp = async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const created = moduleRef.createNestApplication();
    await created.init();
    return created;
  };

  beforeAll(async () => {
    app = await createApp();
  });

  afterAll(async () => {
    await app?.close();
  });

  it('answers /healthz', async () => {
    const response = await request(app.getHttpServer()).get('/healthz').expect(200);
    expect(response.body).toEqual({ status: 'ok', component: 'records-mcp' });
  });
});
