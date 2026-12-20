import { describe, expect, it } from 'vitest';
import { Catalog, parseListModelsBody } from '../src/gateway/catalog';
import { AccountCookieJar, BrowserUserAgent, CookieImport, computeSapisidAuthorization, Playground, SessionMaterial } from '../src/gateway/auth';
import { UPSTREAM_503_COOLDOWN_MS, UpstreamFailure } from '../src/gateway/errors';
import { RequestConversion, ThoughtSignatures } from '../src/gateway/requestConversion';
import { ResponseConversion } from '../src/gateway/responseConversion';
import { cleanToolSchema } from '../src/gateway/toolSchema';
import { WaaCookieBridge, WaaFailure, WaaNetworkClient, WaaProtocol } from '../src/gateway/waaProtocol';
import { CookieKeepAliveManager } from '../src/gateway/cookieKeepAlive';
import { WireDecoder } from '../src/gateway/wireDecoder';
import { WireEncoder } from '../src/gateway/wireEncoder';

describe('Catalog & Thinking Levels', () => {
  it('resolves pg- prefix and thinking suffixes', () => {
    const catalog = Catalog.merge([]);
    const spec = catalog.resolve('pg-gemini-4-neon-xhigh');
    expect(spec).not.toBeNull();
    expect(spec!.model.name).toBe('gemini-4-neon');
    expect(spec!.thinking).toBe('XHIGH');

    const invalid = catalog.resolve('pg-gemini-4-carbon-xhigh');
    expect(invalid).toBeNull();

    const helium = catalog.resolve('pg-gemini-helium-xhigh');
    expect(helium).not.toBeNull();
    expect(helium!.model.name).toBe('gemini-helium');
    expect(helium!.thinking).toBe('XHIGH');

    const heliumAlias = catalog.resolve('pg-gemini-4-helium-minimal');
    expect(heliumAlias).not.toBeNull();
    expect(heliumAlias!.model.name).toBe('gemini-helium');
    expect(heliumAlias!.thinking).toBe('MINIMAL');
  });

  it('gives gemini-helium identical quota caps to gemini-4-hydrogen across all tiers', async () => {
    const { builtInQuotaCap } = await import('../src/gateway/stores');
    for (const tier of ['FREE', 'PRO', 'ULTRA'] as const) {
      expect(builtInQuotaCap('gemini-helium', tier)).toEqual(builtInQuotaCap('gemini-4-hydrogen', tier));
      expect(builtInQuotaCap('pg-gemini-4-helium', tier)).toEqual(builtInQuotaCap('gemini-4-hydrogen', tier));
    }
    expect(builtInQuotaCap('gemini-helium', 'FREE')).toEqual({ maxRequests: 50, maxTokens: 10_000_000 });
    expect(builtInQuotaCap('gemini-helium', 'PRO')).toEqual({ maxRequests: 100, maxTokens: 25_000_000 });
    expect(builtInQuotaCap('gemini-helium', 'ULTRA')).toEqual({ maxRequests: 150, maxTokens: 35_000_000 });
  });

  it('parses ListModels protobuf json array', () => {
    const row = new Array(92).fill(null);
    row[0] = 'models/gemini-4-neon';
    row[3] = 'Gemini 4 Neon';
    row[5] = 1048576;
    row[6] = 65536;
    row[7] = ['generateContent'];
    row[64] = [1, 52, 91];
    row[71] = [null, null, null, null, null, null, [1, 2, 3, 4, 5]];
    row[82] = [3];
    row[85] = 1048576;
    const models = parseListModelsBody(`)]}'\n[${JSON.stringify([row])}]`);
    expect(models).toHaveLength(1);
    expect(models[0].name).toBe('gemini-4-neon');
    expect(models[0].minimumTier).toBe('PRO');
    expect(models[0].thinkingLevels).toEqual(['MINIMAL', 'LOW', 'MEDIUM', 'HIGH', 'XHIGH']);
  });
});

describe('CookieImport & SAPISIDHASH', () => {
  it('parses JSON cookie array and computes SAPISIDHASH', () => {
    const raw = JSON.stringify([
      { name: 'SAPISID', value: 'test-sapisid', domain: '.google.com', path: '/', secure: true },
      { name: '__Secure-1PAPISID', value: 'test-1p', domain: '.google.com', path: '/', secure: true },
    ]);
    const seeds = CookieImport.parse(raw);
    expect(seeds).toHaveLength(2);

    const auth = computeSapisidAuthorization(
      seeds.map((s) => [s.name, s.content]),
      1_700_000_000,
    );
    expect(auth).toContain('SAPISIDHASH 1700000000_');
    expect(auth).toContain('SAPISID1PHASH 1700000000_');
    expect(auth).toContain('SAPISID3PHASH 1700000000_');

    const mat = new SessionMaterial('SAPISID=test-sapisid', '', 0, 'Chrome/136', 'AIzaTest');
    const headers = mat.headers('PRO', true);
    expect(headers['x-aistudio-g1-tier']).toBe('TIER1');
    expect(headers['x-goog-api-key']).toBe('AIzaTest');
  });

  it('rejects cookies without SAPISID', () => {
    expect(() => CookieImport.parse('FOO=bar')).toThrow();
  });

  it('normalizes bare google.com JSON domain so upstream receives imported cookies', () => {
    const raw = JSON.stringify([
      { name: 'SAPISID', value: 'sec-sapisid', domain: 'google.com', path: '/' },
      { name: '__Secure-1PSID', value: 'sec-1psid', domain: 'google.com', path: '/', httpOnly: true },
      { name: 'OSID', value: 'sec-osid', domain: 'aistudio.google.com', hostOnly: true, path: '/' },
    ]);
    const seeds = CookieImport.parse(raw);
    const up = AccountCookieJar.header(seeds, Playground.UPSTREAM);
    expect(up).toContain('SAPISID=sec-sapisid');
    expect(up).toContain('__Secure-1PSID=sec-1psid');
    expect(up).not.toContain('OSID=');

    const diag = CookieImport.describeDiagnostics(CookieImport.parseHeader(up), seeds.length, 0);
    expect(diag.missingHttpOnly).toBe(false);
    expect(diag.summary).not.toContain('sec-sapisid');
    expect(diag.summary).not.toContain('sec-1psid');
  });

  it('parses multi-line cookies and Chrome DevTools TSV and flags missing HttpOnly', () => {
    const multi = 'SAPISID=abc\nSID=def';
    const seeds = CookieImport.parse(multi);
    expect(seeds).toHaveLength(2);
    const diag = CookieImport.describeDiagnostics(seeds, seeds.length, 0);
    expect(diag.missingHttpOnly).toBe(true);

    const tsv = [
      'SAPISID\tval1\t.google.com\t/\tSession\t20\t\t✓',
      '__Secure-1PSID\tval2\t.google.com\t/\t2028-01-01T00:00:00.000Z\t40\t✓\t✓',
    ].join('\n');
    const tsvSeeds = CookieImport.parse(tsv);
    expect(tsvSeeds).toHaveLength(2);
    expect(CookieImport.describeDiagnostics(tsvSeeds, 2, 0).missingHttpOnly).toBe(false);
  });

  it('strips Electron and app tokens from BrowserUserAgent', () => {
    const raw =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) gg-gateway-desktop/1.0.0 Chrome/134.0.6998.205 Electron/35.7.5 Safari/537.36';
    const ua = BrowserUserAgent.normalize(raw);
    expect(ua).toBe(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.6998.205 Safari/537.36',
    );
    expect(ua).not.toContain('gg-gateway-desktop');
    expect(ua).not.toContain('Electron');
  });
});

describe('ToolSchema, WireEncoder & WireDecoder', () => {
  it('cleans $ref and nullable union types', () => {
    const cleaned = cleanToolSchema({
      type: 'object',
      $defs: {
        Item: { type: ['string', 'null'], description: 'an item' },
      },
      properties: {
        a: { $ref: '#/$defs/Item' },
      },
      required: ['a', 'nonexistent'],
    });
    expect(cleaned.required).toEqual(['a']);
    expect(cleaned.properties.a.type).toBe('STRING');
    expect(cleaned.properties.a.nullable).toBe(true);
  });

  it('converts OpenAI request to MakerSuite wire format and computes digest', () => {
    const catalog = Catalog.merge([]);
    const spec = catalog.resolve('pg-gemini-4-neon-high')!;
    const signatures = new ThoughtSignatures();
    const gemini = RequestConversion.toGemini(
      'OPENAI',
      {
        model: 'pg-gemini-4-neon-high',
        messages: [
          { role: 'system', content: 'You are helpful.' },
          { role: 'user', content: 'Hello world' },
        ],
        temperature: 0.7,
      },
      spec,
      signatures,
    );
    const wire = WireEncoder.encode(gemini, spec.model.name);
    expect(wire[0]).toBe('models/gemini-4-neon');
    expect(WireEncoder.promptSample(wire)).toBe('Hello world');
    expect(WireEncoder.digest(wire)).toHaveLength(64);
  });

  it('decodes streaming MakerSuite wire frames into OpenAI completion', async () => {
    const catalog = Catalog.merge([]);
    const spec = catalog.resolve('pg-gemini-3.8-flash')!;
    const conv = new ResponseConversion('OPENAI', spec, false, true, false, false, new ThoughtSignatures());
    const decoder = new WireDecoder();

    const frame1 = [[[[[[null, 'Hello ']], 'model'], null]], null, null, null, [null, 0], null, null, 'resp_1'];
    const frame2 = [[[[[[null, 'world!']], 'model'], 1]], null, [10, 5, 15], null, [null, 0], null, null, 'resp_1'];
    const payload = `)]}'\n[[${JSON.stringify(frame1)},${JSON.stringify(frame2)}]]`;

    async function* stream() {
      yield Buffer.from(payload.slice(0, 20), 'utf8');
      yield Buffer.from(payload.slice(20), 'utf8');
    }

    await decoder.consume(stream(), async (chunk) => {
      await conv.accept(chunk, () => {});
    });

    const resp = conv.clientResponse()!;
    expect(resp.choices[0].message.content).toBe('Hello world!');
    expect(resp.choices[0].finish_reason).toBe('stop');
    expect(resp.usage.total_tokens).toBe(15);
  });
});

describe('WaaProtocol & UpstreamFailure', () => {
  it('decodes shifted base64 WAA challenge', () => {
    const inner = JSON.stringify(['msg1', 'console.log(1)', '', 'hash123', 'prog123', 'WaaGlobal', null, '']);
    const rawBytes = Buffer.from(inner, 'utf8');
    const unshifted = Buffer.alloc(rawBytes.length);
    for (let i = 0; i < rawBytes.length; i++) {
      unshifted[i] = (rawBytes[i] - 97 + 256) & 0xff;
    }
    const rawResp = `)]}'\n[null, ${JSON.stringify(unshifted.toString('base64'))}]`;
    const challenge = WaaProtocol.parseChallenge(rawResp);
    expect(challenge.messageId).toBe('msg1');
    expect(challenge.interpreterHash).toBe('hash123');
    expect(challenge.globalName).toBe('WaaGlobal');
  });

  it('classifies region unsupported error', () => {
    const fail = new UpstreamFailure(403, JSON.stringify({ error: { message: 'User location is not supported for the API use.' } }));
    expect(fail.kind).toBe('REGION');
  });

  it('parses top-level RPC SESSION_COOKIE_INVALID error cleanly', () => {
    const body = JSON.stringify([
      16,
      'Request had invalid authentication credentials.',
      [['type.googleapis.com/google.rpc.ErrorInfo', ['SESSION_COOKIE_INVALID', 'googleapis.com', [['cookie', 'UNKNOWN']]]]],
    ]);
    const fail = new UpstreamFailure(401, body);
    expect(fail.kind).toBe('AUTH');
    expect(fail.rpcStatus).toBe('UNAUTHENTICATED');
    expect(fail.message).toContain('SESSION_COOKIE_INVALID (cookie=UNKNOWN)');
  });
});

describe('LocalGateway HTTP POST lifecycle', () => {
  it('does not falsely abort POST requests with HTTP 499 after body is read', async () => {
    const { LocalGateway } = await import('../src/gateway/localGateway');
    const { PlaygroundClient } = await import('../src/gateway/playgroundClient');
    const {
      defaultGatewayConfig,
      GatewayState,
      InvocationStore,
      ModelQuotaStore,
      RawTrafficStore,
      RuntimeLogStore,
    } = await import('../src/gateway/stores');

    const port = 28080 + Math.floor(Math.random() * 10000);
    const cfg = { ...defaultGatewayConfig(), port, ipv6Loopback: false, apiKey: 'test-key-123' };
    const state = new GatewayState({ config: cfg, accounts: [], regionPause: null }, () => {});
    const logs = new RuntimeLogStore();
    const invocations = new InvocationStore();
    const captures = new RawTrafficStore();
    const quotas = new ModelQuotaStore();
    const dummySigner = {
      isEditing: () => false,
      supportsAccount: () => true,
      material: async () => {
        throw new Error('no accounts');
      },
      sign: async () => {
        throw new Error('no accounts');
      },
      acceptCookies: async () => {},
    };
    const upstream = new PlaygroundClient(state, dummySigner, logs, captures, quotas);
    const gateway = new LocalGateway(state, upstream, invocations, logs, captures);

    await gateway.start();
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer test-key-123',
        },
        body: JSON.stringify({
          model: 'pg-gemini-4-neon',
          stream: true,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      });
      // Should return 401 ("请先添加并登录 Google 账号"), NOT 499 Client disconnected
      expect(resp.status).toBe(401);
      const records = invocations.list();
      expect(records[0].httpStatus).toBe(401);
      expect(records[0].error).not.toBe('Client disconnected');
    } finally {
      await gateway.stop();
    }
  });

  it('counts failed account calls in ModelQuotaStore', async () => {
    const { PlaygroundClient } = await import('../src/gateway/playgroundClient');
    const {
      defaultGatewayConfig,
      GatewayState,
      ModelQuotaStore,
      RawTrafficStore,
      RuntimeLogStore,
    } = await import('../src/gateway/stores');

    const acc = {
      id: 'acc-1',
      label: '账号 1',
      profileId: 'acc-1',
      enabled: true,
      signedIn: true,
      email: 'a@example.com',
      authUser: 0,
      tier: 'PRO' as const,
      revision: 'rev-1',
      verification: null,
      loginRequired: false,
      successes: 0,
      failures: 0,
      cooldowns: {},
      cooldownClearedAt: 0,
      models: null,
      storedCookies: [],
    };
    const state = new GatewayState({ config: defaultGatewayConfig(), accounts: [acc], regionPause: null }, () => {});
    const logs = new RuntimeLogStore();
    const captures = new RawTrafficStore();
    const quotas = new ModelQuotaStore();
    const failingSigner = {
      isEditing: () => false,
      supportsAccount: () => true,
      material: async () => new SessionMaterial('SAPISID=abc', '', 0, 'Chrome/136', 'AIzaTest'),
      sign: async () => {
        throw new Error('upstream failure');
      },
      acceptCookies: async () => {},
    };
    const client = new PlaygroundClient(state, failingSigner, logs, captures, quotas);
    client.enable();

    const catalog = client.catalog();
    const spec = catalog.resolve('pg-gemini-4-neon')!;
    const wire = WireEncoder.encode({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }, spec.model.name);

    await expect(
      client.generate(
        spec,
        wire,
        catalog,
        {
          record: {} as any,
          onUpdate: () => {},
          onSigned: () => {},
          onChunkObserved: () => {},
          onContinued: () => {},
          onRetry: () => {},
        },
        undefined,
        () => {},
      ),
    ).rejects.toThrow();

    const summary = quotas.summaries([acc], catalog).find((s) => s.upstreamModel === 'gemini-4-neon')!;
    expect(summary.totalCalls).toBe(1);
    expect(summary.totalRemainingRequests).toBe(49);
    expect(summary.totalCapRequests).toBe(50);
  });

  it('persists invocations across restarts, recovers stale ACTIVE records, and supports single delete', async () => {
    const { InvocationStore } = await import('../src/gateway/stores');
    let savedDisk: any[] = [];
    const store1 = new InvocationStore([], (records) => {
      savedDisk = JSON.parse(JSON.stringify(records));
    });

    store1.upsert({
      id: 'inv-1',
      startedAt: 1700000000000,
      durationMs: 120,
      path: '/v1/chat/completions',
      protocol: 'OPENAI',
      model: 'pg-gemini-3.8-flash',
      upstreamModel: 'gemini-3.8-flash',
      delivery: 'SSE',
      stream: true,
      status: 'SUCCESS',
      httpStatus: 200,
      accountLabel: '账号 1',
      tier: 'PRO',
      imageInput: false,
      groundingSources: 0,
      totalTokens: 42,
      continuationRounds: 1,
      retries: 0,
    });
    store1.upsert({
      id: 'inv-2',
      startedAt: 1700000005000,
      durationMs: 0,
      path: '/v1/chat/completions',
      protocol: 'OPENAI',
      model: 'pg-gemini-4-neon',
      upstreamModel: 'gemini-4-neon',
      delivery: 'SSE',
      stream: true,
      status: 'ACTIVE',
      httpStatus: 200,
      accountLabel: '账号 2',
      tier: 'PRO',
      imageInput: false,
      groundingSources: 0,
      continuationRounds: 1,
      retries: 0,
    });
    store1.flush();
    expect(savedDisk).toHaveLength(2);

    // Simulate restart from persisted disk state
    const store2 = new InvocationStore(savedDisk, (records) => {
      savedDisk = JSON.parse(JSON.stringify(records));
    });
    const loaded = store2.list();
    expect(loaded).toHaveLength(2);
    expect(loaded[0].id).toBe('inv-2');
    expect(loaded[0].status).toBe('CANCELLED');
    expect(loaded[0].httpStatus).toBe(499);

    // Delete single record
    expect(store2.delete('inv-2')).toBe(true);
    expect(store2.list()).toHaveLength(1);
    expect(savedDisk).toHaveLength(1);
    expect(savedDisk[0].id).toBe('inv-1');
  });

  it('persists new custom appearances and computes accurate 0/0 vs baseline preview quotas', async () => {
    const { ModelQuotaStore, normalizeGatewayConfig } = await import('../src/gateway/stores');
    const { Catalog } = await import('../src/gateway/catalog');

    expect(normalizeGatewayConfig({ appearance: 'MIKU' }).appearance).toBe('MIKU');
    expect(normalizeGatewayConfig({ appearance: 'WATERCOLOR' }).appearance).toBe('WATERCOLOR');
    expect(normalizeGatewayConfig({ appearance: 'PHANTOM_BLADE' }).appearance).toBe('PHANTOM_BLADE');
    expect(normalizeGatewayConfig({ appearance: 'UNKNOWN_THEME' as any }).appearance).toBe('SYSTEM');

    const quotas = new ModelQuotaStore();
    const previewModels = [
      'gemini-4-carbon',
      'gemini-4-argon',
      'gemini-4-neon',
      'gemini-helium',
      'gemini-4-hydrogen',
      'gemini-3.8-flash',
      'gemini-3.6-flash',
    ];

    // No logged-in accounts: all models report 0/0 quota and sort 4C -> 4A -> 4N -> 4He -> 4H -> 3.8F -> 3.6F first
    const emptyCatalog = Catalog.merge([]);
    expect(emptyCatalog.entries.slice(0, 7).map((e) => e.model.name)).toEqual(previewModels);
    const noAccSummaries = quotas.summaries([], emptyCatalog);
    expect(noAccSummaries.slice(0, 7).map((s) => s.upstreamModel)).toEqual(previewModels);
    for (const m of previewModels) {
      const s = noAccSummaries.find((x) => x.upstreamModel === m)!;
      expect(s).toBeDefined();
      expect(s.totalCapRequests).toBe(0);
      expect(s.totalRemainingRequests).toBe(0);
      expect(s.totalCapTokens).toBe(0);
      expect(s.totalRemainingTokens).toBe(0);
    }

    // Active FREE account whose ListModels only returned flash models: 4C is still present and reports 0/0
    const freeAcc = {
      id: 'free-1',
      label: '免费号',
      profileId: 'free-1',
      enabled: true,
      signedIn: true,
      email: 'free@example.com',
      authUser: 0,
      tier: 'FREE' as const,
      revision: 'r1',
      verification: null,
      loginRequired: false,
      successes: 0,
      failures: 0,
      cooldowns: {},
      cooldownClearedAt: 0,
      models: [
        {
          name: 'gemini-3.8-flash',
          displayName: 'Gemini 3.8 Flash',
          description: '',
          inputTokenLimit: 1000000,
          outputTokenLimit: 65536,
          thinkingLevels: [],
        },
      ],
      storedCookies: [],
    };
    const freeCatalog = Catalog.merge([freeAcc]);
    const freeSummaries = quotas.summaries([freeAcc], freeCatalog);
    expect(freeSummaries.slice(0, 7).map((s) => s.upstreamModel)).toEqual(previewModels);
    for (const m of previewModels) {
      expect(freeSummaries.some((s) => s.upstreamModel === m)).toBe(true);
    }
    const free4C = freeSummaries.find((s) => s.upstreamModel === 'gemini-4-carbon')!;
    expect(free4C.eligibleAccounts).toBe(0);
    expect(free4C.totalCapRequests).toBe(0);
    expect(free4C.totalRemainingRequests).toBe(0);
    const free38F = freeSummaries.find((s) => s.upstreamModel === 'gemini-3.8-flash')!;
    expect(free38F.totalCapRequests).toBe(50);
    expect(free38F.totalRemainingRequests).toBe(50);
  });

  it('matches the latest Playground daily quota table across all tiers and marks gemini-4-argon unavailable', async () => {
    const { builtInQuotaCap, ModelQuotaStore } = await import('../src/gateway/stores');
    const { builtInTierAllows, Catalog } = await import('../src/gateway/catalog');

    const expected: Record<string, { FREE: [number, number]; PRO: [number, number]; ULTRA: [number, number] }> = {
      'gemini-4-argon': { FREE: [0, 0], PRO: [0, 0], ULTRA: [0, 0] },
      'gemini-4-carbon': { FREE: [0, 0], PRO: [0, 0], ULTRA: [150, 20_000_000] },
      'gemini-4-neon': { FREE: [0, 0], PRO: [50, 15_000_000], ULTRA: [100, 20_000_000] },
      'gemini-helium': { FREE: [50, 10_000_000], PRO: [100, 25_000_000], ULTRA: [150, 35_000_000] },
      'gemini-4-hydrogen': { FREE: [50, 10_000_000], PRO: [100, 25_000_000], ULTRA: [150, 35_000_000] },
      'gemini-3.1-pro-preview': { FREE: [0, 0], PRO: [50, 13_000_000], ULTRA: [100, 16_000_000] },
      'gemini-3.8-flash': { FREE: [50, 5_000_000], PRO: [100, 25_000_000], ULTRA: [150, 30_000_000] },
      'gemini-3.6-flash': { FREE: [50, 5_000_000], PRO: [100, 25_000_000], ULTRA: [150, 30_000_000] },
      'gemini-3-flash-preview': { FREE: [50, 5_000_000], PRO: [100, 11_000_000], ULTRA: [150, 15_000_000] },
      'gemini-3.5-flash-lite': { FREE: [100, 11_000_000], PRO: [100, 25_000_000], ULTRA: [150, 30_000_000] },
      'gemini-3.1-flash-lite': { FREE: [100, 5_000_000], PRO: [100, 11_000_000], ULTRA: [150, 15_000_000] },
    };

    for (const [model, tiers] of Object.entries(expected)) {
      for (const tier of ['FREE', 'PRO', 'ULTRA'] as const) {
        const cap = builtInQuotaCap(model, tier);
        expect([cap.maxRequests, cap.maxTokens], `${model} ${tier}`).toEqual(tiers[tier]);
      }
    }

    expect(builtInTierAllows('gemini-4-argon', 'FREE')).toBe(false);
    expect(builtInTierAllows('gemini-4-argon', 'PRO')).toBe(false);
    expect(builtInTierAllows('gemini-4-argon', 'ULTRA')).toBe(false);
    expect(builtInTierAllows('gemini-4-carbon', 'PRO')).toBe(false);
    expect(builtInTierAllows('gemini-4-carbon', 'ULTRA')).toBe(true);
    expect(builtInTierAllows('gemini-4-neon', 'FREE')).toBe(false);
    expect(builtInTierAllows('gemini-4-neon', 'PRO')).toBe(true);
    expect(builtInTierAllows('gemini-4-neon', 'ULTRA')).toBe(true);

    const makeAcc = (id: string, tier: 'FREE' | 'PRO' | 'ULTRA') => ({
      id,
      label: id,
      profileId: id,
      enabled: true,
      signedIn: true,
      email: `${id}@example.com`,
      authUser: 0,
      tier,
      revision: 'r1',
      verification: null,
      loginRequired: false,
      successes: 0,
      failures: 0,
      cooldowns: {},
      cooldownClearedAt: 0,
      models: null,
      storedCookies: [],
    });

    const accounts = [makeAcc('free-1', 'FREE'), makeAcc('pro-1', 'PRO'), makeAcc('ultra-1', 'ULTRA')];
    const catalog = Catalog.merge(accounts);
    const summaries = new ModelQuotaStore().summaries(accounts, catalog);

    const argon = summaries.find((s) => s.upstreamModel === 'gemini-4-argon')!;
    expect(argon.eligibleAccounts).toBe(0);
    expect(argon.totalCapRequests).toBe(0);
    expect(argon.totalCapTokens).toBe(0);

    const neon = summaries.find((s) => s.upstreamModel === 'gemini-4-neon')!;
    expect(neon.eligibleAccounts).toBe(2);
    expect(neon.totalCapRequests).toBe(150); // PRO 50 + ULTRA 100
    expect(neon.totalCapTokens).toBe(35_000_000); // PRO 15M + ULTRA 20M
  });
});

