import { render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestbenchRootProvider } from "../src/App.tsx";
import { serializeVendorPricingToYaml } from "../src/lib/api/vendors.ts";
import { VendorsPage } from "../src/pages/VendorsPage.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Testbench VendorsPage jsdom rendering and YAML serializer", () => {
  it("renders Chinese labels in local and staging modes", () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise<Response>(() => undefined)),
    );

    const { container: localContainer, unmount: unmountLocal } = render(
      createElement(
        TestbenchRootProvider,
        null,
        createElement(VendorsPage, { appEnv: "local", regionCode: "CN-Region" }),
      ),
    );
    const localHtml = localContainer.innerHTML;
    expect(localHtml).toContain("模型配置与连通性检测");
    expect(localHtml).toContain("本地可编辑与检测");
    expect(localHtml).toContain("本机访问密钥管理");
    unmountLocal();

    const { container: stagingContainer, unmount: unmountStaging } = render(
      createElement(
        TestbenchRootProvider,
        null,
        createElement(VendorsPage, { appEnv: "staging", regionCode: "Global-Region" }),
      ),
    );
    const stagingHtml = stagingContainer.innerHTML;
    expect(stagingHtml).toContain("预发只读");
    expect(stagingHtml).not.toContain("本机访问密钥管理");
    unmountStaging();
  });

  it("serializes vendor pricing config with optional endpoint/protocol/env fields to YAML", () => {
    const yaml = serializeVendorPricingToYaml({
      schema_version: "1",
      region_code: "CN-Region",
      usd_to_cny_rate: 7.25,
      llm_vendors: [
        {
          provider_id: "deepseek",
          model_id: "deepseek-chat",
          currency: "CNY",
          input_micros_per_1m_tokens: 2000000,
          cached_input_micros_per_1m_tokens: 500000,
          output_micros_per_1m_tokens: 8000000,
          protocol: "openai_compatible",
          endpoint: "https://api.deepseek.com/v1",
          api_key_env_var: "DEEPSEEK_API_KEY",
          enabled: true,
        },
      ],
      tts_vendors: [
        {
          provider_id: "dashscope",
          model_id: "cosyvoice-v2",
          currency: "CNY",
          billing_mode: "PER_10K_CHARS",
          unit_price_micros: 2000000,
          protocol: "tts_ws",
          endpoint: "https://dashscope.aliyuncs.com/api/v1/services/aigc/text2audio/generation",
          api_key_env_var: "DASHSCOPE_API_KEY",
          enabled: true,
        },
      ],
    });
    expect(yaml).toContain("protocol: openai_compatible");
    expect(yaml).toContain("endpoint: https://api.deepseek.com/v1");
    expect(yaml).toContain("api_key_env_var: DEEPSEEK_API_KEY");
  });
});
