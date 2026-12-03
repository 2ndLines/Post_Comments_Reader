import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  type FetchLike,
  LlmCircuitBreaker,
  type LlmProviderConfig,
  LlmSubstrate,
  LlmSubstrateError,
  scrubSecrets,
} from "../src/modules/llm-substrate/index.ts";

const SimplePayloadSchema = z.object({ ok: z.boolean(), label: z.string() }).strict();

function makeProvider(overrides: Partial<LlmProviderConfig> = {}): LlmProviderConfig {
  return {
    providerId: overrides.providerId ?? "openai-primary",
    vendorFamily: overrides.vendorFamily ?? "openai",
    region: overrides.region ?? "Global-Region",
    protocol: overrides.protocol ?? "openai_compatible",
    baseUrl: overrides.baseUrl ?? "https://api.openai.com/v1",
    apiKey: overrides.apiKey ?? "sk-live-secret-99887766",
    modelId: overrides.modelId ?? "gpt-4o-mini",
    enabled: overrides.enabled ?? true,
    priority: overrides.priority ?? 1,
    supportedRoles: overrides.supportedRoles ?? ["selector", "translator", "verifier", "moderator"],
    timeoutMs: overrides.timeoutMs ?? 3000,
  };
}

describe("LlmCircuitBreaker callerSource isolation and half-open recovery", () => {
  it("isolates ops_llm_probe and workbench_* failures from client_stream_plan production circuit", () => {
    let nowMs = 1_000;
    const breaker = new LlmCircuitBreaker({
      cbFailThreshold: 2,
      cbCoolMs: 10_000,
      nowMs: () => nowMs,
    });

    breaker.recordFailure("ops_llm_probe", "deepseek-cn");
    breaker.recordFailure("ops_llm_probe", "deepseek-cn");
    breaker.recordFailure("workbench_script_gen", "deepseek-cn");
    breaker.recordFailure("workbench_script_gen", "deepseek-cn");

    expect(breaker.canExecute("ops_llm_probe", "deepseek-cn")).toBe(false);
    expect(breaker.canExecute("workbench_script_gen", "deepseek-cn")).toBe(false);
    // Production circuit MUST remain completely unaffected (CLOSED, 0 failures)
    expect(breaker.canExecute("client_stream_plan", "deepseek-cn")).toBe(true);
    expect(breaker.getState("client_stream_plan", "deepseek-cn").failureCount).toBe(0);

    // Cooldown elapses -> transitions to HALF_OPEN then CLOSED on success
    nowMs += 10_001;
    expect(breaker.canExecute("ops_llm_probe", "deepseek-cn")).toBe(true);
    expect(breaker.getState("ops_llm_probe", "deepseek-cn").state).toBe("HALF_OPEN");
    breaker.recordSuccess("ops_llm_probe", "deepseek-cn");
    expect(breaker.getState("ops_llm_probe", "deepseek-cn").state).toBe("CLOSED");
  });
});