describe('Cookie Keep-Alive, Rotation & Passive Re-Auth', () => {
  function createInMemoryBridge(initialSeeds: ReturnType<typeof CookieImport.parse>): {
    bridge: WaaCookieBridge;
    getSeeds: () => ReturnType<typeof CookieImport.parse>;
  } {
    let jar = [...initialSeeds];
    return {
      getSeeds: () => jar,
      bridge: {
        cookiesFor: async (url: string) => AccountCookieJar.header(jar, url),
        acceptSetCookies: async (url: string, headers: string[]) => {
          jar = AccountCookieJar.accept(jar, url, headers);
        },
      },
    };
  }

  function makeResponse(status: number, body: string, headers: Record<string, string | string[]> = {}): Response {
    const h = new Headers();
    for (const [k, v] of Object.entries(headers)) {
      if (Array.isArray(v)) {
        for (const item of v) h.append(k, item);
      } else {
        h.set(k, v);
      }
    }
    return new Response(body, { status, headers: h });
  }

  it('deduplicates cookies by specificity, respects Max-Age over Expires, and normalizes bare google.com session cookies', () => {
    const imported = CookieImport.parse(
      JSON.stringify([
        { name: 'SAPISID', value: 'sap-1', domain: 'google.com', hostOnly: true, path: '/' },
        { name: '__Secure-1PSID', value: 'psid-1', domain: 'google.com', hostOnly: true, path: '/', httpOnly: true },
        { name: '__Secure-1PSIDTS', value: 'old-ts', domain: 'google.com', hostOnly: true, path: '/', httpOnly: true },
        { name: 'OSID', value: 'old-osid', domain: '.google.com', path: '/' },
      ]),
    );
    expect(imported.find((c) => c.name === '__Secure-1PSID')?.domain).toBe('.google.com');

    const nowSec = 1_800_000_000;
    const rotated = AccountCookieJar.accept(
      imported,
      'https://accounts.google.com/RotateCookies',
      [
        // Max-Age should win even though Expires is in the past and listed after Max-Age
        '__Secure-1PSIDTS=new-ts; Max-Age=3600; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Domain=.google.com; Path=/; Secure; HttpOnly; SameSite=None',
      ],
      nowSec,
    );
    const tsEntries = rotated.filter((c) => c.name === '__Secure-1PSIDTS');
    expect(tsEntries).toHaveLength(1);
    expect(tsEntries[0].content).toBe('new-ts');
    expect(tsEntries[0].expires).toBe(nowSec + 3600);

    const withHostOsid = AccountCookieJar.accept(
      rotated,
      'https://aistudio.google.com/accounts/SetOSID',
      ['OSID=fresh-osid; Path=/; Secure; HttpOnly'],
      nowSec,
    );
    const studioHeader = AccountCookieJar.header(withHostOsid, 'https://aistudio.google.com/prompts/new_chat', nowSec);
    expect(studioHeader).toContain('OSID=fresh-osid');
    expect(studioHeader).not.toContain('OSID=old-osid');
    expect(studioHeader).toContain('__Secure-1PSIDTS=new-ts');
  });

  it('rotates __Secure-1PSIDTS via RotateCookies and falls back to RotateCookiesPage nonce on HTTP 400', async () => {
    const seeds = CookieImport.parse(
      JSON.stringify([
        { name: 'SAPISID', value: 'sap', domain: '.google.com', path: '/' },
        { name: '__Secure-1PSID', value: 'psid', domain: '.google.com', path: '/', httpOnly: true },
        { name: '__Secure-1PSIDTS', value: 'old-ts', domain: '.google.com', path: '/', httpOnly: true },
      ]),
    );
    const { bridge, getSeeds } = createInMemoryBridge(seeds);
    const seenBodies: string[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === WaaProtocol.ROTATE_COOKIES_URL) {
        const body = String(init?.body || '');
        seenBodies.push(body);
        if (seenBodies.length === 1) {
          return makeResponse(400, 'bad sentinel');
        }
        return makeResponse(200, '["ok"]', {
          'set-cookie': [
            '__Secure-1PSIDTS=rotated-ts-2; Domain=.google.com; Path=/; Secure; HttpOnly; SameSite=None',
            'SIDCC=rotated-sidcc-2; Domain=.google.com; Path=/; Secure',
          ],
        });
      }
      if (url === WaaProtocol.ROTATE_COOKIES_PAGE_URL) {
        return makeResponse(200, `<script>init('-1234567890123456', 0.0, 1.0);</script>`);
      }
      return makeResponse(404, 'not found');
    };

    const client = new WaaNetworkClient(
      Playground.ORIGIN,
      WaaProtocol.LOGGING_CONTEXT_URL,
      WaaProtocol.ACCEPT_TERMS_URL,
      WaaProtocol.CREATE_URL,
      WaaProtocol.ROTATE_COOKIES_URL,
      WaaProtocol.ROTATE_COOKIES_PAGE_URL,
      mockFetch,
    );
    const result = await client.rotateCookies(BrowserUserAgent.FALLBACK, bridge);
    expect(result.ok).toBe(true);
    expect(result.rotatedNames).toEqual(['__Secure-1PSIDTS', 'SIDCC']);
    expect(seenBodies).toEqual([WaaProtocol.ROTATE_SENTINEL_BODY, JSON.stringify([0, '-1234567890123456'])]);
    expect(getSeeds().find((c) => c.name === '__Secure-1PSIDTS')?.content).toBe('rotated-ts-2');
  });

  it('recovers fetchPageMetadata automatically via RotateCookies and passive accounts.google.com redirects', async () => {
    const seeds = CookieImport.parse(
      JSON.stringify([
        { name: 'SAPISID', value: 'sap', domain: '.google.com', path: '/' },
        { name: '__Secure-1PSID', value: 'psid', domain: '.google.com', path: '/', httpOnly: true },
        { name: '__Secure-1PSIDTS', value: 'stale-ts', domain: '.google.com', path: '/', httpOnly: true },
        { name: '__Host-1PLSID', value: 'lsid', domain: 'accounts.google.com', hostOnly: true, path: '/', httpOnly: true },
      ]),
    );
    const { bridge, getSeeds } = createInMemoryBridge(seeds);
    let rotateCalled = 0;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const cookie = String((init?.headers as Record<string, string>)?.cookie || '');
      if (url === WaaProtocol.ROTATE_COOKIES_URL) {
        rotateCalled++;
        return makeResponse(200, '[]', {
          'set-cookie': '__Secure-1PSIDTS=fresh-ts; Domain=.google.com; Path=/; Secure; HttpOnly',
        });
      }
      if (url.startsWith('https://aistudio.google.com/prompts/new_chat')) {
        if (!cookie.includes('OSID=fresh-osid')) {
          return makeResponse(302, '', {
            location: 'https://accounts.google.com/ServiceLogin?passive=1209600&osid=1&continue=https%3A%2F%2Faistudio.google.com%2Fprompts%2Fnew_chat',
          });
        }
        return makeResponse(200, `{"WIu0Nc":"AIzaFreshKey12345","oPEP7c":"user@example.com","QrtxK":"0"}`);
      }
      if (url.startsWith('https://accounts.google.com/ServiceLogin')) {
        return makeResponse(302, '', {
          location: 'https://aistudio.google.com/accounts/SetOSID?continue=https%3A%2F%2Faistudio.google.com%2Fprompts%2Fnew_chat',
          'set-cookie': 'SIDCC=fresh-sidcc; Domain=.google.com; Path=/; Secure',
        });
      }
      if (url.startsWith('https://aistudio.google.com/accounts/SetOSID')) {
        return makeResponse(302, '', {
          location: 'https://aistudio.google.com/prompts/new_chat?temporary=true',
          'set-cookie': 'OSID=fresh-osid; Path=/; Secure; HttpOnly',
        });
      }
      return makeResponse(404, 'unexpected');
    };

    const client = new WaaNetworkClient(
      Playground.ORIGIN,
      WaaProtocol.LOGGING_CONTEXT_URL,
      WaaProtocol.ACCEPT_TERMS_URL,
      WaaProtocol.CREATE_URL,
      WaaProtocol.ROTATE_COOKIES_URL,
      WaaProtocol.ROTATE_COOKIES_PAGE_URL,
      mockFetch,
    );
    const meta = await client.fetchPageMetadata(0, BrowserUserAgent.FALLBACK, bridge);
    expect(rotateCalled).toBe(1);
    expect(meta.apiKey).toBe('AIzaFreshKey12345');
    expect(meta.email).toBe('user@example.com');
    expect(getSeeds().find((c) => c.name === '__Secure-1PSIDTS')?.content).toBe('fresh-ts');
    expect(getSeeds().find((c) => c.name === 'OSID')?.content).toBe('fresh-osid');
  });

  it('rejects truly expired sessions when accounts.google.com requires interactive login', async () => {
    const seeds = CookieImport.parse(
      JSON.stringify([
        { name: 'SAPISID', value: 'sap', domain: '.google.com', path: '/' },
        { name: '__Secure-1PSID', value: 'dead-psid', domain: '.google.com', path: '/', httpOnly: true },
      ]),
    );
    const { bridge } = createInMemoryBridge(seeds);
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === WaaProtocol.ROTATE_COOKIES_URL) return makeResponse(401, 'unauth');
      if (url.startsWith('https://aistudio.google.com/')) {
        return makeResponse(302, '', { location: 'https://accounts.google.com/v3/signin/identifier?continue=aistudio' });
      }
      return makeResponse(200, '<html>Sign in</html>');
    };
    const client = new WaaNetworkClient(
      Playground.ORIGIN,
      WaaProtocol.LOGGING_CONTEXT_URL,
      WaaProtocol.ACCEPT_TERMS_URL,
      WaaProtocol.CREATE_URL,
      WaaProtocol.ROTATE_COOKIES_URL,
      WaaProtocol.ROTATE_COOKIES_PAGE_URL,
      mockFetch,
    );
    await expect(client.fetchPageMetadata(0, BrowserUserAgent.FALLBACK, bridge)).rejects.toThrow(WaaFailure);
  });

  it('recovers fetchPageMetadata from direct HTTP 401 via RotateCookies and passive Google SSO', async () => {
    let cookies = CookieImport.parse(
      JSON.stringify([
        { name: 'SAPISID', value: 'sap', domain: '.google.com', path: '/' },
        { name: '__Secure-1PSID', value: 'sid', domain: '.google.com', path: '/', httpOnly: true },
        { name: '__Host-1PLSID', value: 'lsid', domain: 'accounts.google.com', path: '/', httpOnly: true },
      ]),
    );
    const bridge = {
      cookiesFor: async (url: string) => AccountCookieJar.header(cookies, url),
      acceptSetCookies: async (url: string, headers: string[]) => {
        cookies = AccountCookieJar.accept(cookies, url, headers);
      },
    };

    let rotateCalled = 0;
    let ssoCalled = 0;
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const hdrs = (init?.headers || {}) as Record<string, string>;
      if (url === WaaProtocol.ROTATE_COOKIES_URL) {
        rotateCalled++;
        return makeResponse(200, '[]', {
          'set-cookie': '__Secure-1PSIDTS=rotated_401_ts; Domain=.google.com; Path=/; Secure; HttpOnly',
        });
      }
      if (url.startsWith('https://accounts.google.com/ServiceLogin?passive=1209600&osid=1')) {
        ssoCalled++;
        return makeResponse(302, '', {
          location: `${Playground.ORIGIN}/prompts/new_chat?temporary=true&model=${Playground.BOOTSTRAP_MODEL}`,
          'set-cookie': 'OSID=fresh_osid_from_sso; Domain=aistudio.google.com; Path=/; Secure; HttpOnly',
        });
      }
      if (url.startsWith(`${Playground.ORIGIN}/prompts/new_chat`)) {
        if (String(hdrs.cookie || '').includes('OSID=fresh_osid_from_sso')) {
          return makeResponse(200, '{"WIu0Nc":"AIzaRecoveredKey401","oPEP7c":"ok401@example.com","QrtxK":0}');
        }
        return makeResponse(401, 'Unauthorized');
      }
      return makeResponse(404, 'not found');
    };

    const client = new WaaNetworkClient(
      Playground.ORIGIN,
      WaaProtocol.LOGGING_CONTEXT_URL,
      WaaProtocol.ACCEPT_TERMS_URL,
      WaaProtocol.CREATE_URL,
      WaaProtocol.ROTATE_COOKIES_URL,
      WaaProtocol.ROTATE_COOKIES_PAGE_URL,
      mockFetch,
    );

    const meta = await client.fetchPageMetadata(0, BrowserUserAgent.FALLBACK, bridge);
    expect(rotateCalled).toBe(1);
    expect(ssoCalled).toBe(1);
    expect(meta.apiKey).toBe('AIzaRecoveredKey401');
    expect(meta.email).toBe('ok401@example.com');
  });

  it('CookieKeepAliveManager automatically resurrects loginRequired accounts when passive session check succeeds', async () => {
    const { defaultGatewayConfig, GatewayState, RuntimeLogStore } = await import('../src/gateway/stores');
    const fakeNow = 20_000_000;
    const acc = {
      id: 'ka-revive',
      label: '自动复活号',
      profileId: 'ka-revive',
      enabled: true,
      signedIn: true,
      email: 'revive@example.com',
      authUser: 0,
      tier: 'PRO' as const,
      revision: 'rev-1',
      verification: null,
      loginRequired: true,
      successes: 0,
      failures: 2,
      cooldowns: {},
      cooldownClearedAt: 0,
      models: null,
      storedCookies: CookieImport.parse(
        JSON.stringify([
          { name: 'SAPISID', value: 'sap', domain: '.google.com', path: '/' },
          { name: '__Secure-1PSID', value: 'sid', domain: '.google.com', path: '/', httpOnly: true },
        ]),
      ),
    };
    const state = new GatewayState({ config: defaultGatewayConfig(), accounts: [acc], regionPause: null }, () => {});
    const logs = new RuntimeLogStore();

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === WaaProtocol.ROTATE_COOKIES_URL) {
        return makeResponse(200, '[]', {
          'set-cookie': '__Secure-1PSIDTS=revived_ts; Domain=.google.com; Path=/; Secure; HttpOnly',
        });
      }
      if (url.startsWith(`${Playground.ORIGIN}/prompts/new_chat`)) {
        return makeResponse(200, '{"WIu0Nc":"AIzaRevived","oPEP7c":"revive@example.com","QrtxK":0}');
      }
      return makeResponse(404, 'not found');
    };

    const waaClient = new WaaNetworkClient(
      Playground.ORIGIN,
      WaaProtocol.LOGGING_CONTEXT_URL,
      WaaProtocol.ACCEPT_TERMS_URL,
      WaaProtocol.CREATE_URL,
      WaaProtocol.ROTATE_COOKIES_URL,
      WaaProtocol.ROTATE_COOKIES_PAGE_URL,
      mockFetch,
    );

    const manager = new CookieKeepAliveManager(
      state,
      logs,
      waaClient,
      () => BrowserUserAgent.FALLBACK,
      () => false,
      (account) => ({
        cookiesFor: async (url) => AccountCookieJar.header(state.account(account.id)?.storedCookies || [], url),
        acceptSetCookies: async (url, headers) => {
          const cur = state.account(account.id);
          if (!cur) return;
          const merged = AccountCookieJar.accept(cur.storedCookies, url, headers);
          await state.updateAccount(account.id, null, (a) => ({ ...a, storedCookies: merged }));
        },
      }),
      { intervalMs: 600_000, recoveryIntervalMs: 900_000, staggerMs: 0, now: () => fakeNow },
    );

    await manager.tick();
    expect(state.account('ka-revive')?.loginRequired).toBe(false);
    expect(state.account('ka-revive')?.storedCookies.find((c) => c.name === '__Secure-1PSIDTS')?.content).toBe(
      'revived_ts',
    );
  });

  it('rotateCookies fetches live RotateCookiesPage nonce when sentinel 200 only rotates SIDCC without 1PSIDTS', async () => {
    let cookies = CookieImport.parse(
      JSON.stringify([
        { name: 'SAPISID', value: 'sap', domain: '.google.com', path: '/' },
        { name: '__Secure-1PSID', value: 'sid', domain: '.google.com', path: '/', httpOnly: true },
      ]),
    );
    const bridge = {
      cookiesFor: async (url: string) => AccountCookieJar.header(cookies, url),
      acceptSetCookies: async (url: string, headers: string[]) => {
        cookies = AccountCookieJar.accept(cookies, url, headers);
      },
    };
    const postedBodies: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === WaaProtocol.ROTATE_COOKIES_URL) {
        const body = String(init?.body || '');
        postedBodies.push(body);
        if (body === WaaProtocol.ROTATE_SENTINEL_BODY) {
          return makeResponse(200, '[]', {
            'set-cookie': 'SIDCC=only_sidcc; Domain=.google.com; Path=/; Secure',
          });
        }
        return makeResponse(200, '[]', {
          'set-cookie': '__Secure-1PSIDTS=real_nonce_ts; Domain=.google.com; Path=/; Secure; HttpOnly',
        });
      }
      if (url === WaaProtocol.ROTATE_COOKIES_PAGE_URL) {
        return makeResponse(200, `<script>init('-9876543210987654');</script>`);
      }
      return makeResponse(404, 'not found');
    };
    const client = new WaaNetworkClient(
      Playground.ORIGIN,
      WaaProtocol.LOGGING_CONTEXT_URL,
      WaaProtocol.ACCEPT_TERMS_URL,
      WaaProtocol.CREATE_URL,
      WaaProtocol.ROTATE_COOKIES_URL,
      WaaProtocol.ROTATE_COOKIES_PAGE_URL,
      mockFetch,
    );
    const res = await client.rotateCookies(BrowserUserAgent.FALLBACK, bridge);
    expect(res.ok).toBe(true);
    expect(postedBodies).toEqual([WaaProtocol.ROTATE_SENTINEL_BODY, JSON.stringify([0, '-9876543210987654'])]);
    expect(res.rotatedNames).toContain('__Secure-1PSIDTS');
    expect(cookies.find((c) => c.name === '__Secure-1PSIDTS')?.content).toBe('real_nonce_ts');
  });

  it('CookieKeepAliveManager uses browserFallback to resurrect loginRequired account when fetch returns 401', async () => {
    const { defaultGatewayConfig, GatewayState, RuntimeLogStore } = await import('../src/gateway/stores');
    const acc = {
      id: 'ka-cdp',
      label: '浏览器兜底号',
      profileId: 'ka-cdp',
      enabled: true,
      signedIn: true,
      email: 'cdp@example.com',
      authUser: 0,
      tier: 'ULTRA' as const,
      revision: 'rev-1',
      verification: null,
      loginRequired: true,
      successes: 0,
      failures: 2,
      cooldowns: {},
      cooldownClearedAt: 0,
      models: null,
      storedCookies: CookieImport.parse(
        JSON.stringify([
          { name: 'SAPISID', value: 'sap', domain: '.google.com', path: '/' },
          { name: '__Secure-1PSID', value: 'sid', domain: '.google.com', path: '/', httpOnly: true },
        ]),
      ),
    };
    const state = new GatewayState({ config: defaultGatewayConfig(), accounts: [acc], regionPause: null }, () => {});
    const logs = new RuntimeLogStore();

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === WaaProtocol.ROTATE_COOKIES_URL) {
        return makeResponse(200, '[]', { 'set-cookie': 'SIDCC=only_sidcc; Domain=.google.com; Path=/; Secure' });
      }
      if (url === WaaProtocol.ROTATE_COOKIES_PAGE_URL) return makeResponse(404, 'no page');
      return makeResponse(401, 'Unauthorized');
    };
    const waaClient = new WaaNetworkClient(
      Playground.ORIGIN,
      WaaProtocol.LOGGING_CONTEXT_URL,
      WaaProtocol.ACCEPT_TERMS_URL,
      WaaProtocol.CREATE_URL,
      WaaProtocol.ROTATE_COOKIES_URL,
      WaaProtocol.ROTATE_COOKIES_PAGE_URL,
      mockFetch,
    );

    let browserCalls = 0;
    const manager = new CookieKeepAliveManager(
      state,
      logs,
      waaClient,
      () => BrowserUserAgent.FALLBACK,
      () => false,
      (account) => ({
        cookiesFor: async (url) => AccountCookieJar.header(state.account(account.id)?.storedCookies || [], url),
        acceptSetCookies: async (url, headers) => {
          const cur = state.account(account.id);
          if (!cur) return;
          const merged = AccountCookieJar.accept(cur.storedCookies, url, headers);
          await state.updateAccount(account.id, null, (a) => ({ ...a, storedCookies: merged }));
        },
      }),
      {
        staggerMs: 0,
        now: () => 30_000_000,
        browserFallback: async () => {
          browserCalls++;
          return true;
        },
      },
    );

    await manager.tick();
    expect(browserCalls).toBe(1);
    expect(state.account('ka-cdp')?.loginRequired).toBe(false);
  });

  it('CookieKeepAliveManager deduplicates refreshes, respects 429 backoff, and never leaks cookie values', async () => {
    const { defaultGatewayConfig, GatewayState, RuntimeLogStore } = await import('../src/gateway/stores');
    let fakeNow = 10_000_000;
    const acc = {
      id: 'ka-1',
      label: '长效号',
      profileId: 'ka-1',
      enabled: true,
      signedIn: true,
      email: 'u@example.com',
      authUser: 0,
      tier: 'PRO' as const,
      revision: 'rev-1',
      verification: null,
      loginRequired: false,
      successes: 0,
      failures: 0,
      cooldowns: {},
      cooldownClearedAt: 0,
      models: null,
      storedCookies: CookieImport.parse(
        JSON.stringify([
          { name: 'SAPISID', value: 'secret-sapisid-value', domain: '.google.com', path: '/' },
          { name: '__Secure-1PSID', value: 'secret-1psid-value', domain: '.google.com', path: '/', httpOnly: true },
        ]),
      ),
    };
    const state = new GatewayState({ config: defaultGatewayConfig(), accounts: [acc], regionPause: null }, () => {});
    const logs = new RuntimeLogStore();

    let rotateHits = 0;
    let nextStatus = 200;
    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === WaaProtocol.ROTATE_COOKIES_URL) {
        rotateHits++;
        if (nextStatus === 429) return makeResponse(429, 'rate limited');
        return makeResponse(200, '[]', {
          'set-cookie': '__Secure-1PSIDTS=super-secret-new-ts; Domain=.google.com; Path=/; Secure; HttpOnly',
        });
      }
      return makeResponse(500, 'err');
    };

    const waaClient = new WaaNetworkClient(
      Playground.ORIGIN,
      WaaProtocol.LOGGING_CONTEXT_URL,
      WaaProtocol.ACCEPT_TERMS_URL,
      WaaProtocol.CREATE_URL,
      WaaProtocol.ROTATE_COOKIES_URL,
      WaaProtocol.ROTATE_COOKIES_PAGE_URL,
      mockFetch,
    );

    const manager = new CookieKeepAliveManager(
      state,
      logs,
      waaClient,
      () => BrowserUserAgent.FALLBACK,
      () => false,
      (account) => ({
        cookiesFor: async (url) => AccountCookieJar.header(state.account(account.id)?.storedCookies || [], url),
        acceptSetCookies: async (url, headers) => {
          const cur = state.account(account.id);
          if (!cur) return;
          const merged = AccountCookieJar.accept(cur.storedCookies, url, headers);
          await state.updateAccount(account.id, null, (a) => ({ ...a, storedCookies: merged }));
        },
      }),
      {
        intervalMs: 600_000,
        forceMinSpacingMs: 15_000,
        rateLimitBackoffMs: 1_800_000,
        staggerMs: 0,
        now: () => fakeNow,
      },
    );

    // Concurrent forced refreshes deduplicate to a single network call
    const [r1, r2] = await Promise.all([manager.refreshAccount(acc, true), manager.refreshAccount(acc, true)]);
    expect(r1).toBe(true);
    expect(r2).toBe(true);
    expect(rotateHits).toBe(1);
    expect(state.account('ka-1')?.storedCookies.find((c) => c.name === '__Secure-1PSIDTS')?.content).toBe(
      'super-secret-new-ts',
    );
    const logText = logs.list().map((l) => l.message).join('\n');
    expect(logText).toContain('__Secure-1PSIDTS');
    expect(logText).not.toContain('super-secret-new-ts');
    expect(logText).not.toContain('secret-1psid-value');

    // Background tick within interval does not rotate again
    fakeNow += 60_000;
    await manager.tick();
    expect(rotateHits).toBe(1);

    // After interval elapses, 429 triggers 30-min backoff even on forced refresh and never locks loginRequired
    fakeNow += 600_000;
    nextStatus = 429;
    await manager.tick();
    expect(rotateHits).toBe(2);
    expect(state.account('ka-1')?.loginRequired).toBe(false);

    fakeNow += 60_000;
    const duringBackoff = await manager.refreshAccount(acc, true);
    expect(duringBackoff).toBe(false);
    expect(rotateHits).toBe(2);
  });

  it('PlaygroundClient.refresh auto-recovers from 401 by calling signer.refreshSession and clears loginRequired', async () => {
    const http = await import('http');
    const { PlaygroundClient } = await import('../src/gateway/playgroundClient');
    const {
      defaultGatewayConfig,
      GatewayState,
      ModelQuotaStore,
      RawTrafficStore,
      RuntimeLogStore,
    } = await import('../src/gateway/stores');

    let tokenVersion = 1;
    const rpcServer = http.createServer((req, res) => {
      const cookie = String(req.headers.cookie || '');
      if (!cookie.includes('__Secure-1PSIDTS=v2')) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify([
            16,
            'Request had invalid authentication credentials.',
            [['type.googleapis.com/google.rpc.ErrorInfo', ['SESSION_COOKIE_INVALID', 'googleapis.com', [['cookie', '1PSIDTS']]]]],
          ]),
        );
        return;
      }
      if (req.url?.endsWith('/GetAiStudioBenefitTier')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(`)]}'\n[1]`);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(`)]}'\n[[]]`);
    });
    await new Promise<void>((resolve) => rpcServer.listen(0, '127.0.0.1', resolve));
    const port = (rpcServer.address() as any).port;

    try {
      const acc = {
        id: 'acc-rec',
        label: '恢复测试号',
        profileId: 'acc-rec',
        enabled: true,
        signedIn: true,
        email: 'rec@example.com',
        authUser: 0,
        tier: 'UNKNOWN' as const,
        revision: 'rev-rec',
        verification: null,
        loginRequired: true,
        successes: 0,
        failures: 0,
        cooldowns: {},
        cooldownClearedAt: 0,
        models: null,
        storedCookies: [],
      };
      const state = new GatewayState({ config: defaultGatewayConfig(), accounts: [acc], regionPause: null }, () => {});
      const logs = new RuntimeLogStore();
      const captures = new RawTrafficStore();
      const quotas = new ModelQuotaStore();
      let refreshCalls = 0;

      const signer = {
        isEditing: () => false,
        supportsAccount: () => true,
        material: async () =>
          new SessionMaterial(`SAPISID=sap; __Secure-1PSIDTS=v${tokenVersion}`, '', 0, 'Chrome/136', 'AIzaTest'),
        sign: async () => {
          throw new Error('unused');
        },
        acceptCookies: async () => {},
        refreshSession: async () => {
          refreshCalls++;
          tokenVersion = 2;
          return true;
        },
      };

      const client = new PlaygroundClient(state, signer, logs, captures, quotas, `http://127.0.0.1:${port}`);
      client.enable();
      const ok = await client.refresh('acc-rec');
      expect(ok).toBe(true);
      expect(refreshCalls).toBe(1);
      expect(state.account('acc-rec')?.tier).toBe('PRO');
      expect(state.account('acc-rec')?.loginRequired).toBe(false);
    } finally {
      await new Promise<void>((resolve) => rpcServer.close(() => resolve()));
    }
  });
});

