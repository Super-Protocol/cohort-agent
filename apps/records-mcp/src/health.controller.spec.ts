import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CLINIC_DATASET, LAB_A_DATASET } from './__tests__/paths.js';
import { AppModule } from './app.module.js';
import { RECORDS_CONFIG, type RecordsConfig } from './config.js';

/**
 * The container the chart runs beside `gate` and `node` has to stay up and say
 * which component it is: a records-mcp that exits leaves a Pod restarting
 * forever and a node pair that never becomes ready (SUP-1269).
 *
 * It also names the dataset it loaded, which is what makes the probe an answer to "is this
 * deployment the one with the records" and not only to "is the process alive" (SUP-1248).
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

  it('answers /healthz in a deployment with no dataset pointer', async () => {
    const response = await request(app.getHttpServer()).get('/healthz').expect(200);
    // Inert, not absent: Pharma and the laboratories run this same image with no pointer, and the
    // answer says so rather than looking like a server that failed to start (SUP-1248).
    expect(response.body).toEqual({ status: 'ok', component: 'records-mcp', dataset: null, notes: 0 });
  });

  it('stays inert where the pointer names a dataset of identifiers rather than notes', async () => {
    // A laboratory's pack points at its assay set, which the PSI party reads and this server does
    // not serve. Inert, as with no pointer at all — the image is the same in all five
    // organizations (SUP-1248).
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(RECORDS_CONFIG)
      .useValue({ datasetDirectory: LAB_A_DATASET, dataRoot: null, host: '127.0.0.1', port: 0 } satisfies RecordsConfig)
      .compile();
    const lab = moduleRef.createNestApplication();
    await lab.init();
    try {
      const response = await request(lab.getHttpServer()).get('/healthz').expect(200);
      expect(response.body).toEqual({ status: 'ok', component: 'records-mcp', dataset: null, notes: 0 });
    } finally {
      await lab.close();
    }
  });

  it('names the dataset it serves where the pack points at one', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(RECORDS_CONFIG)
      .useValue({
        datasetDirectory: CLINIC_DATASET,
        dataRoot: null,
        host: '127.0.0.1',
        port: 0,
      } satisfies RecordsConfig)
      .compile();
    const withDataset = moduleRef.createNestApplication();
    await withDataset.init();
    try {
      const response = await request(withDataset.getHttpServer()).get('/healthz').expect(200);
      expect(response.body).toEqual({
        status: 'ok',
        component: 'records-mcp',
        dataset: 'clinic-records',
        notes: 120,
      });
    } finally {
      await withDataset.close();
    }
  });
});