describe("LlmSubstrate sequential failover, regional compliance, secret scrubbing, and adapters", () => {
  it("performs strict sequential failover (never parallel hedging) and records failoverFrom", async () => {
    let inFlight = 0;
    let maxConcurrent = 0;
    const calledUrls: string[] = [];

    const mockFetch: FetchLike = async (input) => {
      const url = String(input);
      calledUrls.push(url);
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      inFlight -= 1;

      if (url.includes("primary.example")) {
        return new Response(JSON.stringify({ error: { message: "503 busy" } }), { status: 503 });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ ok: true, label: "backup-ok" }) } }],
          usage: {
            prompt_tokens: 120,
            completion_tokens: 30,
            prompt_tokens_details: { cached_tokens: 40 },
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const substrate = new LlmSubstrate({
      providers: [
        makeProvider({
          providerId: "prov-primary",
          vendorFamily: "custom",
          baseUrl: "https://primary.example/v1",
          priority: 1,
        }),
        makeProvider({
          providerId: "prov-backup",
          vendorFamily: "custom",
          baseUrl: "https://backup.example/v1",
          priority: 2,
        }),
      ],
      fetchImpl: mockFetch,
    });

    const result = await substrate.generateStructured({
      ephemeralTaskId: "tsk_seq_failover",
      callerSource: "client_stream_plan",
      regionCode: "Global-Region",
      roleSlot: "selector",
      messages: [{ role: "user", content: "Return ok" }],
      schema: SimplePayloadSchema,
    });

    expect(maxConcurrent).toBe(1);
    expect(calledUrls).toHaveLength(2);
    expect(result.providerId).toBe("prov-backup");
    expect(result.failoverFrom).toBe("prov-primary");
    expect(result.data).toEqual({ ok: true, label: "backup-ok" });
    expect(result.inputTokens).toBe(120);
    expect(result.outputTokens).toBe(30);
    expect(result.cachedInputTokens).toBe(40);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("blocks overseas-only providers from routing in CN-Region", async () => {
    let fetchCalled = false;
    const mockFetch: FetchLike = async () => {
      fetchCalled = true;
      return new Response("{}", { status: 200 });
    };
    const substrate = new LlmSubstrate({
      providers: [
        makeProvider({
          providerId: "openai-overseas",
          vendorFamily: "openai",
          region: "ALL-Regions",
          protocol: "openai_compatible",
          baseUrl: "https://api.openai.com/v1",
        }),
        makeProvider({
          providerId: "anthropic-overseas",
          vendorFamily: "anthropic",
          region: "ALL-Regions",
          protocol: "anthropic_native",
          baseUrl: "https://api.anthropic.com",
        }),
        makeProvider({
          providerId: "gemini-overseas",
          vendorFamily: "gemini",
          region: "ALL-Regions",
          protocol: "gemini_native",
          baseUrl: "https://generativelanguage.googleapis.com",
        }),
      ],
      fetchImpl: mockFetch,
    });

    await expect(
      substrate.generateStructured({
        ephemeralTaskId: "tsk_cn_block_01",
        callerSource: "client_stream_plan",
        regionCode: "CN-Region",
        roleSlot: "selector",
        messages: [{ role: "user", content: "hi" }],
        schema: SimplePayloadSchema,
      }),
    ).rejects.toThrow(LlmSubstrateError);
    expect(fetchCalled).toBe(false);
  });

  it("scrubs API keys from thrown error messages and stacks", async () => {
    const leakedKey = "sk-SuperSecretKey99887766";
    expect(scrubSecrets(`Bad key ${leakedKey} and AIzaFakeGemKey12345`, [leakedKey])).not.toContain(
      leakedKey,
    );

    const mockFetch: FetchLike = async () =>
      new Response(JSON.stringify({ error: { message: `Invalid token near ${leakedKey}` } }), {
        status: 401,
      });

    const substrate = new LlmSubstrate({
      providers: [
        makeProvider({
          providerId: "ds-cn",
          vendorFamily: "deepseek",
          region: "CN-Region",
          baseUrl: "https://api.deepseek.com/v1",
          apiKey: leakedKey,
        }),
      ],
      fetchImpl: mockFetch,
    });

    try {
      await substrate.generateStructured({
        ephemeralTaskId: "tsk_scrub_01",
        callerSource: "ops_llm_probe",
        regionCode: "CN-Region",
        roleSlot: "selector",
        messages: [{ role: "user", content: "ping" }],
        schema: SimplePayloadSchema,
      });
      expect.unreachable("Expected LlmSubstrateError to be thrown");
    } catch (err) {
      expect(err).toBeInstanceOf(LlmSubstrateError);
      const message = err instanceof Error ? err.message : String(err);
      const stack = err instanceof Error ? (err.stack ?? "") : "";
      expect(message).not.toContain(leakedKey);
      expect(stack).not.toContain(leakedKey);
    }
  });

  it("parses raw vendor usage accurately across OpenAI, Anthropic, and Gemini protocols", async () => {
    const seenHeaders: Record<string, Record<string, string>> = {};
    const mockFetch: FetchLike = async (input, init) => {
      const url = String(input);
      const headersObj = Object.fromEntries(new Headers(init?.headers).entries());
      seenHeaders[url] = headersObj;

      if (url.includes("api.openai.com")) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ ok: true, label: "openai" }) } }],
            usage: { prompt_tokens: 210, completion_tokens: 45, prompt_cache_hit_tokens: 60 },
          }),
          { status: 200 },
        );
      }
      if (url.includes("api.anthropic.com")) {
        return new Response(
          JSON.stringify({
            content: [{ type: "text", text: JSON.stringify({ ok: true, label: "anthropic" }) }],
            usage: { input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 35 },
          }),
          { status: 200 },
        );
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        const bodyObj = JSON.parse(String(init?.body ?? "{}")) as { store?: boolean };
        expect(bodyObj.store).toBe(false);
        return new Response(
          JSON.stringify({
            steps: [
              {
                type: "model_output",
                content: [{ type: "text", text: JSON.stringify({ ok: true, label: "gemini" }) }],
              },
            ],
            usage: { input_tokens: 180, cached_tokens: 20, output_tokens: 40 },
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const substrate = new LlmSubstrate({
      providers: [
        makeProvider({
          providerId: "oa-1",
          vendorFamily: "openai",
          protocol: "openai_compatible",
          baseUrl: "https://api.openai.com/v1",
          supportedRoles: ["selector"],
        }),
        makeProvider({
          providerId: "ant-1",
          vendorFamily: "anthropic",
          protocol: "anthropic_native",
          baseUrl: "https://api.anthropic.com",
          apiKey: "sk-ant-test-1234",
          modelId: "claude-3-5-haiku-latest",
          supportedRoles: ["moderator"],
        }),
        makeProvider({
          providerId: "gem-1",
          vendorFamily: "gemini",
          protocol: "gemini_native",
          baseUrl: "https://generativelanguage.googleapis.com",
          apiKey: "AIza-gem-test-1234",
          modelId: "gemini-3.5-flash-lite",
          supportedRoles: ["verifier"],
        }),
      ],
      fetchImpl: mockFetch,
    });

    const oa = await substrate.generateStructured({
      ephemeralTaskId: "tsk_proto_oa",
      callerSource: "client_stream_plan",
      regionCode: "Global-Region",
      roleSlot: "selector",
      messages: [{ role: "user", content: "hi" }],
      schema: SimplePayloadSchema,
    });
    expect(oa.inputTokens).toBe(210);
    expect(oa.cachedInputTokens).toBe(60);
    expect(oa.outputTokens).toBe(45);
    expect(seenHeaders["https://api.openai.com/v1/chat/completions"]?.["x-ephemeral-task-id"]).toBe(
      "tsk_proto_oa",
    );

    const ant = await substrate.generateStructured({
      ephemeralTaskId: "tsk_proto_ant",
      callerSource: "client_stream_plan",
      regionCode: "Global-Region",
      roleSlot: "moderator",
      messages: [{ role: "user", content: "hi" }],
      schema: SimplePayloadSchema,
    });
    expect(ant.inputTokens).toBe(150);
    expect(ant.cachedInputTokens).toBe(50);
    expect(ant.outputTokens).toBe(35);

    const gem = await substrate.generateStructured({
      ephemeralTaskId: "tsk_proto_gem",
      callerSource: "client_stream_plan",
      regionCode: "Global-Region",
      roleSlot: "verifier",
      messages: [{ role: "user", content: "hi" }],
      schema: SimplePayloadSchema,
    });
    expect(gem.inputTokens).toBe(180);
    expect(gem.cachedInputTokens).toBe(20);
    expect(gem.outputTokens).toBe(40);
  });

  it("aborts hung provider calls via timeoutMs and trips circuit only for the active callerSource", async () => {
    const hungFetch: FetchLike = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });

    const substrate = new LlmSubstrate({
      providers: [
        makeProvider({
          providerId: "slow-prov",
          vendorFamily: "custom",
          baseUrl: "https://slow.example/v1",
          timeoutMs: 40,
        }),
      ],
      fetchImpl: hungFetch,
      cbFailThreshold: 1,
      cbCoolMs: 60_000,
    });

    await expect(
      substrate.generateStructured({
        ephemeralTaskId: "tsk_timeout_probe",
        callerSource: "ops_llm_probe",
        regionCode: "Global-Region",
        roleSlot: "selector",
        messages: [{ role: "user", content: "ping" }],
        schema: SimplePayloadSchema,
      }),
    ).rejects.toThrow(LlmSubstrateError);

    expect(substrate.circuitBreaker.canExecute("ops_llm_probe", "slow-prov")).toBe(false);
    expect(substrate.circuitBreaker.canExecute("client_stream_plan", "slow-prov")).toBe(true);
  });

  it("fails over sequentially when primary returns invalid JSON schema payload", async () => {
    const mockFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.includes("bad-schema.example")) {
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ ok: "not-a-boolean", extra: 1 }) } }],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '```json\n{"ok":true,"label":"clean"}\n```' } }],
        }),
        { status: 200 },
      );
    };

    const substrate = new LlmSubstrate({
      providers: [
        makeProvider({
          providerId: "bad-schema-primary",
          vendorFamily: "custom",
          baseUrl: "https://bad-schema.example/v1",
          priority: 1,
        }),
        makeProvider({
          providerId: "good-schema-backup",
          vendorFamily: "custom",
          baseUrl: "https://good-schema.example/v1",
          priority: 2,
        }),
      ],
      fetchImpl: mockFetch,
    });

    const result = await substrate.generateStructured({
      ephemeralTaskId: "tsk_schema_failover",
      callerSource: "client_stream_plan",
      regionCode: "Global-Region",
      roleSlot: "selector",
      messages: [{ role: "user", content: "Return ok" }],
      schema: SimplePayloadSchema,
    });
    expect(result.providerId).toBe("good-schema-backup");
    expect(result.failoverFrom).toBe("bad-schema-primary");
    expect(result.attempts[0]?.errorCode).toBe("LLM_SCHEMA_VALIDATION_FAILED");
    expect(result.data).toEqual({ ok: true, label: "clean" });
  });

  it("stops immediately on external AbortSignal without failing over or polluting circuit breakers", async () => {
    const calledUrls: string[] = [];
    const mockFetch: FetchLike = (input, init) => {
      calledUrls.push(String(input));
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted by caller", "AbortError"));
        });
      });
    };

    const substrate = new LlmSubstrate({
      providers: [
        makeProvider({
          providerId: "abort-primary",
          vendorFamily: "custom",
          baseUrl: "https://abort-primary.example/v1",
          priority: 1,
          timeoutMs: 5000,
        }),
        makeProvider({
          providerId: "abort-backup",
          vendorFamily: "custom",
          baseUrl: "https://abort-backup.example/v1",
          priority: 2,
          timeoutMs: 5000,
        }),
      ],
      fetchImpl: mockFetch,
      cbFailThreshold: 1,
    });

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 15);

    try {
      await substrate.generateStructured({
        ephemeralTaskId: "tsk_ext_abort",
        callerSource: "client_stream_plan",
        regionCode: "Global-Region",
        roleSlot: "selector",
        messages: [{ role: "user", content: "ping" }],
        schema: SimplePayloadSchema,
        signal: controller.signal,
      });
      expect.unreachable("Expected LlmSubstrateError with LLM_ABORTED");
    } catch (err) {
      expect(err).toBeInstanceOf(LlmSubstrateError);
      expect((err as LlmSubstrateError).code).toBe("LLM_ABORTED");
    }

    expect(calledUrls).toHaveLength(1);
    expect(
      substrate.circuitBreaker.getState("client_stream_plan", "abort-primary").failureCount,
    ).toBe(0);
    expect(substrate.circuitBreaker.canExecute("client_stream_plan", "abort-primary")).toBe(true);
    expect(
      substrate.circuitBreaker.getState("client_stream_plan", "abort-backup").failureCount,
    ).toBe(0);
  });

  it("catches malformed HTTP 200 JSON across adapters and scrubs secrets from LLM_INVALID_RESPONSE", async () => {
    const leakedKey = "sk-MalformedBodySecret4455";
    const mockFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.includes("malformed.example")) {
        return new Response(`{"choices": [TRUNCATED near ${leakedKey}`, { status: 200 });
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ ok: true, label: "recovered" }) } }],
        }),
        { status: 200 },
      );
    };

    const substrate = new LlmSubstrate({
      providers: [
        makeProvider({
          providerId: "malformed-primary",
          vendorFamily: "custom",
          baseUrl: "https://malformed.example/v1",
          apiKey: leakedKey,
          priority: 1,
        }),
      ],
      fetchImpl: mockFetch,
    });

    try {
      await substrate.generateStructured({
        ephemeralTaskId: "tsk_malformed_json",
        callerSource: "client_stream_plan",
        regionCode: "Global-Region",
        roleSlot: "selector",
        messages: [{ role: "user", content: "hi" }],
        schema: SimplePayloadSchema,
      });
      expect.unreachable("Expected LlmSubstrateError");
    } catch (err) {
      expect(err).toBeInstanceOf(LlmSubstrateError);
      const subErr = err as LlmSubstrateError;
      expect(subErr.attempts[0]?.errorCode).toBe("LLM_INVALID_RESPONSE");
      expect(subErr.message).not.toContain(leakedKey);
      expect(subErr.stack ?? "").not.toContain(leakedKey);
    }
  });

  it("classifies AbortSignal.timeout expiry as LLM_TIMEOUT and fails over even when external AbortSignal is attached", async () => {
    const mockFetch: FetchLike = (input, init) => {
      const url = String(input);
      if (url.includes("slow-primary.example")) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => {
              reject(init.signal?.reason ?? new DOMException("Timed out", "TimeoutError"));
            },
            { once: true },
          );
        });
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [
              { message: { content: JSON.stringify({ ok: true, label: "timeout-recovered" }) } },
            ],
          }),
          { status: 200 },
        ),
      );
    };

    const substrate = new LlmSubstrate({
      providers: [
        makeProvider({
          providerId: "slow-primary",
          vendorFamily: "custom",
          baseUrl: "https://slow-primary.example/v1",
          priority: 1,
          timeoutMs: 25,
        }),
        makeProvider({
          providerId: "fast-backup",
          vendorFamily: "custom",
          baseUrl: "https://fast-backup.example/v1",
          priority: 2,
          timeoutMs: 2000,
        }),
      ],
      fetchImpl: mockFetch,
    });

    const callerAbort = new AbortController();
    const result = await substrate.generateStructured({
      ephemeralTaskId: "tsk_composed_timeout",
      callerSource: "client_stream_plan",
      regionCode: "Global-Region",
      roleSlot: "selector",
      messages: [{ role: "user", content: "ping" }],
      schema: SimplePayloadSchema,
      signal: callerAbort.signal,
    });

    expect(result.providerId).toBe("fast-backup");
    expect(result.failoverFrom).toBe("slow-primary");
    expect(result.attempts[0]?.errorCode).toBe("LLM_TIMEOUT");
    expect(
      substrate.circuitBreaker.getState("client_stream_plan", "slow-primary").failureCount,
    ).toBe(1);
  });
});