describe('Upstream HTTP/2 Transport & Transient 502 Recovery', () => {
  it('surfaces nested socket cause codes and classifies transient network failures accurately', async () => {
    const { formatUpstreamNetworkError, isTransientNetworkError, UpstreamNetworkError } = await import(
      '../src/gateway/upstreamHttp'
    );

    const undiciClosed = Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }),
    });
    expect(isTransientNetworkError(undiciClosed)).toBe(true);
    expect(formatUpstreamNetworkError(undiciClosed)).toContain('other side closed');

    const resetErr = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    expect(isTransientNetworkError(resetErr)).toBe(true);
    expect(formatUpstreamNetworkError(resetErr)).toContain('ECONNRESET');

    const pingErr = new UpstreamNetworkError('HTTP/2 长连接心跳超时 (PING_TIMEOUT)', 'PING_TIMEOUT', true, 'h2');
    expect(isTransientNetworkError(pingErr)).toBe(true);
    expect(formatUpstreamNetworkError(pingErr)).toContain('PING_TIMEOUT');

    expect(isTransientNetworkError(new Error('ordinary logic error'))).toBe(false);
  });

  it('automatically reconnects and recovers when upstream drops connection before first output', async () => {
    const http = await import('http');
    const zlib = await import('zlib');
    const { PlaygroundClient } = await import('../src/gateway/playgroundClient');
    const {
      defaultGatewayConfig,
      GatewayState,
      ModelQuotaStore,
      RawTrafficStore,
      RuntimeLogStore,
    } = await import('../src/gateway/stores');

    let attempts = 0;
    const wireFrame = [[[[[[null, 'reconnected ok']], 'model'], 1]], null, [10, 5, 15], null, [null, 0], null, null, 'resp_net'];
    const gzBody = zlib.gzipSync(`)]}'\n[[${JSON.stringify(wireFrame)}]]`);

    const server = http.createServer((req, res) => {
      attempts++;
      req.resume();
      if (attempts === 1) {
        // Simulate proxy/NAT silently resetting TCP connection before response headers
        req.socket.destroy();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json+protobuf',
        'Content-Encoding': 'gzip',
      });
      res.end(gzBody);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as any).port;

    try {
      const acc = {
        id: 'acc-net',
        label: '网络重连测试号',
        profileId: 'acc-net',
        enabled: true,
        signedIn: true,
        email: 'net@example.com',
        authUser: 0,
        tier: 'ULTRA' as const,
        revision: 'rev-net',
        verification: null,
        loginRequired: false,
        successes: 0,
        failures: 0,
        cooldowns: {},
        cooldownClearedAt: 0,
        models: null,
        storedCookies: [],
      };
      const state = new GatewayState({ config: defaultGatewayConfig(), accounts: [acc], regionPause: null }, () => {});
      const logs = new RuntimeLogStore();
      const captures = new RawTrafficStore();
      const quotas = new ModelQuotaStore();
      const signer = {
        isEditing: () => false,
        supportsAccount: () => true,
        material: async () => new SessionMaterial('SAPISID=sap-test', '', 0, 'Chrome/136', 'AIzaTest'),
        sign: async () => ({
          proof: 'proof-123',
          session: new SessionMaterial('SAPISID=sap-test', '', 0, 'Chrome/136', 'AIzaTest'),
        }),
        acceptCookies: async () => {},
      };

      const client = new PlaygroundClient(state, signer, logs, captures, quotas, `http://127.0.0.1:${port}`);
      client.enable();
      const catalog = client.catalog();
      const spec = catalog.resolve('pg-gemini-4-carbon')!;
      const wire = WireEncoder.encode({ contents: [{ role: 'user', parts: [{ text: 'hello' }] }] }, spec.model.name);

      const retriesSeen: string[] = [];
      const texts: string[] = [];
      await client.generate(
        spec,
        wire,
        catalog,
        {
          record: {} as any,
          onUpdate: () => {},
          onSigned: () => {},
          onChunkObserved: () => {},
          onContinued: () => {},
          onRetry: (reason) => retriesSeen.push(reason),
        },
        undefined,
        (chunk) => {
          for (const p of chunk.parts) {
            if (typeof p.text === 'string') texts.push(p.text);
          }
        },
      );

      expect(attempts).toBe(2);
      expect(retriesSeen).toEqual(['网络重连']);
      expect(texts.join('')).toBe('reconnected ok');
      const sum = quotas.summaries([acc], catalog).find((s) => s.upstreamModel === 'gemini-4-carbon')!;
      expect(sum.totalCalls).toBe(1);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('aborts HTTP/2 stream before response headers without triggering unhandled PassThrough error', async () => {
    const crypto = await import('crypto');
    const http2 = await import('http2');
    const { closeAllUpstreamSessions, upstreamPost } = await import('../src/gateway/upstreamHttp');

    const derLen = (n: number) => {
      if (n < 0x80) return Buffer.from([n]);
      const bytes: number[] = [];
      let v = n;
      while (v > 0) {
        bytes.unshift(v & 0xff);
        v >>= 8;
      }
      return Buffer.from([0x80 | bytes.length, ...bytes]);
    };
    const tlv = (tag: number, body: Buffer) => Buffer.concat([Buffer.from([tag]), derLen(body.length), body]);
    const oid = (nums: number[]) => {
      const out = [nums[0] * 40 + nums[1]];
      for (let i = 2; i < nums.length; i++) {
        let v = nums[i];
        const tmp = [v & 0x7f];
        while ((v >>= 7) > 0) tmp.unshift((v & 0x7f) | 0x80);
        out.push(...tmp);
      }
      return tlv(0x06, Buffer.from(out));
    };
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
    const algId = tlv(0x30, Buffer.concat([oid([1, 2, 840, 113549, 1, 1, 11]), tlv(0x05, Buffer.alloc(0))]));
    const cn = tlv(0x30, tlv(0x31, tlv(0x30, Buffer.concat([oid([2, 5, 4, 3]), tlv(0x0c, Buffer.from('localhost'))]))));
    const validity = tlv(0x30, Buffer.concat([tlv(0x17, Buffer.from('240101000000Z')), tlv(0x17, Buffer.from('350101000000Z'))]));
    const tbs = tlv(0x30, Buffer.concat([tlv(0xa0, tlv(0x02, Buffer.from([2]))), tlv(0x02, Buffer.from([1])), algId, cn, validity, cn, spki]));
    const sig = crypto.sign('sha256', tbs, privateKey);
    const certDer = tlv(0x30, Buffer.concat([tbs, algId, tlv(0x03, Buffer.concat([Buffer.from([0]), sig]))]));
    const cert = `-----BEGIN CERTIFICATE-----\n${certDer.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
    const key = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

    const server = http2.createSecureServer({ key, cert });
    let mode: 'hang' | 'goaway-error' | 'goaway-graceful-close' = 'hang';
    const openStreams = new Set<http2.ServerHttp2Stream>();
    const openSessions = new Set<http2.ServerHttp2Session>();

    server.on('session', (sess) => {
      openSessions.add(sess);
      sess.on('close', () => openSessions.delete(sess));
    });

    server.on('stream', (stream) => {
      openStreams.add(stream);
      stream.on('close', () => openStreams.delete(stream));
      stream.resume();
      if (mode === 'goaway-error') {
        setTimeout(() => {
          try {
            stream.session?.goaway(http2.constants.NGHTTP2_INTERNAL_ERROR);
          } catch {}
        }, 40);
      } else if (mode === 'goaway-graceful-close') {
        setTimeout(() => {
          try {
            stream.session?.goaway(http2.constants.NGHTTP2_NO_ERROR);
          } catch {}
          setTimeout(() => {
            try {
              stream.session?.destroy();
            } catch {}
          }, 40);
        }, 40);
      }
      // In 'hang' mode: intentionally do not send response headers
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as any).port;

    const uncaught: Error[] = [];
    const onUncaught = (err: Error) => uncaught.push(err);
    process.on('uncaughtException', onUncaught);

    try {
      // 1. Abort while waiting for HTTP/2 response headers (previously crashed Node via PassThrough unhandled error)
      mode = 'hang';
      const ctrl = new AbortController();
      setTimeout(() => ctrl.abort(), 50);
      await expect(
        upstreamPost(`https://127.0.0.1:${port}/GenerateContent`, {
          headers: { 'content-type': 'application/json' },
          body: '[]',
          timeoutMs: 10_000,
          signal: ctrl.signal,
          rejectUnauthorized: false,
        }),
      ).rejects.toThrow(/Aborted/);

      // Wait a tick to ensure no async nextTick PassThrough 'error' event fires
      await new Promise((r) => setTimeout(r, 40));
      expect(uncaught).toHaveLength(0);

      // 2. Non-zero GOAWAY fails active stream immediately instead of ignoring destroy()
      mode = 'goaway-error';
      await expect(
        upstreamPost(`https://127.0.0.1:${port}/GenerateContent`, {
          headers: { 'content-type': 'application/json' },
          body: '[]',
          timeoutMs: 10_000,
          rejectUnauthorized: false,
        }),
      ).rejects.toThrow(/GOAWAY|关闭|中断/);

      await new Promise((r) => setTimeout(r, 40));
      expect(uncaught).toHaveLength(0);

      // 3. Graceful GOAWAY(NO_ERROR) followed by sudden session close still fails active stream instead of hanging
      mode = 'goaway-graceful-close';
      await expect(
        upstreamPost(`https://127.0.0.1:${port}/GenerateContent`, {
          headers: { 'content-type': 'application/json' },
          body: '[]',
          timeoutMs: 10_000,
          rejectUnauthorized: false,
        }),
      ).rejects.toThrow(/关闭|中断|GOAWAY|结束|ERR_STREAM_PREMATURE_CLOSE/);

      await new Promise((r) => setTimeout(r, 40));
      expect(uncaught).toHaveLength(0);
    } finally {
      process.off('uncaughtException', onUncaught);
      closeAllUpstreamSessions();
      for (const s of openStreams) {
        try { s.close(); } catch {}
      }
      for (const sess of openSessions) {
        try { sess.destroy(); } catch {}
      }
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('LocalGateway.stop() finishes promptly and cleanly cancels in-flight hanging requests', async () => {
    const http = await import('http');
    const { LocalGateway } = await import('../src/gateway/localGateway');
    const { PlaygroundClient } = await import('../src/gateway/playgroundClient');
    const {
      defaultGatewayConfig,
      GatewayState,
      InvocationStore,
      ModelQuotaStore,
      RawTrafficStore,
      RuntimeLogStore,
    } = await import('../src/gateway/stores');

    // Upstream server: respond quickly to control RPCs, hang GenerateContent forever (simulates long thinking)
    const upstreamSockets = new Set<any>();
    const upstreamServer = http.createServer((req, res) => {
      upstreamSockets.add(req.socket);
      req.socket.on('close', () => upstreamSockets.delete(req.socket));
      req.resume();
      if (req.url?.endsWith('/GetAiStudioBenefitTier')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(`)]}'\n[2]`);
        return;
      }
      if (req.url?.endsWith('/ListModels')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(`)]}'\n[[]]`);
        return;
      }
      // GenerateContent: intentionally hold open without headers
    });
    await new Promise<void>((resolve) => upstreamServer.listen(0, '127.0.0.1', () => resolve()));
    const upstreamPort = (upstreamServer.address() as any).port;

    const cfg = { ...defaultGatewayConfig(), port: 28080 + Math.floor(Math.random() * 1000), ipv6Loopback: false };
    const acc = {
      id: 'acc-stop',
      label: '停止测试号',
      profileId: 'acc-stop',
      enabled: true,
      signedIn: true,
      email: 'stop@example.com',
      authUser: 0,
      tier: 'ULTRA' as const,
      revision: 'rev-stop',
      verification: null,
      loginRequired: false,
      successes: 0,
      failures: 0,
      cooldowns: {},
      cooldownClearedAt: 0,
      models: null,
      storedCookies: [],
    };
    const state = new GatewayState({ config: cfg, accounts: [acc], regionPause: null }, () => {});
    const logs = new RuntimeLogStore();
    const invocations = new InvocationStore();
    const captures = new RawTrafficStore();
    const quotas = new ModelQuotaStore();
    const signer = {
      isEditing: () => false,
      supportsAccount: () => true,
      material: async () => new SessionMaterial('SAPISID=sap-stop', '', 0, 'Chrome/136', 'AIzaTest'),
      sign: async () => ({
        proof: '!proof-stop',
        session: new SessionMaterial('SAPISID=sap-stop', '', 0, 'Chrome/136', 'AIzaTest'),
      }),
      acceptCookies: async () => {},
    };

    const client = new PlaygroundClient(state, signer, logs, captures, quotas, `http://127.0.0.1:${upstreamPort}`);
    const gateway = new LocalGateway(state, client, invocations, logs, captures);

    try {
      await gateway.start();
      expect(gateway.phase).toBe('RUNNING');

      // Launch a hanging SSE request to LocalGateway
      const reqPromise = fetch(`http://127.0.0.1:${cfg.port}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cfg.apiKey}`,
        },
        body: JSON.stringify({
          model: 'pg-gemini-4-carbon',
          stream: true,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      }).catch(() => null);

      // Wait until invocation appears as ACTIVE
      for (let i = 0; i < 40; i++) {
        if (invocations.list().some((r) => r.status === 'ACTIVE')) break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(invocations.list().some((r) => r.status === 'ACTIVE')).toBe(true);

      const stopStarted = Date.now();
      await gateway.stop();
      const stopElapsed = Date.now() - stopStarted;

      expect(gateway.phase).toBe('STOPPED');
      expect(stopElapsed).toBeLessThan(2500);
      await reqPromise;
      await new Promise((r) => setTimeout(r, 50));

      // No stale ACTIVE records should remain after clean stop
      const list = invocations.list();
      expect(list.length).toBe(1);
      expect(list[0].status).not.toBe('ACTIVE');
    } finally {
      await gateway.stop().catch(() => {});
      for (const s of upstreamSockets) {
        try { s.destroy(); } catch {}
      }
      await new Promise<void>((resolve) => upstreamServer.close(() => resolve()));
    }
  });

  it('EdgeCdpSignerPool.pruneProfileDir removes bloated Edge caches while preserving login cookies and Local State', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const { EdgeCdpSignerPool } = await import('../src/lite/edgeCdpSignerPool');

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-prune-'));
    try {
      fs.mkdirSync(path.join(tmpRoot, 'component_crx_cache'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'ProvenanceData'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'Default', 'Network'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'Default', 'Cache'), { recursive: true });
      fs.mkdirSync(path.join(tmpRoot, 'Default', 'Extensions'), { recursive: true });

      fs.writeFileSync(path.join(tmpRoot, 'Local State'), '{"os_crypt":{"encrypted_key":"keep"}}');
      fs.writeFileSync(path.join(tmpRoot, 'Default', 'Network', 'Cookies'), 'cookie-db-keep');
      fs.writeFileSync(path.join(tmpRoot, 'component_crx_cache', 'junk.bin'), Buffer.alloc(4096));
      fs.writeFileSync(path.join(tmpRoot, 'ProvenanceData', 'junk.bin'), Buffer.alloc(4096));
      fs.writeFileSync(path.join(tmpRoot, 'Default', 'Cache', 'junk.bin'), Buffer.alloc(2048));
      fs.writeFileSync(path.join(tmpRoot, 'Default', 'Extensions', 'ext.bin'), Buffer.alloc(2048));

      const freed = EdgeCdpSignerPool.pruneProfileDir(tmpRoot);
      expect(freed).toBeGreaterThanOrEqual(12288);
      expect(fs.existsSync(path.join(tmpRoot, 'Local State'))).toBe(true);
      expect(fs.existsSync(path.join(tmpRoot, 'Default', 'Network', 'Cookies'))).toBe(true);
      expect(fs.existsSync(path.join(tmpRoot, 'component_crx_cache'))).toBe(false);
      expect(fs.existsSync(path.join(tmpRoot, 'ProvenanceData'))).toBe(false);
      expect(fs.existsSync(path.join(tmpRoot, 'Default', 'Cache'))).toBe(false);
      expect(fs.existsSync(path.join(tmpRoot, 'Default', 'Extensions'))).toBe(false);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('extractPaletteFromRgba adapts button accent colors and dark/light contrast to background images', async () => {
    const { extractPaletteFromRgba } = await import('../src/renderer/themeColor');

    // Dark crimson wallpaper -> dark tone + vibrant crimson/red accent + white text
    const crimson = new Uint8ClampedArray(32 * 32 * 4);
    for (let i = 0; i < crimson.length; i += 4) {
      crimson[i] = 175;
      crimson[i + 1] = 28;
      crimson[i + 2] = 48;
      crimson[i + 3] = 255;
    }
    const pCrimson = extractPaletteFromRgba(crimson);
    expect(pCrimson.isDark).toBe(true);
    expect(pCrimson.accent).toMatch(/^#[0-9a-f]{6}$/i);
    expect(pCrimson.onAccent).toBe('#ffffff');
    // Red channel must clearly dominate green/blue
    const [cr, cg, cb] = pCrimson.accentRgb.split(',').map((v) => Number(v.trim()));
    expect(cr).toBeGreaterThan(cg + 60);
    expect(cr).toBeGreaterThan(cb + 50);

    // Bright pastel cyan/mint wallpaper -> light tone + teal/cyan accent
    const mint = new Uint8ClampedArray(32 * 32 * 4);
    for (let i = 0; i < mint.length; i += 4) {
      mint[i] = 135;
      mint[i + 1] = 235;
      mint[i + 2] = 228;
      mint[i + 3] = 255;
    }
    const pMint = extractPaletteFromRgba(mint);
    expect(pMint.isDark).toBe(false);
    const [mr, mg, mb] = pMint.accentRgb.split(',').map((v) => Number(v.trim()));
    expect(mg).toBeGreaterThan(mr + 40);
    expect(mb).toBeGreaterThan(mr + 30);
  });
});

describe('Taco Pot Multi-User Share Keys & Public Access', () => {
  it('enforces daily/total/token/per-model/RPM/expiry and concurrent reservation limits accurately', async () => {
    const { ShareKeyStore } = await import('../src/gateway/shareStore');

    let persistedCount = 0;
    const store = new ShareKeyStore([], () => {
      persistedCount++;
    });

    const created = store.create({
      name: '小明',
      note: '测试好友',
      dailyRequests: 2,
      totalRequests: 5,
      dailyTokens: 10_000,
      totalTokens: 20_000,
      rpmLimit: 3,
      allowedModels: ['gemini-4-hydrogen', 'gemini-4-carbon'],
      modelLimits: {
        'gemini-4-carbon': { dailyRequests: 1, totalRequests: -1, dailyTokens: -1, totalTokens: -1 },
      },
    });
    expect(created.key.startsWith('taco-')).toBe(true);
    expect(persistedCount).toBeGreaterThan(0);

    // Auth distinguishes admin master key vs guest key vs invalid
    expect(store.authenticate(['master-key-123456'], 'master-key-123456')?.kind).toBe('ADMIN');
    expect(store.authenticate([created.key], 'master-key-123456')?.callerName).toBe('小明');
    expect(store.authenticate(['wrong-key'], 'master-key-123456')).toBeNull();

    // Disallowed model rejected
    expect(store.isModelAllowed(created, 'gemini-3.8-flash')).toBe(false);
    expect(store.isModelAllowed(created, 'gemini-4-hydrogen')).toBe(true);
    const blockedModel = store.reserveRequest(created, 'gemini-3.8-flash');
    expect(blockedModel.ok).toBe(false);
    if (!blockedModel.ok) expect(blockedModel.status).toBe(403);

    // Per-model concurrent reservation prevents overshooting 4C daily=1
    const r1 = store.reserveRequest(created, 'gemini-4-carbon');
    expect(r1.ok).toBe(true);
    const r2Concurrent = store.reserveRequest(created, 'gemini-4-carbon');
    expect(r2Concurrent.ok).toBe(false);
    if (!r2Concurrent.ok) expect(r2Concurrent.status).toBe(429);

    // Finish r1 with 4,000 tokens
    if (r1.ok) store.finishReservation(r1.reservation, true, 4_000);

    // 4C is now exhausted for today, but 4H still has 1 request left in global daily=2
    const r4cAgain = store.reserveRequest(created, 'gemini-4-carbon');
    expect(r4cAgain.ok).toBe(false);

    const r4h = store.reserveRequest(created, 'gemini-4-hydrogen');
    expect(r4h.ok).toBe(true);
    if (r4h.ok) store.finishReservation(r4h.reservation, true, 2_000);

    // Now global dailyRequests (2/2) is exhausted
    const rDailyExhausted = store.reserveRequest(created, 'gemini-4-hydrogen');
    expect(rDailyExhausted.ok).toBe(false);
    if (!rDailyExhausted.ok) expect(rDailyExhausted.status).toBe(429);

    // Admin bumps daily quota +2 -> succeeds again, then resetting today clears daily count
    store.adjustQuota(created.id, { addDailyRequests: 2 });
    const rAfterBump = store.reserveRequest(created, 'gemini-4-hydrogen');
    expect(rAfterBump.ok).toBe(true);
    if (rAfterBump.ok) store.finishReservation(rAfterBump.reservation, false, 0); // uncharged error refunds slot

    // Expiry check
    store.update(created.id, { expiresAt: Date.now() - 1_000 });
    const rExpired = store.reserveRequest(created, 'gemini-4-hydrogen');
    expect(rExpired.ok).toBe(false);
    if (!rExpired.ok) expect(rExpired.status).toBe(403);
  });

  it('supports public Host/CORS, filtered /v1/models, /v1/quota self-check, and guest portal on LocalGateway', async () => {
    const http = await import('http');
    const zlib = await import('zlib');
    const { isAllowedRequestHost, LocalGateway } = await import('../src/gateway/localGateway');
    const { PlaygroundClient } = await import('../src/gateway/playgroundClient');
    const { ShareKeyStore } = await import('../src/gateway/shareStore');
    const {
      defaultGatewayConfig,
      GatewayState,
      InvocationStore,
      ModelQuotaStore,
      RawTrafficStore,
      RuntimeLogStore,
    } = await import('../src/gateway/stores');
    const { renderGuestPortalHtml } = await import('../src/lite/guestPortal');

    // Host guard checks
    expect(isAllowedRequestHost('evil.example.com', 18090, false, true, false, [], false)).toBe(false);
    expect(isAllowedRequestHost('taco-demo.trycloudflare.com', 18090, false, true, true, [], false)).toBe(true);
    expect(isAllowedRequestHost('taco.mydomain.com', 18090, false, true, true, ['taco.mydomain.com'], false)).toBe(true);
    expect(isAllowedRequestHost('other.mydomain.com', 18090, false, true, true, ['taco.mydomain.com'], false)).toBe(false);

    // Mock upstream returning a valid non-stream response with 123 total tokens
    const wireFrame = [[[[[[null, 'hello from taco pot']], 'model'], 1]], null, [100, 23, 123], null, [null, 0], null, null, 'resp_taco'];
    const gzBody = zlib.gzipSync(`)]}'\n[[${JSON.stringify(wireFrame)}]]`);
    const upstreamSrv = http.createServer((req, res) => {
      req.resume();
      if (req.url?.endsWith('/GetAiStudioBenefitTier')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(`)]}'\n[2]`);
        return;
      }
      if (req.url?.endsWith('/ListModels')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(`)]}'\n[[]]`);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json+protobuf', 'Content-Encoding': 'gzip' });
      res.end(gzBody);
    });
    await new Promise<void>((resolve) => upstreamSrv.listen(0, '127.0.0.1', () => resolve()));
    const upPort = (upstreamSrv.address() as any).port;

    const gwPort = 29080 + Math.floor(Math.random() * 1000);
    const cfg = {
      ...defaultGatewayConfig(),
      port: gwPort,
      ipv6Loopback: false,
      apiKey: 'admin-master-secret-key',
    };
    const acc = {
      id: 'acc-taco',
      label: '塔可主力号',
      profileId: 'acc-taco',
      enabled: true,
      signedIn: true,
      email: 'taco@example.com',
      authUser: 0,
      tier: 'ULTRA' as const,
      revision: 'rev-1',
      verification: null,
      loginRequired: false,
      successes: 0,
      failures: 0,
      cooldowns: {},
      cooldownClearedAt: 0,
      models: null,
      storedCookies: [],
    };
    const state = new GatewayState({ config: cfg, accounts: [acc], regionPause: null }, () => {});
    const logs = new RuntimeLogStore();
    const invocations = new InvocationStore();
    const captures = new RawTrafficStore();
    const quotas = new ModelQuotaStore();
    const shareKeys = new ShareKeyStore();
    const guestKey = shareKeys.create({
      name: '好友小红',
      dailyRequests: 1,
      allowedModels: ['gemini-4-hydrogen'],
    });

    const signer = {
      isEditing: () => false,
      supportsAccount: () => true,
      material: async () => new SessionMaterial('SAPISID=sap-taco', '', 0, 'Chrome/136', 'AIzaTest'),
      sign: async () => ({
        proof: '!proof-taco',
        session: new SessionMaterial('SAPISID=sap-taco', '', 0, 'Chrome/136', 'AIzaTest'),
      }),
      acceptCookies: async () => {},
    };

    const client = new PlaygroundClient(state, signer, logs, captures, quotas, `http://127.0.0.1:${upPort}`);
    const gateway = new LocalGateway(state, client, invocations, logs, captures, shareKeys, {
      brandName: '塔可小锅饭',
      isPublicEnabled: () => true,
      allowedPublicHosts: () => ['taco.example.com'],
      renderGuestPortal: () => renderGuestPortalHtml('塔可小锅饭'),
    });

    const rawHttpRequest = (
      method: string,
      reqPath: string,
      headers: Record<string, string>,
      body?: string,
    ): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> =>
      new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port: gwPort, method, path: reqPath, headers }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        });
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
      });

    try {
      await gateway.start();

      // 1. Public Cloudflare Host serves safe guest portal HTML on GET /
      const portalRes = await rawHttpRequest('GET', '/', { Host: 'sweet-taco.trycloudflare.com' });
      expect(portalRes.status).toBe(200);
      expect(portalRes.body).toContain('塔可小锅饭');
      expect(portalRes.body).toContain('/v1/quota');

      // 2. Guest GET /v1/models only exposes authorized model (pg-gemini-4-hydrogen)
      const modelsRes = await rawHttpRequest('GET', '/v1/models', {
        Host: 'taco.example.com',
        Origin: 'https://chat.cherry.app',
        Authorization: `Bearer ${guestKey.key}`,
      });
      expect(modelsRes.status).toBe(200);
      expect(modelsRes.headers['access-control-allow-origin']).toBe('https://chat.cherry.app');
      const modelsJson = JSON.parse(modelsRes.body);
      expect(modelsJson.data.map((m: any) => m.id)).toEqual([
        'pg-gemini-4-hydrogen',
        'pg-gemini-4-hydrogen-抗截断',
        'pg-gemini-4-hydrogen-假流式',
      ]);

      // 3. Guest chat completion succeeds once, attributes callerName, and charges 1 req + 123 tokens
      const chat1 = await rawHttpRequest(
        'POST',
        '/v1/chat/completions',
        {
          Host: 'sweet-taco.trycloudflare.com',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${guestKey.key}`,
        },
        JSON.stringify({
          model: 'pg-gemini-4-hydrogen',
          stream: false,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      );
      expect(chat1.status).toBe(200);
      expect(JSON.parse(chat1.body).choices[0].message.content).toBe('hello from taco pot');
      expect(invocations.list()[0].callerName).toBe('好友小红');
      expect(invocations.list()[0].callerKeyId).toBe(guestKey.id);

      // 4. Guest self-service /v1/quota reflects exact usage (1/1 req, 123 tokens) and recentLogs
      const quotaRes = await rawHttpRequest('GET', '/v1/quota', {
        Host: 'sweet-taco.trycloudflare.com',
        Authorization: `Bearer ${guestKey.key}`,
      });
      expect(quotaRes.status).toBe(200);
      const qJson = JSON.parse(quotaRes.body);
      expect(qJson.name).toBe('好友小红');
      expect(qJson.usage.todayRequests).toBe(1);
      expect(qJson.usage.todayTokens).toBe(123);
      expect(qJson.recentLogs).toHaveLength(1);
      expect(qJson.recentLogs[0].httpStatus).toBe(200);
      expect(qJson.recentLogs[0].inputTokens).toBe(100);
      expect(qJson.recentLogs[0].outputTokens).toBe(23);

      // 5. Second request from same guest is rejected with HTTP 429 (dailyRequests=1 exhausted)
      const chat2 = await rawHttpRequest(
        'POST',
        '/v1/chat/completions',
        {
          Host: 'sweet-taco.trycloudflare.com',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${guestKey.key}`,
        },
        JSON.stringify({
          model: 'pg-gemini-4-hydrogen',
          stream: false,
          messages: [{ role: 'user', content: 'second try' }],
        }),
      );
      expect(chat2.status).toBe(429);

      // 6. Parent key with allowSubShare can split a temporary sub-key via POST /v1/quota/subkey and revoke it
      const parentKey = shareKeys.create({
        name: '车友主力',
        maxConcurrency: 1,
        allowSubShare: true,
        allowedModels: ['gemini-4-carbon'],
        modelLimits: { 'gemini-4-carbon': { dailyRequests: 30 } },
      });
      const subCreateRes = await rawHttpRequest(
        'POST',
        '/v1/quota/subkey',
        {
          Host: 'sweet-taco.trycloudflare.com',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${parentKey.key}`,
        },
        JSON.stringify({ name: '临时朋友', modelQuotas: { 'gemini-4-carbon': 20 }, maxConcurrency: 1 }),
      );
      expect(subCreateRes.status).toBe(200);
      const subCreated = JSON.parse(subCreateRes.body).subKey;
      expect(subCreated.parentKeyId).toBe(parentKey.id);

      // Parent only has 10 left now (30 - 20 allocated) -> trying to split 15 more fails with 400
      const subOverflow = await rawHttpRequest(
        'POST',
        '/v1/quota/subkey',
        {
          Host: 'sweet-taco.trycloudflare.com',
          'Content-Type': 'application/json',
          Authorization: `Bearer ${parentKey.key}`,
        },
        JSON.stringify({ name: '超额分', modelQuotas: { 'gemini-4-carbon': 15 } }),
      );
      expect(subOverflow.status).toBe(400);

      // Parent revokes sub-key via DELETE /v1/quota/subkey -> quota returns immediately
      const subDel = await rawHttpRequest('DELETE', `/v1/quota/subkey?id=${encodeURIComponent(subCreated.id)}`, {
        Host: 'sweet-taco.trycloudflare.com',
        Authorization: `Bearer ${parentKey.key}`,
      });
      expect(subDel.status).toBe(200);
      expect(shareKeys.get(subCreated.id)).toBeUndefined();
    } finally {
      await gateway.stop().catch(() => {});
      await new Promise<void>((resolve) => upstreamSrv.close(() => resolve()));
    }
  });

  it('enforces per-key maxConcurrency and purges expired keys cleanly', async () => {
    const { ShareKeyStore } = await import('../src/gateway/shareStore');
    const store = new ShareKeyStore();
    const k1 = store.create({ name: '并发1', maxConcurrency: 1, allowedModels: ['gemini-4-hydrogen'] });
    const kExp = store.create({ name: '已过期号', expiresAt: Date.now() - 5_000 });

    const r1 = store.reserveRequest(k1, 'gemini-4-hydrogen');
    expect(r1.ok).toBe(true);
    const r2 = store.reserveRequest(k1, 'gemini-4-hydrogen');
    expect(r2.ok).toBe(false);
    if (!r2.ok) {
      expect(r2.status).toBe(429);
      expect(r2.message).toContain('并发');
    }
    if (r1.ok) store.finishReservation(r1.reservation, true, 100);

    // After finishing, slot frees up
    const r3 = store.reserveRequest(k1, 'gemini-4-hydrogen');
    expect(r3.ok).toBe(true);
    if (r3.ok) store.finishReservation(r3.reservation, false, 0);

    // Purge expired removes only kExp
    expect(store.purgeExpired()).toBe(1);
    expect(store.get(kExp.id)).toBeUndefined();
    expect(store.get(k1.id)).toBeDefined();
  });
});

describe('WorkBuddy Proxy Integration & Multi-Upstream Routing', () => {
  it('preserves WorkBuddy model IDs in canonicalUpstreamModel and canonicalDisplayModel', async () => {
    const { canonicalDisplayModel, canonicalUpstreamModel } = await import('../src/gateway/catalog');
    expect(canonicalUpstreamModel('pg-gemini-4-carbon-high')).toBe('gemini-4-carbon');
    expect(canonicalDisplayModel('gemini-4-carbon')).toBe('pg-gemini-4-carbon');

    expect(canonicalUpstreamModel('cn:claude-sonnet-4-6')).toBe('cn:claude-sonnet-4-6');
    expect(canonicalDisplayModel('cn:claude-sonnet-4-6')).toBe('cn:claude-sonnet-4-6');
    expect(canonicalUpstreamModel('wb-global:gpt-5.4-high')).toBe('global:gpt-5.4-high');
    expect(canonicalDisplayModel('wb-global:gpt-5.4-high')).toBe('global:gpt-5.4-high');
  });

  it('imports WorkBuddy auth JSON files, lists local accounts, and deletes them cleanly', async () => {
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const { WorkBuddyManager } = await import('../src/lite/workbuddyManager');
    const { defaultWorkBuddyConfig, RuntimeLogStore } = await import('../src/gateway/stores');

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'taco-wb-test-'));
    const dataDir = path.join(tmpRoot, 'data');
    try {
      const logs = new RuntimeLogStore();
      const mgr = new WorkBuddyManager(tmpRoot, dataDir, logs);
      const cfg = defaultWorkBuddyConfig();

      const res = await mgr.importAuthJson(
        JSON.stringify([
          { accessToken: 'tok-cn-1', refreshToken: 'ref-cn-1', uid: 'u1001', nickname: '测试国内号', realm: 'cn' },
          { access_token: 'tok-gl-2', refresh_token: 'ref-gl-2', uid: 'u2002', domain: 'www.workbuddy.ai', nickname: 'GlobalPro' },
        ]),
        cfg,
      );
      expect(res.imported).toBe(2);

      const st1 = mgr.status(cfg);
      expect(st1.totalAccounts).toBe(2);
      expect(st1.accounts.find((a) => a.uid === 'u1001')?.realm).toBe('cn');
      expect(st1.accounts.find((a) => a.uid === 'u2002')?.realm).toBe('global');

      await mgr.accountAction('u1001', 'delete', cfg);
      const st2 = mgr.status(cfg);
      expect(st2.totalAccounts).toBe(1);
      expect(st2.accounts[0].uid).toBe('u2002');

      // Verify saved auth file uses official workbuddy2api nested camelCase schema
      const savedPath = path.join(mgr.authDir, 'workbuddy-u2002.json');
      const savedDoc = JSON.parse(fs.readFileSync(savedPath, 'utf8'));
      expect(savedDoc.auth.accessToken).toBe('tok-gl-2');
      expect(savedDoc.auth.refreshToken).toBe('ref-gl-2');
      expect(savedDoc.auth.realm).toBe('global');
      expect(savedDoc.account.uid).toBe('u2002');
      expect(savedDoc.account.nickname).toBe('GlobalPro');

      // Verify legacy snake_case file auto-migrates on migrateLegacyAuthFiles()
      const legacyPath = path.join(mgr.authDir, 'workbuddy-legacy1.json');
      fs.writeFileSync(
        legacyPath,
        JSON.stringify({ access_token: 'legacy-at', refresh_token: 'legacy-rt', uid: 'legacy1', realm: 'cn', nickname: '老凭证' }),
        'utf8',
      );
      expect(mgr.migrateLegacyAuthFiles()).toBe(1);
      const migratedDoc = JSON.parse(fs.readFileSync(legacyPath, 'utf8'));
      expect(migratedDoc.auth.accessToken).toBe('legacy-at');
      expect(migratedDoc.account.uid).toBe('legacy1');
      expect(migratedDoc.account.nickname).toBe('老凭证');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('enforces wb:* wildcard permission and shared WorkBuddy daily quota across models', async () => {
    const { ShareKeyStore } = await import('../src/gateway/shareStore');
    const store = new ShareKeyStore();
    const k = store.create({
      name: 'WB全享好友',
      allowedModels: ['wb:*'],
      modelLimits: { 'wb:*': { dailyRequests: 2 } },
    });

    // Gemini blocked, any WorkBuddy model allowed
    expect(store.isModelAllowed(k, 'gemini-4-carbon')).toBe(false);
    expect(store.isModelAllowed(k, 'cn:claude-sonnet-4-6')).toBe(true);
    expect(store.isModelAllowed(k, 'global:gpt-5.4')).toBe(true);

    // Call 1 (cn:claude-sonnet-4-6) + Call 2 (global:gpt-5.4) share the wb:* cap of 2
    const r1 = store.reserveRequest(k, 'cn:claude-sonnet-4-6');
    expect(r1.ok).toBe(true);
    if (r1.ok) store.finishReservation(r1.reservation, true, 120);

    const r2 = store.reserveRequest(k, 'global:gpt-5.4');
    expect(r2.ok).toBe(true);
    if (r2.ok) store.finishReservation(r2.reservation, true, 80);

    // Summary aggregates wb:* usage without double-counting todayRequests
    const sum = store.summaries()[0];
    expect(sum.todayRequests).toBe(2);
    expect(sum.todayByModel['wb:*']?.requests).toBe(2);
    expect(sum.todayByModel['wb:*']?.tokens).toBe(200);

    // Call 3 hits shared WorkBuddy daily limit -> 429
    const r3 = store.reserveRequest(k, 'cn:deepseek-v3');
    expect(r3.ok).toBe(false);
    if (!r3.ok) {
      expect(r3.status).toBe(429);
      expect(r3.message).toContain('WorkBuddy');
    }
  });

  it('merges WorkBuddy models, enforces ShareKey quotas, streams SSE usage, and charges quota on upstream error', async () => {
    const fs = await import('fs');
    const http = await import('http');
    const os = await import('os');
    const path = await import('path');
    const { LocalGateway } = await import('../src/gateway/localGateway');
    const { PlaygroundClient } = await import('../src/gateway/playgroundClient');
    const { ShareKeyStore } = await import('../src/gateway/shareStore');
    const { WorkBuddyManager } = await import('../src/lite/workbuddyManager');
    const {
      defaultGatewayConfig,
      defaultWorkBuddyConfig,
      GatewayState,
      InvocationStore,
      ModelQuotaStore,
      RawTrafficStore,
      RuntimeLogStore,
    } = await import('../src/gateway/stores');

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'taco-wb-e2e-'));
    let receivedModels: string[] = [];
    let forceUpstreamError = false;

    const mockWbSrv = http.createServer((req, res) => {
      if (req.url === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-Service': 'workbuddy2api' });
        res.end(JSON.stringify({ healthy: 1, total: 1, service: 'workbuddy2api', realm_servable: { cn: true, global: true } }));
        return;
      }
      if (req.headers.authorization !== 'Bearer wb-secret-key') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'invalid api key' } }));
        return;
      }
      if (req.url === '/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ total: 1, healthy: 1, cooling: 0, disabled: 0, in_flight_full: 0, sticky_sessions: 0, accounts: [] }));
        return;
      }
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            object: 'list',
            data: [
              { id: 'cn:claude-sonnet-4-6', object: 'model', owned_by: 'workbuddy', credits: 'x0.25', vendor: 'anthropic' },
              { id: 'global:gpt-5.4', object: 'model', owned_by: 'workbuddy', credits: 'x0.50', vendor: 'openai' },
            ],
          }),
        );
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          receivedModels.push(parsed.model);
          if (forceUpstreamError) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'WorkBuddy pool busy' } }));
            return;
          }
          if (parsed.stream) {
            res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
            res.write(`data: ${JSON.stringify({ id: 'wb1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'Hello WB!' } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ id: 'wb1', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 40, completion_tokens: 12, total_tokens: 52 } })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              id: 'wb-json-1',
              object: 'chat.completion',
              model: parsed.model,
              choices: [{ index: 0, message: { role: 'assistant', content: 'Hi from WorkBuddy' }, finish_reason: 'stop' }],
              usage: { prompt_tokens: 30, completion_tokens: 15, total_tokens: 45 },
            }),
          );
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockWbSrv.listen(0, '127.0.0.1', () => resolve()));
    const wbPort = (mockWbSrv.address() as any).port;
    const gwPort = 32080 + Math.floor(Math.random() * 5000);

    const wbCfg = {
      ...defaultWorkBuddyConfig(),
      enabled: true,
      mode: 'EXTERNAL' as const,
      externalUrl: `http://127.0.0.1:${wbPort}`,
      externalApiKey: 'wb-secret-key',
    };
    const cfg = {
      ...defaultGatewayConfig(),
      port: gwPort,
      ipv6Loopback: false,
      apiKey: 'admin-master-wb',
      workbuddy: wbCfg,
    };
    const state = new GatewayState({ config: cfg, accounts: [], regionPause: null }, () => {});
    const logs = new RuntimeLogStore();
    const invocations = new InvocationStore();
    const captures = new RawTrafficStore();
    const quotas = new ModelQuotaStore();
    const shareKeys = new ShareKeyStore();
    const wbMgr = new WorkBuddyManager(tmpRoot, path.join(tmpRoot, 'data'), logs);

    const dummySigner = {
      isEditing: () => false,
      supportsAccount: () => true,
      material: async () => {
        throw new Error('unused');
      },
      sign: async () => {
        throw new Error('unused');
      },
      acceptCookies: async () => {},
    };
    const upstream = new PlaygroundClient(state, dummySigner, logs, captures, quotas);
    const gateway = new LocalGateway(state, upstream, invocations, logs, captures, shareKeys, {
      workbuddy: wbMgr.createGatewayBridge(() => state.snapshot.config.workbuddy ?? wbCfg),
    });

    try {
      await wbMgr.start(wbCfg);
      await gateway.start();

      // 1. Admin /v1/models merges Playground + WorkBuddy models
      const adminModels = await fetch(`http://127.0.0.1:${gwPort}/v1/models`, {
        headers: { Authorization: 'Bearer admin-master-wb' },
      });
      expect(adminModels.status).toBe(200);
      const adminList = (await adminModels.json()).data as Array<{ id: string; owned_by: string }>;
      expect(adminList.some((m) => m.id === 'pg-gemini-4-hydrogen')).toBe(true);
      expect(adminList.some((m) => m.id === 'cn:claude-sonnet-4-6' && m.owned_by === 'workbuddy')).toBe(true);
      expect(adminList.some((m) => m.id === 'global:gpt-5.4' && m.owned_by === 'workbuddy')).toBe(true);

      // 2. Guest Key limited to cn:claude-sonnet-4-6 (dailyRequests=2, errors also consume quota — no refund)
      const guest = shareKeys.create({
        name: 'WB好友',
        dailyRequests: 2,
        refundOnUpstreamError: true, // ignored: refund-on-error is disabled globally
        allowedModels: ['cn:claude-sonnet-4-6'],
      });
      expect(guest.refundOnUpstreamError).toBe(false);

      const guestModels = await fetch(`http://127.0.0.1:${gwPort}/v1/models`, {
        headers: { Authorization: `Bearer ${guest.key}` },
      });
      expect(guestModels.status).toBe(200);
      const guestIds = ((await guestModels.json()).data as Array<{ id: string }>).map((m) => m.id);
      expect(guestIds).toEqual([
        'cn:claude-sonnet-4-6',
        'cn:claude-sonnet-4-6-抗截断',
        'cn:claude-sonnet-4-6-假流式',
      ]);

      // 3. Upstream error STILL charges guest quota (错退已取消)
      forceUpstreamError = true;
      const errResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.key}` },
        body: JSON.stringify({ model: 'cn:claude-sonnet-4-6', stream: false, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(errResp.status).toBe(503);
      expect(shareKeys.summaries()[0].todayRequests).toBe(1);

      // 4. Successful non-stream call charges 1 more request (total=2) & 45 tokens
      forceUpstreamError = false;
      const okResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.key}` },
        body: JSON.stringify({ model: 'cn:claude-sonnet-4-6', stream: false, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(okResp.status).toBe(200);
      const okBody = await okResp.json();
      expect(okBody.choices[0].message.content).toBe('Hi from WorkBuddy');
      expect(shareKeys.summaries()[0].todayRequests).toBe(2);
      expect(shareKeys.summaries()[0].todayTokens).toBe(45);
      expect(invocations.list()[0].accountLabel).toBe('WorkBuddy');
      expect(invocations.list()[0].totalTokens).toBe(45);

      // 5. Third call hits dailyRequests=2 -> HTTP 429
      const overResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.key}` },
        body: JSON.stringify({ model: 'cn:claude-sonnet-4-6', stream: false, messages: [{ role: 'user', content: 'again' }] }),
      });
      expect(overResp.status).toBe(429);

      // 6. Admin streaming SSE call with wb- alias strips prefix and captures SSE usage tokens
      const sseResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin-master-wb' },
        body: JSON.stringify({ model: 'wb-global:gpt-5.4', stream: true, messages: [{ role: 'user', content: 'stream' }] }),
      });
      expect(sseResp.status).toBe(200);
      const sseText = await sseResp.text();
      expect(sseText).toContain('Hello WB!');
      expect(sseText).toContain('[DONE]');
      expect(receivedModels[receivedModels.length - 1]).toBe('global:gpt-5.4');
      expect(invocations.list()[0].totalTokens).toBe(52);
      expect(invocations.list()[0].inputTokens).toBe(40);
      expect(invocations.list()[0].outputTokens).toBe(12);
    } finally {
      await wbMgr.stop().catch(() => {});
      await gateway.stop().catch(() => {});
      await new Promise<void>((resolve) => mockWbSrv.close(() => resolve()));
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('streams real-time per-key balance updates via /v1/quota/stream and renders valid guest portal JS', async () => {
    const http = await import('http');
    const { LocalGateway } = await import('../src/gateway/localGateway');
    const { PlaygroundClient } = await import('../src/gateway/playgroundClient');
    const { ShareKeyStore } = await import('../src/gateway/shareStore');
    const { renderGuestPortalHtml } = await import('../src/lite/guestPortal');
    const {
      defaultGatewayConfig,
      GatewayState,
      InvocationStore,
      ModelQuotaStore,
      RawTrafficStore,
      RuntimeLogStore,
    } = await import('../src/gateway/stores');

    // 1. Validate inline <script> inside guestPortal HTML compiles with zero syntax errors
    const html = renderGuestPortalHtml('塔可小锅饭');
    const scriptMatch = /<script>([\s\S]*?)<\/script>/.exec(html);
    expect(scriptMatch).not.toBeNull();
    expect(() => new Function(scriptMatch![1])).not.toThrow();

    // 2. Test live SSE /v1/quota/stream push on quota consumption & revocation
    const gwPort = 34080 + Math.floor(Math.random() * 5000);
    const cfg = { ...defaultGatewayConfig(), port: gwPort, ipv6Loopback: false, apiKey: 'admin-sse' };
    const state = new GatewayState({ config: cfg, accounts: [], regionPause: null }, () => {});
    const logs = new RuntimeLogStore();
    const invocations = new InvocationStore();
    const captures = new RawTrafficStore();
    const quotas = new ModelQuotaStore();
    const shareKeys = new ShareKeyStore();
    const dummySigner = {
      isEditing: () => false,
      supportsAccount: () => true,
      material: async () => { throw new Error('unused'); },
      sign: async () => { throw new Error('unused'); },
      acceptCookies: async () => {},
    };
    const upstream = new PlaygroundClient(state, dummySigner, logs, captures, quotas);
    const gateway = new LocalGateway(state, upstream, invocations, logs, captures, shareKeys, {
      brandName: '塔可小锅饭',
      renderGuestPortal: () => renderGuestPortalHtml('塔可小锅饭'),
    });

    const guest = shareKeys.create({
      name: '实时看余额好友',
      allowedModels: ['gemini-4-carbon', 'wb:*'],
      modelLimits: {
        'gemini-4-carbon': { dailyRequests: 30 },
        'wb:*': { dailyRequests: 50 },
      },
    });

    try {
      await gateway.start();

      // Personal /u/<key> path renders the guest portal HTML
      const pageResp = await fetch(`http://127.0.0.1:${gwPort}/u/${encodeURIComponent(guest.key)}`);
      expect(pageResp.status).toBe(200);
      expect(await pageResp.text()).toContain('EventSource');

      // Connect SSE /v1/quota/stream and observe initial + live updated quota event
      const events: Array<{ event: string; data: any }> = [];
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('SSE timeout')), 5000);
        const req = http.get(
          `http://127.0.0.1:${gwPort}/v1/quota/stream?key=${encodeURIComponent(guest.key)}`,
          (res) => {
            expect(res.statusCode).toBe(200);
            let buf = '';
            res.on('data', (chunk: Buffer) => {
              buf += chunk.toString('utf8');
              const frames = buf.split('\n\n');
              buf = frames.pop() || '';
              for (const frame of frames) {
                const evLine = frame.split('\n').find((l) => l.startsWith('event: '));
                const dataLine = frame.split('\n').find((l) => l.startsWith('data: '));
                if (evLine && dataLine) {
                  events.push({
                    event: evLine.slice(7).trim(),
                    data: JSON.parse(dataLine.slice(6).trim()),
                  });
                }
              }
              if (events.length === 1) {
                // Trigger a real usage change on this key -> should push 2nd SSE event automatically
                const r = shareKeys.reserveRequest(guest, 'cn:claude-sonnet-4-6');
                if (r.ok) shareKeys.finishReservation(r.reservation, true, 321);
              } else if (events.length >= 2) {
                clearTimeout(timer);
                req.destroy();
                resolve();
              }
            });
          },
        );
        req.on('error', (err) => {
          if (events.length >= 2) return;
          clearTimeout(timer);
          reject(err);
        });
      });

      expect(events[0].event).toBe('quota');
      expect(events[0].data.workbuddySummary.enabled).toBe(true);
      expect(events[0].data.workbuddySummary.dailyLimitRequests).toBe(50);
      expect(events[0].data.workbuddySummary.todayRequests).toBe(0);

      expect(events[1].event).toBe('quota');
      expect(events[1].data.workbuddySummary.todayRequests).toBe(1);
      expect(events[1].data.workbuddySummary.todayTokens).toBe(321);
      expect(events[1].data.usage.todayRequests).toBe(1);
    } finally {
      await gateway.stop().catch(() => {});
    }
  });

  it('emits SSE keep-alive heartbeats during slow TTFT, charges quota if upstream fails after heartbeat, distinguishes 499, and supports bare routes', async () => {
    const http = await import('http');
    const fs = await import('fs');
    const os = await import('os');
    const path = await import('path');
    const { LocalGateway } = await import('../src/gateway/localGateway');
    const { PlaygroundClient } = await import('../src/gateway/playgroundClient');
    const { ShareKeyStore } = await import('../src/gateway/shareStore');
    const { WorkBuddyManager } = await import('../src/lite/workbuddyManager');
    const {
      defaultGatewayConfig,
      defaultWorkBuddyConfig,
      GatewayState,
      InvocationStore,
      ModelQuotaStore,
      RawTrafficStore,
      RuntimeLogStore,
    } = await import('../src/gateway/stores');

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'taco-ka-'));
    let mode: 'SLOW_OK' | 'SLOW_ERR' | 'HANG' = 'SLOW_OK';

    const mockWbSrv = http.createServer((req, res) => {
      if (req.url === '/healthz') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'X-Service': 'workbuddy2api' });
        res.end(JSON.stringify({ healthy: 1, total: 1, service: 'workbuddy2api', realm_servable: { cn: true, global: false } }));
        return;
      }
      if (req.url === '/status') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ total: 1, healthy: 1, cooling: 0, disabled: 0, accounts: [] }));
        return;
      }
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'cn:slow-model', object: 'model', owned_by: 'workbuddy' }] }));
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/chat/completions') {
        req.resume();
        if (mode === 'SLOW_OK') {
          setTimeout(() => {
            res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
            res.write(`data: ${JSON.stringify({ id: 'ka1', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'Survived 100s!' } }] })}\n\n`);
            res.write(`data: ${JSON.stringify({ id: 'ka1', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
            res.write('data: [DONE]\n\n');
            res.end();
          }, 190);
        } else if (mode === 'SLOW_ERR') {
          setTimeout(() => {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'Delayed upstream 503' } }));
          }, 140);
        } else {
          // HANG until response socket closes (not req.close, which fires right after POST body finishes)
          res.on('close', () => {
            if (!res.writableEnded) res.end();
          });
        }
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockWbSrv.listen(0, '127.0.0.1', () => resolve()));
    const wbPort = (mockWbSrv.address() as any).port;
    const gwPort = 39080 + Math.floor(Math.random() * 5000);

    const wbCfg = {
      ...defaultWorkBuddyConfig(),
      enabled: true,
      mode: 'EXTERNAL' as const,
      externalUrl: `http://127.0.0.1:${wbPort}`,
      externalApiKey: '',
    };
    const cfg = { ...defaultGatewayConfig(), port: gwPort, ipv6Loopback: false, apiKey: 'admin-ka', workbuddy: wbCfg };
    const state = new GatewayState({ config: cfg, accounts: [], regionPause: null }, () => {});
    const logs = new RuntimeLogStore();
    const invocations = new InvocationStore();
    const captures = new RawTrafficStore();
    const quotas = new ModelQuotaStore();
    const shareKeys = new ShareKeyStore();
    const wbMgr = new WorkBuddyManager(tmpRoot, path.join(tmpRoot, 'data'), logs);
    const dummySigner = {
      isEditing: () => false,
      supportsAccount: () => true,
      material: async () => { throw new Error('unused'); },
      sign: async () => { throw new Error('unused'); },
      acceptCookies: async () => {},
    };
    const upstream = new PlaygroundClient(state, dummySigner, logs, captures, quotas);
    const gateway = new LocalGateway(state, upstream, invocations, logs, captures, shareKeys, {
      workbuddy: wbMgr.createGatewayBridge(() => state.snapshot.config.workbuddy ?? wbCfg),
      sseKeepAliveDelayMs: 50,
      sseKeepAliveIntervalMs: 60,
    });

    const guest = shareKeys.create({
      name: '保活测试友',
      dailyRequests: 5,
      refundOnUpstreamError: true,
      allowedModels: ['wb:*'],
    });

    try {
      await wbMgr.start(wbCfg);
      await gateway.start();

      // 1. Bare /models route (without /v1) works!
      const bareModels = await fetch(`http://127.0.0.1:${gwPort}/models`, {
        headers: { Authorization: `Bearer ${guest.key}` },
      });
      expect(bareModels.status).toBe(200);
      const bareList = (await bareModels.json()).data as Array<{ id: string }>;
      expect(bareList.map((m) => m.id)).toEqual([
        'cn:slow-model',
        'cn:slow-model-抗截断',
        'cn:slow-model-假流式',
      ]);

      // 2. Bare /chat/completions with slow TTFT receives : keep-alive before real SSE content and charges 1 request
      mode = 'SLOW_OK';
      const slowOk = await fetch(`http://127.0.0.1:${gwPort}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.key}` },
        body: JSON.stringify({ model: 'cn:slow-model', stream: true, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(slowOk.status).toBe(200);
      const okText = await slowOk.text();
      expect(okText).toContain(': keep-alive\n\n');
      expect(okText.indexOf(': keep-alive')).toBeLessThan(okText.indexOf('Survived 100s!'));
      expect(shareKeys.summaries()[0].todayRequests).toBe(1);

      // 3. Delayed 503 AFTER keep-alive header charges quota (no refund-on-error: todayRequests becomes 2!)
      mode = 'SLOW_ERR';
      const slowErr = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.key}` },
        body: JSON.stringify({ model: 'cn:slow-model', stream: true, messages: [{ role: 'user', content: 'fail' }] }),
      });
      expect(slowErr.status).toBe(200);
      const errText = await slowErr.text();
      expect(errText).toContain(': keep-alive\n\n');
      expect(errText).toContain('Delayed upstream 503');
      expect(shareKeys.summaries()[0].todayRequests).toBe(2);
      expect(invocations.list()[0].httpStatus).toBe(503);

      // 4. Client disconnect AFTER keep-alive headers logs specific 499 detail and still charges quota (todayRequests becomes 3!)
      mode = 'HANG';
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 90);
      await (async () => {
        const resp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.key}` },
          body: JSON.stringify({ model: 'cn:slow-model', stream: true, messages: [{ role: 'user', content: 'hang' }] }),
          signal: ac.signal,
        });
        await resp.text();
      })().catch(() => {});
      await new Promise((r) => setTimeout(r, 100));
      expect(invocations.list()[0].httpStatus).toBe(499);
      expect(invocations.list()[0].error).toBe('客户端中断（未收到首字）');
      expect(shareKeys.summaries()[0].todayRequests).toBe(3);
    } finally {
      await wbMgr.stop().catch(() => {});
      await gateway.stop().catch(() => {});
      await new Promise<void>((resolve) => mockWbSrv.close(() => resolve()));
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('batch creates unique Taco ShareKeys in a single persist call', async () => {
    const { ShareKeyStore } = await import('../src/gateway/shareStore');
    let persistCalls = 0;
    const store = new ShareKeyStore([], () => {
      persistCalls++;
    });

    const created = store.createBatch(12, '抽奖4N', {
      allowedModels: ['gemini-4-neon'],
      modelLimits: { 'gemini-4-neon': { dailyRequests: 30 } },
      maxConcurrency: 1,
    });
    expect(created).toHaveLength(12);
    expect(persistCalls).toBe(1);
    expect(created[0].name).toBe('抽奖4N-01');
    expect(created[11].name).toBe('抽奖4N-12');
    const uniqueKeys = new Set(created.map((k) => k.key));
    expect(uniqueKeys.size).toBe(12);
    expect(store.summaries()).toHaveLength(12);
  });

  it('UiAuthManager protects Taco Pot console with scrypt password, signed cookies, and valid login HTML JS', async () => {
    const os = await import('os');
    const fs = await import('fs');
    const path = await import('path');
    const { UiAuthManager, renderUiLoginHtml } = await import('../src/lite/uiAuth');

    const html = renderUiLoginHtml('塔可小锅饭');
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeTruthy();
    expect(() => new Function(scriptMatch![1])).not.toThrow();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taco-ui-auth-'));
    try {
      const mgr = new UiAuthManager(tmpDir, '');
      expect(mgr.isEnabled()).toBe(false);
      mgr.setPassword('test-admin-pass-123');
      expect(mgr.isEnabled()).toBe(true);
      expect(mgr.verifyCredentials('wrong')).toBe(false);
      expect(mgr.verifyCredentials('test-admin-pass-123')).toBe(true);

      const fakeReq: any = { headers: {}, socket: {} };
      expect(mgr.isAuthenticated(fakeReq)).toBe(false);
      const setCookie = mgr.issueSessionCookie(fakeReq);
      const pair = setCookie.split(';')[0];
      expect(mgr.isAuthenticated({ headers: { cookie: pair }, socket: {} } as any)).toBe(true);

      // Single-instance sliding window rate limit without client IP tracking
      expect(mgr.checkRateLimit().allowed).toBe(true);
      for (let i = 0; i < 10; i++) mgr.recordFailure();
      const blocked = mgr.checkRateLimit();
      expect(blocked.allowed).toBe(false);
      expect(blocked.retryAfterSec).toBeGreaterThan(0);
      mgr.clearFailures();
      expect(mgr.checkRateLimit().allowed).toBe(true);

      // Changing password invalidates previously issued cookies
      mgr.setPassword('new-pwd-999');
      expect(mgr.isAuthenticated({ headers: { cookie: pair }, socket: {} } as any)).toBe(false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('per-model gate pauses a single model while letting whitelisted members and admin continue', async () => {
    const { BUILT_IN_MODELS, Catalog } = await import('../src/gateway/catalog');
    const { LocalGateway } = await import('../src/gateway/localGateway');
    const { ShareKeyStore } = await import('../src/gateway/shareStore');
    const {
      defaultGatewayConfig,
      GatewayState,
      InvocationStore,
      ModelQuotaStore,
      RawTrafficStore,
      RuntimeLogStore,
    } = await import('../src/gateway/stores');
    const { renderGuestPortalHtml } = await import('../src/lite/guestPortal');

    // Verify Guest Portal inline JS syntax is valid after paused-gate updates
    const portalHtml = renderGuestPortalHtml('塔可小锅饭');
    const scriptMatch = portalHtml.match(/<script>([\s\S]*?)<\/script>/);
    expect(scriptMatch?.[1]).toBeTruthy();
    expect(() => new Function(scriptMatch![1])).not.toThrow();

    const gwPort = 41080 + Math.floor(Math.random() * 5000);
    const state = new GatewayState(
      {
        config: {
          ...defaultGatewayConfig(),
          port: gwPort,
          apiKey: 'admin-master-gate',
          ipv6Loopback: false,
          publicAccess: {
            mode: 'OFF',
            customBaseUrl: '',
            cfToken: '',
            cfHostname: '',
            cfProtocol: 'http2',
            proxyUrl: '',
            allowAnyPublicHost: false,
            guestPortalEnabled: true,
            autoStartTunnel: false,
            modelGates: {
              'gemini-4-carbon': {
                paused: true,
                whitelistKeyIds: [],
                notice: '4C 临时维护中，仅白名单成员可用',
              },
            },
          },
        },
        accounts: [],
      },
      () => {},
    );

    const logs = new RuntimeLogStore();
    const invocations = new InvocationStore();
    const captures = new RawTrafficStore();
    const quotas = new ModelQuotaStore();
    const shareKeys = new ShareKeyStore();
    const vipKey = shareKeys.create({
      name: '白名单VIP',
      allowedModels: ['gemini-4-carbon', 'gemini-4-neon'],
      modelLimits: {
        'gemini-4-carbon': { dailyRequests: 30 },
        'gemini-4-neon': { dailyRequests: 30 },
      },
    });
    const normalKey = shareKeys.create({
      name: '普通群友',
      allowedModels: ['gemini-4-carbon', 'gemini-4-neon'],
      modelLimits: {
        'gemini-4-carbon': { dailyRequests: 30 },
        'gemini-4-neon': { dailyRequests: 30 },
      },
    });

    await state.update((prev) => ({
      ...prev,
      config: {
        ...prev.config,
        publicAccess: {
          ...prev.config.publicAccess!,
          modelGates: {
            'gemini-4-carbon': {
              paused: true,
              whitelistKeyIds: [vipKey.id],
              notice: '4C 临时维护中，仅白名单成员可用',
            },
          },
        },
      },
    }));

    const fakeUpstream = {
      catalog: () => new Catalog(BUILT_IN_MODELS.map((m) => ({ model: m, accountIds: new Set(['u1']) })), false),
      enable: () => {},
      disable: () => {},
      refresh: async () => {},
      refreshAll: async () => {},
      closeAll: async () => {},
      start: async () => {},
      stop: async () => {},
      generate: async (_spec: any, _wire: any, _catalog: any, _trace: any, _signal: any, emit: any) => {
        await emit({
          parts: [{ kind: 'TEXT', text: 'ok-reply' }],
          usage: { input: 5, output: 5, total: 10 },
          finishReason: 'STOP',
        });
      },
    } as any;

    const gateway = new LocalGateway(state, fakeUpstream, invocations, logs, captures, shareKeys);
    try {
      await gateway.start();

      // 1. Normal guest cannot see 4C in /v1/models, but can still see 4N
      const normalModelsResp = await fetch(`http://127.0.0.1:${gwPort}/v1/models`, {
        headers: { Authorization: `Bearer ${normalKey.key}` },
      });
      const normalModelIds = ((await normalModelsResp.json()).data as Array<{ id: string }>).map((m) => m.id);
      expect(normalModelIds).not.toContain('pg-gemini-4-carbon');
      expect(normalModelIds).toContain('pg-gemini-4-neon');

      // 2. Normal guest calling 4C gets HTTP 403 with custom notice and consumes 0 quota
      const blockedResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${normalKey.key}` },
        body: JSON.stringify({ model: 'pg-gemini-4-carbon', stream: false, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(blockedResp.status).toBe(403);
      const blockedBody = await blockedResp.json();
      expect(blockedBody.error.message).toContain('4C 临时维护中');
      expect(shareKeys.summaries().find((s) => s.id === normalKey.id)?.todayRequests).toBe(0);

      // 3. Normal guest calling 4N still succeeds!
      const neonResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${normalKey.key}` },
        body: JSON.stringify({ model: 'pg-gemini-4-neon', stream: false, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(neonResp.status).toBe(200);

      // 4. Normal guest /v1/quota clearly marks 4C as pausedByGate=true
      const normalQuotaResp = await fetch(`http://127.0.0.1:${gwPort}/v1/quota`, {
        headers: { Authorization: `Bearer ${normalKey.key}` },
      });
      const normalQuota = await normalQuotaResp.json();
      const q4cNormal = normalQuota.models.find((m: any) => m.upstreamModel === 'gemini-4-carbon');
      expect(q4cNormal.pausedByGate).toBe(true);
      expect(q4cNormal.blocked).toBe(true);
      expect(q4cNormal.pauseNotice).toContain('4C 临时维护中');

      // 5. Whitelisted VIP guest sees 4C in /v1/models and calls 4C normally!
      const vipModelsResp = await fetch(`http://127.0.0.1:${gwPort}/v1/models`, {
        headers: { Authorization: `Bearer ${vipKey.key}` },
      });
      const vipModelIds = ((await vipModelsResp.json()).data as Array<{ id: string }>).map((m) => m.id);
      expect(vipModelIds).toContain('pg-gemini-4-carbon');

      const vipResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${vipKey.key}` },
        body: JSON.stringify({ model: 'pg-gemini-4-carbon', stream: false, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(vipResp.status).toBe(200);

      // 6. Admin master key is always unaffected by modelGates
      const adminResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin-master-gate' },
        body: JSON.stringify({ model: 'pg-gemini-4-carbon', stream: false, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(adminResp.status).toBe(200);
    } finally {
      await gateway.stop().catch(() => {});
    }
  });

  it('ModelQuotaStore excludes restricted & verification-blocked accounts from remaining quota', async () => {
    const { BUILT_IN_MODELS, Catalog } = await import('../src/gateway/catalog');
    const { ModelQuotaStore } = await import('../src/gateway/stores');
    const quotas = new ModelQuotaStore();
    const makeAcc = (id: string, tier: 'ULTRA' | 'PRO', overrides: Record<string, any> = {}): any => ({
      id,
      label: id,
      profileId: id,
      enabled: true,
      signedIn: true,
      email: `${id}@example.com`,
      authUser: 0,
      tier,
      revision: '1',
      loginRequired: false,
      successes: 0,
      failures: 0,
      cooldowns: {},
      cooldownClearedAt: 0,
      storedCookies: [],
      ...overrides,
    });

    const acc1 = makeAcc('u1', 'ULTRA');
    const acc2 = makeAcc('u2', 'ULTRA');
    const acc3Verify = makeAcc('u3', 'ULTRA', { verification: '需要手机验证' });
    const catalog = new Catalog(BUILT_IN_MODELS.map((m) => ({ model: m, accountIds: new Set(['u1', 'u2', 'u3']) })), true);

    // u1 made 40 calls and hit Google's daily request limit early; u2 made 30 calls (healthy); u3 needs verification
    for (let i = 0; i < 40; i++) quotas.recordCall('u1', 'gemini-4-carbon', 1000, true);
    quotas.recordDailyLimitHit('u1', 'gemini-4-carbon', true, false);
    for (let i = 0; i < 30; i++) quotas.recordCall('u2', 'gemini-4-carbon', 1000, true);

    const s1 = quotas.summaries([acc1, acc2, acc3Verify], catalog).find((s) => s.upstreamModel === 'gemini-4-carbon')!;
    expect(s1.eligibleAccounts).toBe(2); // u3 excluded due to verification
    expect(s1.restrictedAccounts).toBe(1); // u1 restricted
    expect(s1.totalCapRequests).toBe(300); // 150 * 2
    expect(s1.totalRemainingRequests).toBe(120); // ONLY u2's 150 - 30 = 120 (NOT 300 - 70 = 230!)

    // Now u2 ALSO hits daily limit at 50 calls -> pool remaining MUST drop to 0!
    for (let i = 0; i < 20; i++) quotas.recordCall('u2', 'gemini-4-carbon', 1000, true);
    quotas.recordDailyLimitHit('u2', 'gemini-4-carbon', true, false);

    const s2 = quotas.summaries([acc1, acc2, acc3Verify], catalog).find((s) => s.upstreamModel === 'gemini-4-carbon')!;
    expect(s2.restrictedAccounts).toBe(2);
    expect(s2.totalRemainingRequests).toBe(0);
    expect(s2.totalRemainingTokens).toBe(0);
  });

  it('Admin custom model aliases expose custom IDs on OpenAI/Gemini/Quota and route aliases + thinking suffixes + WorkBuddy', async () => {
    const { Readable } = await import('stream');
    const { BUILT_IN_MODELS, Catalog, normalizeModelAliases } = await import('../src/gateway/catalog');
    const { LocalGateway } = await import('../src/gateway/localGateway');
    const { ShareKeyStore } = await import('../src/gateway/shareStore');
    const {
      defaultGatewayConfig,
      defaultPublicAccessConfig,
      GatewayState,
      InvocationStore,
      RawTrafficStore,
      RuntimeLogStore,
    } = await import('../src/gateway/stores');

    // Unit check normalization & deduplication
    const norm = normalizeModelAliases({
      'pg-gemini-4-carbon': 'taco-4c',
      'gemini-4-neon': 'taco-4c', // duplicate alias -> ignored
      'gemini-4-helium': 'taco-4he',
      'gemini-4-hydrogen': '塔可4H',
      'gemini-3.8-flash': 'pg-gemini-3.8-flash', // same as default -> omitted
      'claude-opus-4-6': 'taco-claude',
    });
    expect(norm).toEqual({
      'gemini-4-carbon': 'taco-4c',
      'gemini-helium': 'taco-4he',
      'gemini-4-hydrogen': '塔可4H',
      'claude-opus-4-6': 'taco-claude',
    });

    const gwPort = 39200 + Math.floor(Math.random() * 600);
    const state = new GatewayState(
      {
        config: {
          ...defaultGatewayConfig(),
          port: gwPort,
          ipv6Loopback: false,
          apiKey: 'admin-master-alias',
          publicAccess: {
            ...defaultPublicAccessConfig(),
            modelAliases: norm,
          },
        },
        accounts: [],
        regionPause: null,
      },
      () => {},
    );
    const logs = new RuntimeLogStore();
    const invocations = new InvocationStore();
    const captures = new RawTrafficStore();
    const shareKeys = new ShareKeyStore([], () => {});
    const guestKey = shareKeys.create({
      name: '别名测试成员',
      allowedModels: ['gemini-4-carbon', 'gemini-helium', 'gemini-4-hydrogen', 'wb:*'],
      modelLimits: {
        'gemini-4-carbon': { dailyRequests: 10 },
        'gemini-helium': { dailyRequests: 10 },
        'gemini-4-hydrogen': { dailyRequests: 10 },
        'wb:*': { dailyRequests: 10 },
      },
    });

    const seenSpecs: Array<{ upstream: string; requestId: string; thinking: string | null }> = [];
    const fakeUpstream = {
      catalog: () => new Catalog(BUILT_IN_MODELS.map((m) => ({ model: m, accountIds: new Set(['u1']) })), false),
      enable: () => {},
      disable: () => {},
      refresh: async () => {},
      refreshAll: async () => {},
      closeAll: async () => {},
      start: async () => {},
      stop: async () => {},
      generate: async (spec: any, _wire: any, _catalog: any, _trace: any, _signal: any, emit: any) => {
        seenSpecs.push({ upstream: spec.model.name, requestId: spec.requestId, thinking: spec.thinking });
        await emit({
          parts: [{ kind: 'TEXT', text: `reply:${spec.model.name}:${spec.thinking ?? 'NONE'}` }],
          usage: { input: 5, output: 5, total: 10 },
          finishReason: 'STOP',
        });
      },
    } as any;

    let wbCalledUpstream = '';
    const fakeWb = {
      isEnabled: () => true,
      listModels: () => [{ id: 'claude-opus-4-6', name: 'Claude Opus' }],
      resolveModel: (reqId: string) =>
        reqId === 'claude-opus-4-6'
          ? { upstreamId: 'claude-opus-4-6', displayId: 'claude-opus-4-6', canonicalId: 'claude-opus-4-6' }
          : null,
      openChatCompletion: async (_body: any, upstreamId: string) => {
        wbCalledUpstream = upstreamId;
        const jsonStr = JSON.stringify({
          id: 'wb-1',
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: 'wb-ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
        });
        const stream = Readable.from([Buffer.from(jsonStr)]) as any;
        stream.headers = {};
        return { status: 200, contentType: 'application/json', res: stream };
      },
    };

    const gateway = new LocalGateway(state, fakeUpstream, invocations, logs, captures, shareKeys, {
      workbuddy: fakeWb,
    });
    try {
      await gateway.start();

      // 1. /v1/models exposes custom aliases for both Gemini and WorkBuddy
      const modelsResp = await fetch(`http://127.0.0.1:${gwPort}/v1/models`, {
        headers: { Authorization: `Bearer ${guestKey.key}` },
      });
      expect(modelsResp.status).toBe(200);
      const modelIds = ((await modelsResp.json()).data as Array<{ id: string }>).map((m) => m.id);
      expect(modelIds).toContain('taco-4c');
      expect(modelIds).toContain('taco-4he');
      expect(modelIds).toContain('塔可4H');
      expect(modelIds).toContain('taco-claude');
      expect(modelIds).not.toContain('pg-gemini-4-carbon');
      expect(modelIds).not.toContain('claude-opus-4-6');

      // 2. /v1beta/models exposes custom alias in Gemini format
      const gemModelsResp = await fetch(`http://127.0.0.1:${gwPort}/v1beta/models`, {
        headers: { 'x-goog-api-key': guestKey.key },
      });
      expect(gemModelsResp.status).toBe(200);
      const gemModels = (await gemModelsResp.json()).models as Array<{ name: string; displayName: string }>;
      expect(gemModels.some((m) => m.name === 'models/taco-4c' && m.displayName === 'taco-4c')).toBe(true);

      // 3. OpenAI request with custom alias + thinking suffix routes & echoes custom model ID
      const aliasResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guestKey.key}` },
        body: JSON.stringify({ model: 'taco-4c-high', stream: false, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(aliasResp.status).toBe(200);
      const aliasJson = await aliasResp.json();
      expect(aliasJson.model).toBe('taco-4c-high');
      expect(seenSpecs[0]).toEqual({ upstream: 'gemini-4-carbon', requestId: 'taco-4c-high', thinking: 'HIGH' });

      // 4. Backward compatibility: original pg-gemini-4-carbon still works
      const legacyResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guestKey.key}` },
        body: JSON.stringify({ model: 'pg-gemini-4-carbon', stream: false, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(legacyResp.status).toBe(200);
      expect(shareKeys.summaries().find((s) => s.id === guestKey.id)?.todayByModel['gemini-4-carbon']?.requests).toBe(2);

      // 5. Gemini native endpoint with URL-encoded CJK custom alias works
      const cjkResp = await fetch(
        `http://127.0.0.1:${gwPort}/v1beta/models/${encodeURIComponent('塔可4H')}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': guestKey.key },
          body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }),
        },
      );
      expect(cjkResp.status).toBe(200);
      expect(seenSpecs.some((s) => s.upstream === 'gemini-4-hydrogen' && s.requestId === '塔可4H')).toBe(true);

      // 6. WorkBuddy custom alias routes to upstream WorkBuddy model & charges WB quota
      const wbResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guestKey.key}` },
        body: JSON.stringify({ model: 'taco-claude', stream: false, messages: [{ role: 'user', content: 'hi' }] }),
      });
      expect(wbResp.status).toBe(200);
      expect(wbCalledUpstream).toBe('claude-opus-4-6');

      // 7. /v1/quota exposes custom model IDs for Guest Portal
      const quotaResp = await fetch(`http://127.0.0.1:${gwPort}/v1/quota`, {
        headers: { Authorization: `Bearer ${guestKey.key}` },
      });
      const quotaData = await quotaResp.json();
      const q4c = quotaData.models.find((m: any) => m.upstreamModel === 'gemini-4-carbon');
      expect(q4c.id).toBe('taco-4c');
      expect(q4c.originalId).toBe('pg-gemini-4-carbon');
    } finally {
      await gateway.stop().catch(() => {});
    }
  });
});

describe('ShareKey MemberType Classification (常驻 vs 临时抽奖)', () => {
  it('infers REGULAR vs LOTTERY cleanly, supports legacy migration, explicit overrides, batch defaults, and toggling via update()', async () => {
    const { inferShareKeyMemberType, ShareKeyStore } = await import('../src/gateway/shareStore');

    // Legacy share-keys.json migration (keys without explicit memberType)
    const legacyStore = new ShareKeyStore([
      {
        id: 'legacy-reg',
        name: '老群友小明',
        note: '长期自用',
        key: 'taco-legacyreg123456',
        enabled: true,
        createdAt: 1000,
        expiresAt: null,
        cycleReset: 'DAILY_1600',
        dailyRequests: -1,
        totalRequests: -1,
        dailyTokens: -1,
        totalTokens: -1,
        rpmLimit: -1,
        maxConcurrency: 1,
        boundAccountId: null,
        refundOnUpstreamError: false,
        allowSubShare: false,
        parentKeyId: null,
        allowedModels: [],
        modelLimits: {},
        totalUsedRequests: 0,
        totalUsedTokens: 0,
        usageByDay: {},
        totalByModel: {},
        lastUsedAt: null,
        lastModel: null,
      },
      {
        id: 'legacy-lot-name',
        name: '直播抽奖-01',
        note: '',
        key: 'taco-legacylot123456',
        enabled: true,
        createdAt: 1001,
        expiresAt: null,
        cycleReset: 'DAILY_1600',
        dailyRequests: -1,
        totalRequests: -1,
        dailyTokens: -1,
        totalTokens: -1,
        rpmLimit: -1,
        maxConcurrency: 1,
        boundAccountId: null,
        refundOnUpstreamError: false,
        allowSubShare: false,
        parentKeyId: null,
        allowedModels: [],
        modelLimits: {},
        totalUsedRequests: 0,
        totalUsedTokens: 0,
        usageByDay: {},
        totalByModel: {},
        lastUsedAt: null,
        lastModel: null,
      },
      {
        id: 'legacy-lot-exp',
        name: '好友体验卡',
        note: '',
        key: 'taco-legacyexp123456',
        enabled: true,
        createdAt: 1002,
        expiresAt: Date.now() + 86_400_000,
        cycleReset: 'DAILY_1600',
        dailyRequests: -1,
        totalRequests: -1,
        dailyTokens: -1,
        totalTokens: -1,
        rpmLimit: -1,
        maxConcurrency: 1,
        boundAccountId: null,
        refundOnUpstreamError: false,
        allowSubShare: false,
        parentKeyId: null,
        allowedModels: [],
        modelLimits: {},
        totalUsedRequests: 0,
        totalUsedTokens: 0,
        usageByDay: {},
        totalByModel: {},
        lastUsedAt: null,
        lastModel: null,
      },
    ]);

    const legacySummaries = legacyStore.summaries();
    expect(legacySummaries.find((s) => s.id === 'legacy-reg')?.memberType).toBe('REGULAR');
    expect(legacySummaries.find((s) => s.id === 'legacy-lot-name')?.memberType).toBe('LOTTERY');
    expect(legacySummaries.find((s) => s.id === 'legacy-lot-exp')?.memberType).toBe('LOTTERY');

    // Direct helper checks
    expect(
      inferShareKeyMemberType({
        memberType: 'REGULAR',
        parentKeyId: null,
        cycleReset: 'ONE_CYCLE',
        expiresAt: Date.now() + 1000,
        name: '抽奖-覆盖为常驻',
        note: '',
      }),
    ).toBe('REGULAR');
    expect(
      inferShareKeyMemberType({
        memberType: undefined,
        parentKeyId: 'parent-1',
        cycleReset: 'DAILY_1600',
        expiresAt: null,
        name: '普通名字',
        note: '',
      }),
    ).toBe('LOTTERY');

    // create() inference + explicit override + createBatch() defaults to LOTTERY + createSubShareKey() -> LOTTERY
    const store = new ShareKeyStore();
    const regular = store.create({ name: '常驻大佬', allowSubShare: true, allowedModels: ['gemini-4-carbon'], modelLimits: { 'gemini-4-carbon': { dailyRequests: 30 } } });
    const temp = store.create({ name: '7天测试', expiresAt: Date.now() + 7 * 86_400_000 });
    const overrideReg = store.create({ name: '盲盒但强制常驻', expiresAt: Date.now() + 7 * 86_400_000, memberType: 'REGULAR' });
    const batch = store.createBatch(3, '幸运名额', { allowedModels: ['gemini-4-neon'] });
    const sub = store.createSubShareKey(regular, { name: '朋友小张', modelQuotas: { 'gemini-4-carbon': 5 } });

    expect(regular.memberType).toBe('REGULAR');
    expect(temp.memberType).toBe('LOTTERY');
    expect(overrideReg.memberType).toBe('REGULAR');
    expect(batch.every((b) => b.memberType === 'LOTTERY')).toBe(true);
    expect(sub.memberType).toBe('LOTTERY');

    // update() toggles memberType cleanly
    store.update(regular.id, { memberType: 'LOTTERY' });
    expect(store.summaries().find((s) => s.id === regular.id)?.memberType).toBe('LOTTERY');
    store.update(regular.id, { memberType: 'REGULAR' });
    expect(store.summaries().find((s) => s.id === regular.id)?.memberType).toBe('REGULAR');
  });
});

describe('Anti-Truncation Engine & Gateway Integration (-抗截断)', () => {
  it('SentinelStreamFilter strips [[END]] across arbitrary chunk boundaries without leaking', async () => {
    const { SentinelStreamFilter } = await import('../src/gateway/antiTruncation');

    // Split across boundaries with preceding space
    const f1 = new SentinelStreamFilter();
    const out1 = f1.push('hello [') + f1.push('[EN') + f1.push('D]]') + f1.flush();
    expect(out1).toBe('hello');
    expect(f1.sentinelFound).toBe(true);

    // Character-by-character streaming with preceding newlines
    const f2 = new SentinelStreamFilter();
    const input = '第一段完成。\n\n[[END]]';
    let out2 = '';
    for (const ch of input) out2 += f2.push(ch);
    out2 += f2.flush();
    expect(out2).toBe('第一段完成。');
    expect(f2.sentinelFound).toBe(true);

    // No sentinel present -> emits entire text cleanly on flush
    const f3 = new SentinelStreamFilter();
    const out3 = f3.push('partial output without ') + f3.push('marker') + f3.flush();
    expect(out3).toBe('partial output without marker');
    expect(f3.sentinelFound).toBe(false);
  });

  it('OverlapDeduper strips seam overlaps accurately without eating fresh text', async () => {
    const { OverlapDeduper } = await import('../src/gateway/antiTruncation');

    // Exact suffix-prefix overlap
    const d1 = new OverlapDeduper('The quick brown fox jumps over the lazy');
    const r1 = d1.push('over ') + d1.push('the lazy dog and runs away.') + d1.flush();
    expect(r1).toBe(' dog and runs away.');

    // Leading newline + echoed last line
    const d2 = new OverlapDeduper('第一步：打开终端。\n第二步：运行测试命令');
    const r2 = d2.push('\n第二步：运行测试命令并检查日志。') + d2.flush();
    expect(r2).toBe('并检查日志。');

    // Fresh non-overlapping text passes through untouched (including leading space!)
    const d3 = new OverlapDeduper('Hello world');
    const r3 = d3.push(' and welcome to the rest of the story.') + d3.flush();
    expect(r3).toBe(' and welcome to the rest of the story.');

    // Duplicated single CJK punctuation at seam
    const d4 = new OverlapDeduper('这是第一句。');
    const r4 = d4.push('。这是第二句。') + d4.flush();
    expect(r4).toBe('这是第二句。');
  });

  it('shouldUseSentinel disables sentinel for tool calls and JSON schema responses; buildGeminiContinuationBody always ends with user turn', async () => {
    const {
      buildGeminiContinuationBody,
      buildOpenAIContinuationBody,
      shouldContinueGeneration,
      shouldUseSentinelForGemini,
      shouldUseSentinelForOpenAI,
    } = await import('../src/gateway/antiTruncation');

    expect(shouldUseSentinelForGemini({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }] })).toBe(true);
    expect(
      shouldUseSentinelForGemini({
        contents: [],
        tools: [{ functionDeclarations: [{ name: 'get_weather' }] }],
      }),
    ).toBe(false);
    expect(
      shouldUseSentinelForGemini({
        contents: [],
        generationConfig: { responseMimeType: 'application/json' },
      }),
    ).toBe(false);
    expect(
      shouldUseSentinelForGemini({
        contents: [],
        generationConfig: { responseSchema: { type: 'OBJECT' } },
      }),
    ).toBe(false);

    expect(shouldUseSentinelForOpenAI({ messages: [{ role: 'user', content: 'hi' }] })).toBe(true);
    expect(
      shouldUseSentinelForOpenAI({
        messages: [],
        tools: [{ type: 'function', function: { name: 'calc' } }],
      }),
    ).toBe(false);
    expect(
      shouldUseSentinelForOpenAI({
        messages: [],
        response_format: { type: 'json_object' },
      }),
    ).toBe(false);
    expect(
      shouldUseSentinelForOpenAI({
        messages: [],
        response_format: { type: 'json_schema', json_schema: { name: 's', schema: {} } },
      }),
    ).toBe(false);

    const origGemini = {
      contents: [{ role: 'user', parts: [{ text: 'Write a story' }] }],
      generationConfig: { temperature: 0.7 },
    };
    const contGemini = buildGeminiContinuationBody(origGemini, 'Once upon a time', true);
    expect(origGemini.contents).toHaveLength(1); // original not mutated
    expect(contGemini.contents).toHaveLength(3);
    expect(contGemini.contents[1].role).toBe('model');
    expect(contGemini.contents[1].parts[0].text).toBe('Once upon a time');
    expect(contGemini.contents[2].role).toBe('user');
    expect(contGemini.contents[2].parts[0].text).toContain('Once upon a time');
    expect(contGemini.systemInstruction.parts.some((p: any) => String(p.text).includes('[[END]]'))).toBe(true);

    const origOpenAI = { messages: [{ role: 'user', content: 'Write a story' }] };
    const contOpenAI = buildOpenAIContinuationBody(origOpenAI, 'Part 1', true);
    expect(origOpenAI.messages).toHaveLength(1);
    expect(contOpenAI.messages[0].role).toBe('system');
    expect(contOpenAI.messages[contOpenAI.messages.length - 2]).toEqual({ role: 'assistant', content: 'Part 1' });
    expect(contOpenAI.messages[contOpenAI.messages.length - 1].role).toBe('user');

    // shouldContinueGeneration decision checks
    expect(
      shouldContinueGeneration({
        round: 1,
        maxRounds: 4,
        useSentinel: true,
        sentinelFound: false,
        finishReason: 'STOP',
        hadToolCalls: false,
        blocked: false,
        roundVisibleText: 'cut off',
        totalVisibleText: 'cut off',
        streamErrored: false,
      }),
    ).toBe(true);
    expect(
      shouldContinueGeneration({
        round: 1,
        maxRounds: 4,
        useSentinel: true,
        sentinelFound: true,
        finishReason: 'STOP',
        hadToolCalls: false,
        blocked: false,
        roundVisibleText: 'done',
        totalVisibleText: 'done',
        streamErrored: false,
      }),
    ).toBe(false);
    expect(
      shouldContinueGeneration({
        round: 1,
        maxRounds: 4,
        useSentinel: false,
        sentinelFound: false,
        finishReason: 'MAX_TOKENS',
        hadToolCalls: false,
        blocked: false,
        roundVisibleText: 'long',
        totalVisibleText: 'long',
        streamErrored: false,
      }),
    ).toBe(true);
    expect(
      shouldContinueGeneration({
        round: 1,
        maxRounds: 4,
        useSentinel: true,
        sentinelFound: false,
        finishReason: 'SAFETY',
        hadToolCalls: false,
        blocked: false,
        roundVisibleText: 'partial',
        totalVisibleText: 'partial',
        streamErrored: false,
      }),
    ).toBe(false);
    expect(
      shouldContinueGeneration({
        round: 2,
        maxRounds: 4,
        useSentinel: true,
        sentinelFound: false,
        finishReason: 'STOP',
        hadToolCalls: false,
        blocked: false,
        roundVisibleText: '   ',
        totalVisibleText: 'round 1 text',
        streamErrored: false,
      }),
    ).toBe(false);
  });

  it('parses all anti-truncation prefix/suffix forms and thinking suffix combos cleanly', async () => {
    const {
      BUILT_IN_MODELS,
      canonicalUpstreamModel,
      Catalog,
      stripAntiTruncationSpec,
    } = await import('../src/gateway/catalog');

    expect(stripAntiTruncationSpec('pg-gemini-4-carbon-抗截断')).toEqual({
      baseName: 'pg-gemini-4-carbon',
      antiTruncation: true,
    });
    expect(stripAntiTruncationSpec('流式抗截断/pg-gemini-4-carbon')).toEqual({
      baseName: 'pg-gemini-4-carbon',
      antiTruncation: true,
    });
    expect(stripAntiTruncationSpec('[taco小锅饭]-4C-碳基米-抗截断-high')).toEqual({
      baseName: '[taco小锅饭]-4C-碳基米-high',
      antiTruncation: true,
    });
    expect(stripAntiTruncationSpec('[taco小锅饭]-4C-碳基米-high-抗截断')).toEqual({
      baseName: '[taco小锅饭]-4C-碳基米-high',
      antiTruncation: true,
    });
    expect(stripAntiTruncationSpec('cn:claude-sonnet-4-6-antitrunc')).toEqual({
      baseName: 'cn:claude-sonnet-4-6',
      antiTruncation: true,
    });

    expect(canonicalUpstreamModel('pg-gemini-4-carbon-抗截断-high')).toBe('gemini-4-carbon');
    expect(canonicalUpstreamModel('cn:claude-sonnet-4-6-抗截断')).toBe('cn:claude-sonnet-4-6');

    const catalog = new Catalog(BUILT_IN_MODELS.map((m) => ({ model: m, accountIds: new Set(['u1']) })), false);
    const aliases = { 'gemini-4-carbon': '[taco小锅饭]-4C-碳基米' };

    const s1 = catalog.resolve('[taco小锅饭]-4C-碳基米-抗截断-high', aliases);
    expect(s1).not.toBeNull();
    expect(s1!.model.name).toBe('gemini-4-carbon');
    expect(s1!.thinking).toBe('HIGH');
    expect(s1!.antiTruncation).toBe(true);
    expect(s1!.requestId).toBe('[taco小锅饭]-4C-碳基米-抗截断-high');

    const s2 = catalog.resolve('[taco小锅饭]-4C-碳基米-high-抗截断', aliases);
    expect(s2).not.toBeNull();
    expect(s2!.model.name).toBe('gemini-4-carbon');
    expect(s2!.thinking).toBe('HIGH');
    expect(s2!.antiTruncation).toBe(true);
    expect(s2!.requestId).toBe('[taco小锅饭]-4C-碳基米-high-抗截断');
  });

  it('LocalGateway end-to-end: lists -抗截断 models, continues Gemini & WorkBuddy seamlessly across truncation/network drops, and charges only 1 normal quota request', async () => {
    const { Readable } = await import('stream');
    const { BUILT_IN_MODELS, Catalog } = await import('../src/gateway/catalog');
    const { LocalGateway } = await import('../src/gateway/localGateway');
    const { ShareKeyStore } = await import('../src/gateway/shareStore');
    const {
      defaultGatewayConfig,
      defaultPublicAccessConfig,
      GatewayState,
      InvocationStore,
      RawTrafficStore,
      RuntimeLogStore,
    } = await import('../src/gateway/stores');

    const gwPort = 42100 + Math.floor(Math.random() * 600);
    const aliases = {
      'gemini-4-carbon': '[taco小锅饭]-4C-碳基米',
      'gemini-4-neon': '[taco小锅饭]-4N-霓虹米',
      'claude-opus-4-6': 'taco-opus',
    };
    const state = new GatewayState(
      {
        config: {
          ...defaultGatewayConfig(),
          port: gwPort,
          ipv6Loopback: false,
          apiKey: 'admin-antitrunc',
          publicAccess: {
            ...defaultPublicAccessConfig(),
            modelAliases: aliases,
            antiTruncationEnabled: true,
            antiTruncationMaxRounds: 4,
            modelGates: {
              'gemini-4-neon': {
                paused: true,
                whitelistKeyIds: [],
                notice: '4N 维护暂停中',
              },
            },
          },
        },
        accounts: [],
        regionPause: null,
      },
      () => {},
    );
    const logs = new RuntimeLogStore();
    const invocations = new InvocationStore();
    const captures = new RawTrafficStore();
    const shareKeys = new ShareKeyStore([], () => {});
    const guest = shareKeys.create({
      name: '抗截断测试员',
      allowedModels: ['gemini-4-carbon', 'gemini-4-neon', 'wb:*'],
      modelLimits: {
        'gemini-4-carbon': { dailyRequests: 20 },
        'gemini-4-neon': { dailyRequests: 20 },
        'wb:*': { dailyRequests: 20 },
      },
    });

    let geminiScenario: 'SILENT_STOP' | 'MID_STREAM_DROP' | 'MAX_TOKENS' = 'SILENT_STOP';
    let geminiCallCount = 0;
    const observedWires: any[][] = [];
    const observedThinking: Array<string | null> = [];

    const fakeUpstream = {
      catalog: () => new Catalog(BUILT_IN_MODELS.map((m) => ({ model: m, accountIds: new Set(['u1']) })), false),
      enable: () => {},
      disable: () => {},
      refresh: async () => {},
      refreshAll: async () => {},
      closeAll: async () => {},
      start: async () => {},
      stop: async () => {},
      generate: async (spec: any, wire: any[], _catalog: any, _trace: any, _signal: any, emit: any) => {
        geminiCallCount++;
        observedWires.push(wire);
        observedThinking.push(spec.thinking);
        const contents: any[] = wire[1] ?? [];
        const lastRole = contents[contents.length - 1]?.[1];
        // Assert Gemini wire NEVER ends with a model turn!
        expect(lastRole).toBe('user');

        if (geminiScenario === 'SILENT_STOP') {
          if (geminiCallCount === 1) {
            await emit({
              parts: [{ text: '从前有座山，山里有座庙，庙里有个老和尚' }],
              finish: 'STOP',
              finishMessage: null,
              feedback: null,
              usage: { input: 10, output: 15, cached: 0, thoughts: 0, tools: 0, total: 25 },
              responseId: 'resp-at-1',
              grounding: null,
              checkpoint: null,
            });
          } else {
            await emit({
              parts: [{ text: '庙里有个老和尚正在给小和尚讲故事。 [' }],
              finish: null,
              finishMessage: null,
              feedback: null,
              usage: null,
              responseId: 'resp-at-2',
              grounding: null,
              checkpoint: null,
            });
            await emit({
              parts: [{ text: '[EN' }],
              finish: null,
              finishMessage: null,
              feedback: null,
              usage: null,
              responseId: 'resp-at-2',
              grounding: null,
              checkpoint: null,
            });
            await emit({
              parts: [{ text: 'D]]' }],
              finish: 'STOP',
              finishMessage: null,
              feedback: null,
              usage: { input: 30, output: 12, cached: 0, thoughts: 0, tools: 0, total: 42 },
              responseId: 'resp-at-2',
              grounding: null,
              checkpoint: null,
            });
          }
        } else if (geminiScenario === 'MID_STREAM_DROP') {
          if (geminiCallCount === 1) {
            await emit({
              parts: [{ text: '网络抖动之前已经输出的内容片段' }],
              finish: null,
              finishMessage: null,
              feedback: null,
              usage: { input: 10, output: 10, cached: 0, thoughts: 0, tools: 0, total: 20 },
              responseId: 'resp-drop-1',
              grounding: null,
              checkpoint: null,
            });
            throw new Error('ECONNRESET socket hang up');
          } else {
            await emit({
              parts: [{ text: '输出的内容片段，随后无感重连并完整结束！[[END]]' }],
              finish: 'STOP',
              finishMessage: null,
              feedback: null,
              usage: { input: 25, output: 15, cached: 0, thoughts: 0, tools: 0, total: 40 },
              responseId: 'resp-drop-2',
              grounding: null,
              checkpoint: null,
            });
          }
        } else if (geminiScenario === 'MAX_TOKENS') {
          if (geminiCallCount === 1) {
            await emit({
              parts: [{ text: 'First half ended at limit' }],
              finish: 'MAX_TOKENS',
              finishMessage: null,
              feedback: null,
              usage: { input: 8, output: 10, cached: 0, thoughts: 0, tools: 0, total: 18 },
              responseId: 'resp-mt-1',
              grounding: null,
              checkpoint: null,
            });
          } else {
            await emit({
              parts: [{ text: 'ended at limit and second half finished cleanly. [[END]]' }],
              finish: 'STOP',
              finishMessage: null,
              feedback: null,
              usage: { input: 20, output: 12, cached: 0, thoughts: 0, tools: 0, total: 32 },
              responseId: 'resp-mt-2',
              grounding: null,
              checkpoint: null,
            });
          }
        }
      },
    } as any;

    let wbRoundCount = 0;
    const fakeWb = {
      isEnabled: () => true,
      listModels: () => [{ id: 'claude-opus-4-6', name: 'Claude Opus' }],
      resolveModel: (reqId: string) =>
        reqId === 'claude-opus-4-6'
          ? { upstreamId: 'claude-opus-4-6', displayId: 'claude-opus-4-6', canonicalId: 'claude-opus-4-6' }
          : null,
      openChatCompletion: async (bodyJson: any, _upstreamId: string) => {
        wbRoundCount++;
        if (bodyJson.stream === true) {
          let sseBody = '';
          if (wbRoundCount === 1) {
            sseBody =
              `data: ${JSON.stringify({ id: 'wb-at-1', object: 'chat.completion.chunk', created: 1700000001, model: 'claude-opus-4-6', choices: [{ index: 0, delta: { role: 'assistant', content: 'WorkBuddy first half ' }, finish_reason: null }] })}\n\n` +
              `data: ${JSON.stringify({ id: 'wb-at-1', object: 'chat.completion.chunk', created: 1700000001, model: 'claude-opus-4-6', choices: [{ index: 0, delta: { content: 'cut off abruptly' }, finish_reason: 'length' }] })}\n\n` +
              `data: ${JSON.stringify({ id: 'wb-at-1', object: 'chat.completion.chunk', created: 1700000001, model: 'claude-opus-4-6', choices: [], usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 } })}\n\n` +
              `data: [DONE]\n\n`;
          } else {
            sseBody =
              `data: ${JSON.stringify({ id: 'wb-at-2', object: 'chat.completion.chunk', created: 1700000002, model: 'claude-opus-4-6', choices: [{ index: 0, delta: { content: 'off abruptly and resumed seamlessly! [[' }, finish_reason: null }] })}\n\n` +
              `data: ${JSON.stringify({ id: 'wb-at-2', object: 'chat.completion.chunk', created: 1700000002, model: 'claude-opus-4-6', choices: [{ index: 0, delta: { content: 'END]]' }, finish_reason: 'stop' }] })}\n\n` +
              `data: ${JSON.stringify({ id: 'wb-at-2', object: 'chat.completion.chunk', created: 1700000002, model: 'claude-opus-4-6', choices: [], usage: { prompt_tokens: 22, completion_tokens: 9, total_tokens: 31 } })}\n\n` +
              `data: [DONE]\n\n`;
          }
          const stream = Readable.from([Buffer.from(sseBody)]) as any;
          stream.headers = {};
          return { status: 200, contentType: 'text/event-stream; charset=utf-8', res: stream };
        }
        const jsonStr = JSON.stringify({
          id: 'wb-one',
          object: 'chat.completion',
          created: 1700000003,
          model: 'claude-opus-4-6',
          choices: [{ index: 0, message: { role: 'assistant', content: 'WB non-stream done [[END]]' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 5, completion_tokens: 6, total_tokens: 11 },
        });
        const stream = Readable.from([Buffer.from(jsonStr)]) as any;
        stream.headers = {};
        return { status: 200, contentType: 'application/json', res: stream };
      },
    };

    const gateway = new LocalGateway(state, fakeUpstream, invocations, logs, captures, shareKeys, {
      workbuddy: fakeWb,
    });
    try {
      await gateway.start();

      // 1. /v1/models exposes -抗截断 alongside normal models (Gemini alias + WB alias), hides paused 4N & 4N-抗截断!
      const mResp = await fetch(`http://127.0.0.1:${gwPort}/v1/models`, {
        headers: { Authorization: `Bearer ${guest.key}` },
      });
      expect(mResp.status).toBe(200);
      const mIds = ((await mResp.json()).data as Array<{ id: string }>).map((m) => m.id);
      expect(mIds).toContain('[taco小锅饭]-4C-碳基米');
      expect(mIds).toContain('[taco小锅饭]-4C-碳基米-抗截断');
      expect(mIds).toContain('taco-opus');
      expect(mIds).toContain('taco-opus-抗截断');
      expect(mIds).not.toContain('[taco小锅饭]-4N-霓虹米');
      expect(mIds).not.toContain('[taco小锅饭]-4N-霓虹米-抗截断');

      // 2. /v1beta/models exposes Gemini -抗截断 entry with displayName suffix
      const gmResp = await fetch(`http://127.0.0.1:${gwPort}/v1beta/models`, {
        headers: { 'x-goog-api-key': guest.key },
      });
      expect(gmResp.status).toBe(200);
      const gmModels = (await gmResp.json()).models as Array<{ name: string; displayName: string }>;
      expect(
        gmModels.some(
          (m) => m.name === 'models/[taco小锅饭]-4C-碳基米-抗截断' && m.displayName === '[taco小锅饭]-4C-碳基米 (抗截断)',
        ),
      ).toBe(true);

      // 3. Paused base model ALSO blocks -抗截断 variant with HTTP 403 and 0 quota deducted
      const pausedAntiResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.key}` },
        body: JSON.stringify({
          model: '[taco小锅饭]-4N-霓虹米-抗截断',
          stream: false,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      });
      expect(pausedAntiResp.status).toBe(403);

      // 4. OpenAI SSE request to [taco小锅饭]-4C-碳基米-抗截断 (silent fake STOP -> auto Round 2 -> dedup + strip [[END]] -> 1 quota!)
      geminiScenario = 'SILENT_STOP';
      geminiCallCount = 0;
      const sseResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.key}` },
        body: JSON.stringify({
          model: '[taco小锅饭]-4C-碳基米-抗截断',
          stream: true,
          messages: [{ role: 'user', content: '讲个故事' }],
        }),
      });
      expect(sseResp.status).toBe(200);
      const sseText = await sseResp.text();
      const sseChunks = sseText
        .split('\n')
        .filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]')
        .map((l) => JSON.parse(l.slice(6)));
      const stitched = sseChunks.map((c) => c.choices?.[0]?.delta?.content || '').join('');
      expect(geminiCallCount).toBe(2);
      expect(stitched).toBe('从前有座山，山里有座庙，庙里有个老和尚正在给小和尚讲故事。');
      expect(stitched).not.toContain('[[END]]');
      expect(sseChunks.every((c) => c.model === '[taco小锅饭]-4C-碳基米-抗截断')).toBe(true);
      expect(sseText.trim().endsWith('data: [DONE]')).toBe(true);
      const usageChunk = sseChunks.find((c) => c.usage);
      expect(usageChunk.usage.total_tokens).toBe(67); // 25 + 42
      expect(invocations.list()[0].continuationRounds).toBe(2);
      expect(shareKeys.summaries().find((s) => s.id === guest.id)?.todayByModel['gemini-4-carbon']?.requests).toBe(1);

      // 5. Mid-stream network drop recovery in SSE -> recovers seamlessly & still only 1 additional quota (total 2)
      geminiScenario = 'MID_STREAM_DROP';
      geminiCallCount = 0;
      const dropResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.key}` },
        body: JSON.stringify({
          model: '[taco小锅饭]-4C-碳基米-抗截断-high',
          stream: true,
          messages: [{ role: 'user', content: '长回复测试' }],
        }),
      });
      expect(dropResp.status).toBe(200);
      const dropText = await dropResp.text();
      const dropStitched = dropText
        .split('\n')
        .filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]')
        .map((l) => JSON.parse(l.slice(6)).choices?.[0]?.delta?.content || '')
        .join('');
      expect(geminiCallCount).toBe(2);
      expect(observedThinking[observedThinking.length - 1]).toBe('HIGH');
      expect(dropStitched).toBe('网络抖动之前已经输出的内容片段，随后无感重连并完整结束！');
      expect(shareKeys.summaries().find((s) => s.id === guest.id)?.todayByModel['gemini-4-carbon']?.requests).toBe(2);

      // 6. Non-stream Gemini native (:generateContent) with MAX_TOKENS + 流式抗截断/ prefix -> stitches into ONE response
      geminiScenario = 'MAX_TOKENS';
      geminiCallCount = 0;
      const gemOneResp = await fetch(
        `http://127.0.0.1:${gwPort}/v1beta/models/${encodeURIComponent('流式抗截断/[taco小锅饭]-4C-碳基米-high')}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': guest.key },
          body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'Continue me' }] }] }),
        },
      );
      expect(gemOneResp.status).toBe(200);
      const gemOneJson = await gemOneResp.json();
      expect(geminiCallCount).toBe(2);
      expect(gemOneJson.candidates[0].content.parts.map((p: any) => p.text).join('')).toBe(
        'First half ended at limit and second half finished cleanly.',
      );
      expect(gemOneJson.candidates[0].finishReason).toBe('STOP');
      expect(gemOneJson.usageMetadata.totalTokenCount).toBe(50); // 18 + 32
      expect(shareKeys.summaries().find((s) => s.id === guest.id)?.todayByModel['gemini-4-carbon']?.requests).toBe(3);

      // 7. Non-stream OpenAI with <alias>-high-抗截断 combo
      geminiScenario = 'MAX_TOKENS';
      geminiCallCount = 0;
      const oaOneResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.key}` },
        body: JSON.stringify({
          model: '[taco小锅饭]-4C-碳基米-high-抗截断',
          stream: false,
          messages: [{ role: 'user', content: 'Continue me' }],
        }),
      });
      expect(oaOneResp.status).toBe(200);
      const oaOneJson = await oaOneResp.json();
      expect(oaOneJson.model).toBe('[taco小锅饭]-4C-碳基米-high-抗截断');
      expect(oaOneJson.choices[0].message.content).toBe(
        'First half ended at limit and second half finished cleanly.',
      );
      expect(oaOneJson.choices[0].finish_reason).toBe('stop');
      expect(shareKeys.summaries().find((s) => s.id === guest.id)?.todayByModel['gemini-4-carbon']?.requests).toBe(4);

      // 8. WorkBuddy anti-truncation SSE (custom alias taco-opus-抗截断): 2 rounds stitched, 1 WB quota deducted!
      wbRoundCount = 0;
      const wbSseResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.key}` },
        body: JSON.stringify({
          model: 'taco-opus-抗截断',
          stream: true,
          messages: [{ role: 'user', content: 'Tell me more' }],
        }),
      });
      expect(wbSseResp.status).toBe(200);
      const wbSseText = await wbSseResp.text();
      const wbChunks = wbSseText
        .split('\n')
        .filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]')
        .map((l) => JSON.parse(l.slice(6)));
      const wbStitched = wbChunks.map((c) => c.choices?.[0]?.delta?.content || '').join('');
      expect(wbRoundCount).toBe(2);
      expect(wbStitched).toBe('WorkBuddy first half cut off abruptly and resumed seamlessly!');
      expect(wbChunks.every((c) => c.model === 'taco-opus-抗截断')).toBe(true);
      const wbUsageChunk = wbChunks.find((c) => c.usage);
      expect(wbUsageChunk.usage.total_tokens).toBe(49); // 18 + 31
      expect(shareKeys.summaries().find((s) => s.id === guest.id)?.todayByModel['wb:*']?.requests).toBe(1);

      // 9. /v1/quota exposes antiTruncationEnabled=true, and disabling antiTruncationEnabled hides -抗截断 from /v1/models
      const qResp = await fetch(`http://127.0.0.1:${gwPort}/v1/quota`, {
        headers: { Authorization: `Bearer ${guest.key}` },
      });
      expect((await qResp.json()).antiTruncationEnabled).toBe(true);

      await state.update((prev) => ({
        ...prev,
        config: {
          ...prev.config,
          publicAccess: { ...prev.config.publicAccess!, antiTruncationEnabled: false },
        },
      }));
      const mOffResp = await fetch(`http://127.0.0.1:${gwPort}/v1/models`, {
        headers: { Authorization: `Bearer ${guest.key}` },
      });
      const mOffIds = ((await mOffResp.json()).data as Array<{ id: string }>).map((m) => m.id);
      expect(mOffIds).toContain('[taco小锅饭]-4C-碳基米');
      expect(mOffIds).not.toContain('[taco小锅饭]-4C-碳基米-抗截断');
      expect(mOffIds).not.toContain('taco-opus-抗截断');
    } finally {
      await gateway.stop().catch(() => {});
    }
  });
});

describe('Pseudo-Streaming / Fake-Stream Models (-假流式)', () => {
  it('stripModelModifiers & Catalog.resolve parse all pseudo-stream, thinking, and combined anti-truncation forms', async () => {
    const {
      BUILT_IN_MODELS,
      canonicalUpstreamModel,
      Catalog,
      stripModelModifiers,
    } = await import('../src/gateway/catalog');

    expect(stripModelModifiers('pg-gemini-4-carbon-假流式')).toEqual({
      baseName: 'pg-gemini-4-carbon',
      antiTruncation: false,
      pseudoStream: true,
    });
    expect(stripModelModifiers('pg-gemini-4-carbon-fakestream')).toEqual({
      baseName: 'pg-gemini-4-carbon',
      antiTruncation: false,
      pseudoStream: true,
    });
    expect(stripModelModifiers('假流式/pg-gemini-4-carbon')).toEqual({
      baseName: 'pg-gemini-4-carbon',
      antiTruncation: false,
      pseudoStream: true,
    });
    expect(stripModelModifiers('伪流式/pg-gemini-4-carbon')).toEqual({
      baseName: 'pg-gemini-4-carbon',
      antiTruncation: false,
      pseudoStream: true,
    });
    expect(stripModelModifiers('[taco]-4C-假流式-high')).toEqual({
      baseName: '[taco]-4C-high',
      antiTruncation: false,
      pseudoStream: true,
    });
    expect(stripModelModifiers('[taco]-4C-high-假流式')).toEqual({
      baseName: '[taco]-4C-high',
      antiTruncation: false,
      pseudoStream: true,
    });
    expect(stripModelModifiers('假流式/[taco]-4C-抗截断')).toEqual({
      baseName: '[taco]-4C',
      antiTruncation: true,
      pseudoStream: true,
    });
    expect(stripModelModifiers('pg-gemini-4-carbon-假流式-抗截断')).toEqual({
      baseName: 'pg-gemini-4-carbon',
      antiTruncation: true,
      pseudoStream: true,
    });
    expect(stripModelModifiers('pg-gemini-4-carbon-假流式-high-抗截断')).toEqual({
      baseName: 'pg-gemini-4-carbon-high',
      antiTruncation: true,
      pseudoStream: true,
    });

    expect(canonicalUpstreamModel('pg-gemini-4-carbon-假流式-high')).toBe('gemini-4-carbon');
    expect(canonicalUpstreamModel('claude-opus-4-6-假流式')).toBe('claude-opus-4-6');

    const catalog = new Catalog(BUILT_IN_MODELS.map((m) => ({ model: m, accountIds: new Set(['u1']) })), false);
    const aliases = { 'gemini-4-carbon': '[taco]-4C' };

    const s1 = catalog.resolve('[taco]-4C-假流式-high', aliases);
    expect(s1).not.toBeNull();
    expect(s1!.model.name).toBe('gemini-4-carbon');
    expect(s1!.thinking).toBe('HIGH');
    expect(s1!.pseudoStream).toBe(true);
    expect(s1!.antiTruncation).toBe(false);
    expect(s1!.requestId).toBe('[taco]-4C-假流式-high');

    const s2 = catalog.resolve('假流式/[taco]-4C-抗截断', aliases);
    expect(s2).not.toBeNull();
    expect(s2!.model.name).toBe('gemini-4-carbon');
    expect(s2!.pseudoStream).toBe(true);
    expect(s2!.antiTruncation).toBe(true);
  });

  it('LocalGateway end-to-end: lists -假流式 models, buffers & streams Gemini/WorkBuddy/combined anti-truncation cleanly, and charges only 1 normal quota request', async () => {
    const { Readable } = await import('stream');
    const { BUILT_IN_MODELS, Catalog } = await import('../src/gateway/catalog');
    const { LocalGateway } = await import('../src/gateway/localGateway');
    const { ShareKeyStore } = await import('../src/gateway/shareStore');
    const {
      defaultGatewayConfig,
      defaultPublicAccessConfig,
      GatewayState,
      InvocationStore,
      RawTrafficStore,
      RuntimeLogStore,
    } = await import('../src/gateway/stores');

    const gwPort = 43100 + Math.floor(Math.random() * 600);
    const aliases = {
      'gemini-4-carbon': '[taco小锅饭]-4C-碳基米',
      'gemini-4-neon': '[taco小锅饭]-4N-霓虹米',
    };
    const state = new GatewayState(
      {
        config: {
          ...defaultGatewayConfig(),
          port: gwPort,
          ipv6Loopback: false,
          apiKey: 'admin-pseudostream',
          publicAccess: {
            ...defaultPublicAccessConfig(),
            modelAliases: aliases,
            antiTruncationEnabled: true,
            antiTruncationMaxRounds: 4,
            pseudoStreamEnabled: true,
            modelGates: {
              'gemini-4-neon': {
                paused: true,
                whitelistKeyIds: [],
                notice: '4N 维护暂停中',
              },
            },
          },
        },
        accounts: [],
        regionPause: null,
      },
      () => {},
    );
    const logs = new RuntimeLogStore();
    const invocations = new InvocationStore();
    const captures = new RawTrafficStore();
    const shareKeys = new ShareKeyStore([], () => {});
    const guest = shareKeys.create({
      name: '假流式测试员',
      allowedModels: ['gemini-4-carbon', 'gemini-4-neon', 'wb:*'],
      modelLimits: {
        'gemini-4-carbon': { dailyRequests: 20 },
        'gemini-4-neon': { dailyRequests: 20 },
        'wb:*': { dailyRequests: 20 },
      },
    });

    let geminiMode: 'MULTI_CHUNK' | 'COMBINED_ANTITRUNC' = 'MULTI_CHUNK';
    let geminiCalls = 0;

    const fakeUpstream = {
      catalog: () => new Catalog(BUILT_IN_MODELS.map((m) => ({ model: m, accountIds: new Set(['u1']) })), false),
      enable: () => {},
      disable: () => {},
      refresh: async () => {},
      refreshAll: async () => {},
      closeAll: async () => {},
      start: async () => {},
      stop: async () => {},
      generate: async (_spec: any, _wire: any[], _catalog: any, _trace: any, _signal: any, emit: any) => {
        geminiCalls++;
        if (geminiMode === 'MULTI_CHUNK') {
          await emit({
            parts: [{ text: 'Thinking step 1... ', thought: true }],
            finish: null,
            finishMessage: null,
            feedback: null,
            usage: { input: 12, output: 0, cached: 0, thoughts: 5, tools: 0, total: 17 },
            responseId: 'ps-1',
            grounding: null,
            checkpoint: null,
          });
          await emit({
            parts: [{ text: 'Part A of pseudo-stream answer. ' }],
            finish: null,
            finishMessage: null,
            feedback: null,
            usage: null,
            responseId: 'ps-1',
            grounding: null,
            checkpoint: null,
          });
          const longTail = 'Part B with enough text to span multiple 128-character SSE slices cleanly! '.repeat(3);
          await emit({
            parts: [{ text: longTail }],
            finish: 'STOP',
            finishMessage: null,
            feedback: null,
            usage: { input: 12, output: 48, cached: 0, thoughts: 5, tools: 0, total: 65 },
            responseId: 'ps-1',
            grounding: null,
            checkpoint: null,
          });
        } else {
          // Combined pseudoStream + antiTruncation: Round 1 stops without [[END]], Round 2 completes with [[END]]
          if (geminiCalls === 1) {
            await emit({
              parts: [{ text: 'Buffered round one stopped early' }],
              finish: 'STOP',
              finishMessage: null,
              feedback: null,
              usage: { input: 10, output: 8, cached: 0, thoughts: 0, tools: 0, total: 18 },
              responseId: 'ps-at-1',
              grounding: null,
              checkpoint: null,
            });
          } else {
            await emit({
              parts: [{ text: 'stopped early then seamlessly finished in round two! [[END]]' }],
              finish: 'STOP',
              finishMessage: null,
              feedback: null,
              usage: { input: 24, output: 14, cached: 0, thoughts: 0, tools: 0, total: 38 },
              responseId: 'ps-at-2',
              grounding: null,
              checkpoint: null,
            });
          }
        }
      },
    } as any;

    let observedWbBody: any = null;
    const fakeWb = {
      isEnabled: () => true,
      listModels: () => [{ id: 'claude-opus-4-6', name: 'Claude Opus' }],
      resolveModel: (reqId: string) =>
        reqId === 'claude-opus-4-6'
          ? { upstreamId: 'claude-opus-4-6', displayId: 'claude-opus-4-6', canonicalId: 'claude-opus-4-6' }
          : null,
      openChatCompletion: async (bodyJson: any, _upstreamId: string) => {
        observedWbBody = bodyJson;
        const jsonStr = JSON.stringify({
          id: 'wb-ps-1',
          object: 'chat.completion',
          created: 1700000010,
          model: 'claude-opus-4-6',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                reasoning_content: 'WB reasoning trace',
                content: 'WorkBuddy buffered full response delivered via pseudo-SSE!',
              },
              finish_reason: 'stop',
            },
          ],
          usage: { prompt_tokens: 15, completion_tokens: 20, total_tokens: 35 },
        });
        const stream = Readable.from([Buffer.from(jsonStr)]) as any;
        stream.headers = {};
        return { status: 200, contentType: 'application/json', res: stream };
      },
    };

    const gateway = new LocalGateway(state, fakeUpstream, invocations, logs, captures, shareKeys, {
      workbuddy: fakeWb,
      sseKeepAliveDelayMs: 40,
      sseKeepAliveIntervalMs: 60,
    });
    try {
      await gateway.start();

      // 1. /v1/models and /v1beta/models expose -假流式 for Gemini alias & WorkBuddy, and hide paused 4N-假流式
      const mResp = await fetch(`http://127.0.0.1:${gwPort}/v1/models`, {
        headers: { Authorization: `Bearer ${guest.key}` },
      });
      expect(mResp.status).toBe(200);
      const mIds = ((await mResp.json()).data as Array<{ id: string }>).map((m) => m.id);
      expect(mIds).toContain('[taco小锅饭]-4C-碳基米-假流式');
      expect(mIds).toContain('claude-opus-4-6-假流式');
      expect(mIds).not.toContain('[taco小锅饭]-4N-霓虹米-假流式');

      const gmResp = await fetch(`http://127.0.0.1:${gwPort}/v1beta/models`, {
        headers: { 'x-goog-api-key': guest.key },
      });
      const gmModels = (await gmResp.json()).models as Array<{ name: string; displayName: string }>;
      expect(
        gmModels.some(
          (m) => m.name === 'models/[taco小锅饭]-4C-碳基米-假流式' && m.displayName === '[taco小锅饭]-4C-碳基米 (假流式)',
        ),
      ).toBe(true);

      // 2. OpenAI SSE to [taco小锅饭]-4C-碳基米-假流式 -> buffered full text + reasoning -> sliced SSE + usage + [DONE], 1 quota!
      geminiMode = 'MULTI_CHUNK';
      geminiCalls = 0;
      const oaPsResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.key}` },
        body: JSON.stringify({
          model: '[taco小锅饭]-4C-碳基米-假流式',
          stream: true,
          messages: [{ role: 'user', content: 'Hello pseudo-stream' }],
        }),
      });
      expect(oaPsResp.status).toBe(200);
      expect(oaPsResp.headers.get('content-type')).toContain('text/event-stream');
      const oaPsText = await oaPsResp.text();
      expect(oaPsText.trim().endsWith('data: [DONE]')).toBe(true);
      const oaPsChunks = oaPsText
        .split('\n')
        .filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]')
        .map((l) => JSON.parse(l.slice(6)));
      expect(oaPsChunks[0].choices[0].delta).toEqual({ role: 'assistant', content: '' });
      expect(oaPsChunks.every((c) => c.model === '[taco小锅饭]-4C-碳基米-假流式')).toBe(true);
      const reasoning = oaPsChunks.map((c) => c.choices?.[0]?.delta?.reasoning_content || '').join('');
      const content = oaPsChunks.map((c) => c.choices?.[0]?.delta?.content || '').join('');
      const contentSlices = oaPsChunks.filter((c) => (c.choices?.[0]?.delta?.content || '').length > 0);
      expect(contentSlices.length).toBeGreaterThanOrEqual(2);
      expect(reasoning).toBe('Thinking step 1... ');
      expect(content).toContain('Part A of pseudo-stream answer. ');
      expect(content).toContain('Part B with enough text');
      const stopChunk = oaPsChunks.find((c) => c.choices?.[0]?.finish_reason === 'stop');
      expect(stopChunk).toBeDefined();
      const usageChunk = oaPsChunks.find((c) => c.usage);
      expect(usageChunk.usage.total_tokens).toBe(65);
      expect(shareKeys.summaries().find((s) => s.id === guest.id)?.todayByModel['gemini-4-carbon']?.requests).toBe(1);

      // 3. Gemini native SSE to [taco小锅饭]-4C-碳基米-假流式:streamGenerateContent?alt=sse
      geminiMode = 'MULTI_CHUNK';
      geminiCalls = 0;
      const gemPsResp = await fetch(
        `http://127.0.0.1:${gwPort}/v1beta/models/${encodeURIComponent('[taco小锅饭]-4C-碳基米-假流式')}:streamGenerateContent?alt=sse`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': guest.key },
          body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }),
        },
      );
      expect(gemPsResp.status).toBe(200);
      const gemPsText = await gemPsResp.text();
      const gemFrames = gemPsText
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => JSON.parse(l.slice(6)));
      expect(gemFrames).toHaveLength(1);
      expect(gemFrames[0].candidates[0].finishReason).toBe('STOP');
      expect(gemFrames[0].candidates[0].content.parts.map((p: any) => p.text).join('')).toContain(
        'Part A of pseudo-stream answer. ',
      );
      expect(shareKeys.summaries().find((s) => s.id === guest.id)?.todayByModel['gemini-4-carbon']?.requests).toBe(2);

      // 4. WorkBuddy SSE to claude-opus-4-6-假流式 -> upstream gets stream:false, client gets SSE + [DONE], charges 1 WB quota!
      observedWbBody = null;
      const wbPsResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.key}` },
        body: JSON.stringify({
          model: 'claude-opus-4-6-假流式',
          stream: true,
          messages: [{ role: 'user', content: 'WB pseudo test' }],
        }),
      });
      expect(wbPsResp.status).toBe(200);
      expect(observedWbBody?.stream).toBe(false);
      const wbPsText = await wbPsResp.text();
      expect(wbPsText.trim().endsWith('data: [DONE]')).toBe(true);
      const wbPsChunks = wbPsText
        .split('\n')
        .filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]')
        .map((l) => JSON.parse(l.slice(6)));
      expect(wbPsChunks.every((c) => c.model === 'claude-opus-4-6-假流式')).toBe(true);
      expect(wbPsChunks.map((c) => c.choices?.[0]?.delta?.reasoning_content || '').join('')).toBe('WB reasoning trace');
      expect(wbPsChunks.map((c) => c.choices?.[0]?.delta?.content || '').join('')).toBe(
        'WorkBuddy buffered full response delivered via pseudo-SSE!',
      );
      expect(wbPsChunks.find((c) => c.usage)?.usage.total_tokens).toBe(35);
      expect(shareKeys.summaries().find((s) => s.id === guest.id)?.todayByModel['wb:*']?.requests).toBe(1);

      // 5. Combined pseudoStream + antiTruncation (pg-gemini-4-carbon-假流式-抗截断): buffered 2-round continuation -> clean SSE -> 1 quota!
      geminiMode = 'COMBINED_ANTITRUNC';
      geminiCalls = 0;
      const comboResp = await fetch(`http://127.0.0.1:${gwPort}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${guest.key}` },
        body: JSON.stringify({
          model: 'pg-gemini-4-carbon-假流式-抗截断',
          stream: true,
          messages: [{ role: 'user', content: 'Combo test' }],
        }),
      });
      expect(comboResp.status).toBe(200);
      const comboText = await comboResp.text();
      const comboChunks = comboText
        .split('\n')
        .filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]')
        .map((l) => JSON.parse(l.slice(6)));
      expect(geminiCalls).toBe(2);
      expect(comboChunks.every((c) => c.model === 'pg-gemini-4-carbon-假流式-抗截断')).toBe(true);
      expect(comboChunks.map((c) => c.choices?.[0]?.delta?.content || '').join('')).toBe(
        'Buffered round one stopped early then seamlessly finished in round two!',
      );
      expect(comboChunks.find((c) => c.usage)?.usage.total_tokens).toBe(56); // 18 + 38
      expect(shareKeys.summaries().find((s) => s.id === guest.id)?.todayByModel['gemini-4-carbon']?.requests).toBe(3);

      // 6. /v1/quota exposes pseudoStreamEnabled=true, and disabling pseudoStreamEnabled hides -假流式 from /v1/models
      const qResp = await fetch(`http://127.0.0.1:${gwPort}/v1/quota`, {
        headers: { Authorization: `Bearer ${guest.key}` },
      });
      expect((await qResp.json()).pseudoStreamEnabled).toBe(true);

      await state.update((prev) => ({
        ...prev,
        config: {
          ...prev.config,
          publicAccess: { ...prev.config.publicAccess!, pseudoStreamEnabled: false },
        },
      }));
      const mOffResp = await fetch(`http://127.0.0.1:${gwPort}/v1/models`, {
        headers: { Authorization: `Bearer ${guest.key}` },
      });
      const mOffIds = ((await mOffResp.json()).data as Array<{ id: string }>).map((m) => m.id);
      expect(mOffIds).toContain('[taco小锅饭]-4C-碳基米');
      expect(mOffIds).toContain('[taco小锅饭]-4C-碳基米-抗截断');
      expect(mOffIds).not.toContain('[taco小锅饭]-4C-碳基米-假流式');
      expect(mOffIds).not.toContain('claude-opus-4-6-假流式');
    } finally {
      await gateway.stop().catch(() => {});
    }
  });
});

describe('HTTP 503 immediate 10-minute per-account model cooldown before retry', () => {
  it('returns a 10-minute cooldown for both HIGH_DEMAND 503 and generic 503 without changing 404 HIGH_DEMAND', () => {
    const now = 1_797_700_000_000;
    const hd503 = new UpstreamFailure(
      503,
      JSON.stringify({
        error: {
          message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary.',
        },
      }),
    );
    expect(hd503.kind).toBe('HIGH_DEMAND');
    const cd1 = hd503.cooldown('gemini-4-carbon', now);
    expect(cd1).not.toBeNull();
    expect(cd1!.until).toBe(now + UPSTREAM_503_COOLDOWN_MS);
    expect(cd1!.until - now).toBe(10 * 60_000);

    const generic503 = new UpstreamFailure(503, JSON.stringify({ error: { message: 'Service temporarily unavailable' } }));
    const cd2 = generic503.cooldown('gemini-4-carbon', now);
    expect(cd2).not.toBeNull();
    expect(cd2!.until).toBe(now + 10 * 60_000);

    const hd404 = new UpstreamFailure(
      404,
      JSON.stringify({ error: { message: 'Ambiguous request for service.' } }),
    );
    expect(hd404.kind).toBe('HIGH_DEMAND');
    expect(hd404.cooldown('gemini-4-carbon', now)).toBeNull();
  });

  it('skips PG 503 auto-retry, cools down only that account model for 10 minutes, and immediately fails over to next account', async () => {
    const http = await import('http');
    const zlib = await import('zlib');
    const { PlaygroundClient } = await import('../src/gateway/playgroundClient');
    const {
      activeAccountCooldown,
      defaultGatewayConfig,
      GatewayState,
      ModelQuotaStore,
      RawTrafficStore,
      RuntimeLogStore,
    } = await import('../src/gateway/stores');

    const wireFrame = [[[[[[null, 'fallback ok']], 'model'], 1]], null, [10, 5, 15], null, [null, 0], null, null, 'resp_503'];
    const gzBody = zlib.gzipSync(`)]}'\n[[${JSON.stringify(wireFrame)}]]`);

    const hitAccounts: string[] = [];
    const server = http.createServer((req, res) => {
      req.resume();
      const cookie = String(req.headers.cookie || '');
      const who = cookie.includes('sap-acc1') ? 'acc-1' : 'acc-2';
      hitAccounts.push(who);
      if (who === 'acc-1') {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary.',
            },
          }),
        );
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json+protobuf',
        'Content-Encoding': 'gzip',
      });
      res.end(gzBody);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as any).port;

    try {
      const makeAcc = (id: string, label: string) => ({
        id,
        label,
        profileId: id,
        enabled: true,
        signedIn: true,
        email: `${id}@example.com`,
        authUser: 0,
        tier: 'ULTRA' as const,
        revision: `rev-${id}`,
        verification: null,
        loginRequired: false,
        successes: 0,
        failures: 0,
        cooldowns: {},
        cooldownClearedAt: 0,
        models: null,
        storedCookies: [],
      });
      const acc1 = makeAcc('acc-1', '触发503号');
      const acc2 = makeAcc('acc-2', '备用健康号');
      const cfg = {
        ...defaultGatewayConfig(),
        routing: 'STICKY' as const,
        autoRetry: true,
        retryCount: 3,
        retryIntervalMs: 50,
      };
      const state = new GatewayState({ config: cfg, accounts: [acc1, acc2], regionPause: null }, () => {});
      const logs = new RuntimeLogStore();
      const captures = new RawTrafficStore();
      const quotas = new ModelQuotaStore();
      const signer = {
        isEditing: () => false,
        supportsAccount: () => true,
        material: async (a: any) =>
          new SessionMaterial(`SAPISID=sap-${a.id === 'acc-1' ? 'acc1' : 'acc2'}`, '', 0, 'Chrome/136', 'AIzaTest'),
        sign: async (a: any) => ({
          proof: 'proof-503',
          session: new SessionMaterial(`SAPISID=sap-${a.id === 'acc-1' ? 'acc1' : 'acc2'}`, '', 0, 'Chrome/136', 'AIzaTest'),
        }),
        acceptCookies: async () => {},
      };

      const client = new PlaygroundClient(state, signer, logs, captures, quotas, `http://127.0.0.1:${port}`);
      client.enable();
      const catalog = client.catalog();
      const spec = catalog.resolve('pg-gemini-4-carbon')!;
      const wire = WireEncoder.encode({ contents: [{ role: 'user', parts: [{ text: 'hello' }] }] }, spec.model.name);

      const retriesSeen: string[] = [];
      const texts: string[] = [];
      const before = Date.now();
      await client.generate(
        spec,
        wire,
        catalog,
        {
          record: {} as any,
          onUpdate: () => {},
          onSigned: () => {},
          onChunkObserved: () => {},
          onContinued: () => {},
          onRetry: (reason) => retriesSeen.push(reason),
        },
        undefined,
        (chunk) => {
          for (const p of chunk.parts) {
            if (typeof p.text === 'string') texts.push(p.text);
          }
        },
      );
      const after = Date.now();

      // 1. Account 1 hit exactly ONCE (no 503 auto-retry!), immediately failed over to Account 2
      expect(hitAccounts).toEqual(['acc-1', 'acc-2']);
      expect(retriesSeen).toEqual([]);
      expect(texts.join('')).toBe('fallback ok');

      // 2. Account 1's gemini-4-carbon is cooled down for 10 minutes, other models & Account 2 unaffected
      const liveAcc1 = state.account('acc-1')!;
      const liveAcc2 = state.account('acc-2')!;
      const cd4c = activeAccountCooldown(liveAcc1, 'gemini-4-carbon', after);
      expect(cd4c).not.toBeNull();
      expect(cd4c!.until).toBeGreaterThanOrEqual(before + 10 * 60_000 - 100);
      expect(cd4c!.until).toBeLessThanOrEqual(after + 10 * 60_000 + 100);
      expect(activeAccountCooldown(liveAcc1, 'gemini-4-neon', after)).toBeNull();
      expect(activeAccountCooldown(liveAcc2, 'gemini-4-carbon', after)).toBeNull();

      // 3. Next request for gemini-4-carbon skips cooled-down Account 1 directly and uses Account 2
      hitAccounts.length = 0;
      await client.generate(
        spec,
        wire,
        catalog,
        {
          record: {} as any,
          onUpdate: () => {},
          onSigned: () => {},
          onChunkObserved: () => {},
          onContinued: () => {},
          onRetry: () => {},
        },
        undefined,
        () => {},
      );
      expect(hitAccounts).toEqual(['acc-2']);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
