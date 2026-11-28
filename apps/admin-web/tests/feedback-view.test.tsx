import type { AdminFeedbackItem, AdminRole } from "@pcr/contracts";
import { LocaleProvider, validateLocaleDictionary } from "@pcr/ui";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { jsx } from "react/jsx-runtime";
import { describe, expect, it, vi } from "vitest";
import { getVisibleNavItems } from "../src/App.tsx";
import { FEEDBACK_ZH_CN } from "../src/i18n/zh-CN/feedback.ts";
import { ADMIN_ZH_CN_MESSAGES } from "../src/i18n/zh-CN/index.ts";
import { createAdminApiClient } from "../src/lib/admin-api-client.ts";
import {
  FeedbackView,
  SAMPLE_FEEDBACK_ITEMS,
  filterFeedbackItems,
  validateFeedbackUpdateInput,
} from "../src/views/feedback/FeedbackView.tsx";

describe("Admin Web FeedbackView RBAC, filtering, localization, and API client alignment", () => {
  it("hides feedback navigation for viewer/compliance and shows it strictly for ops/owner", () => {
    expect(getVisibleNavItems("viewer").some((item) => item.id === "feedback")).toBe(false);
    expect(getVisibleNavItems("compliance").some((item) => item.id === "feedback")).toBe(false);
    expect(getVisibleNavItems("ops").some((item) => item.id === "feedback")).toBe(true);
    expect(getVisibleNavItems("owner").some((item) => item.id === "feedback")).toBe(true);
  });

  it("locks FeedbackView for viewer and compliance without rendering user feedback content", () => {
    const blockedRoles: readonly AdminRole[] = ["viewer", "compliance"];
    for (const role of blockedRoles) {
      const html = renderToStaticMarkup(
        jsx(LocaleProvider, {
          messages: ADMIN_ZH_CN_MESSAGES,
          children: createElement(FeedbackView, {
            activeRole: role,
            regionCode: "CN-Region",
            items: SAMPLE_FEEDBACK_ITEMS,
            onUpdateFeedback: () => undefined,
          }),
        }),
      );
      expect(html).toContain('data-feedback-lock="ADMIN_RBAC_FORBIDDEN"');
      expect(html).not.toContain("fbk_cn_20261128_01");
      expect(html).not.toContain("SUP-CN-904218");
    }
  });

  it("unlocks FeedbackView for ops and owner with localized labels and zero ASCII dictionary leaks", () => {
    expect(validateLocaleDictionary(FEEDBACK_ZH_CN)).toEqual([]);
    for (const role of ["ops", "owner"] as const) {
      const html = renderToStaticMarkup(
        jsx(LocaleProvider, {
          messages: ADMIN_ZH_CN_MESSAGES,
          children: createElement(FeedbackView, {
            activeRole: role,
            regionCode: "CN-Region",
            items: SAMPLE_FEEDBACK_ITEMS,
            onUpdateFeedback: () => undefined,
          }),
        }),
      );
      expect(html).toContain('data-feedback-unlocked="true"');
      expect(html).toContain("用户意见与建议工单");
      expect(html).toContain("fbk_cn_20261128_01");
      expect(html).toContain("SUP-CN-904218");
      expect(html).not.toContain("fbk_gl_20261128_01");
    }
  });

  it("filters feedback strictly by region, status, supportCode, and taskId and validates update reason", () => {
    const erasedItem: AdminFeedbackItem = {
      feedback_id: "fbk_cn_20261128_02",
      region_code: "CN-Region",
      support_code: null,
      content: "已注销账号意见",
      app_version: "2.6.0",
      os_version: "18.2",
      recent_task_ids: ["tsk_cn_009"],
      status: "CLOSED",
      internal_note: "已关闭",
      external_ticket_ref: null,
      repro_url_redacted: true,
      created_at_epoch_ms: 1_760_000_050_000,
      updated_at_epoch_ms: 1_760_000_060_000,
    };
    const combined = [...SAMPLE_FEEDBACK_ITEMS, erasedItem];

    expect(
      filterFeedbackItems(combined, "CN-Region", {
        status: "ALL",
        supportCode: "",
        taskId: "",
      }).map((item) => item.feedback_id),
    ).toEqual(["fbk_cn_20261128_02", "fbk_cn_20261128_01"]);

    expect(
      filterFeedbackItems(combined, "CN-Region", {
        status: "OPEN",
        supportCode: "SUP-CN-904218",
        taskId: "tsk_cn_002",
      }),
    ).toHaveLength(1);

    expect(
      filterFeedbackItems(combined, "CN-Region", {
        status: "ALL",
        supportCode: "",
        taskId: "tsk_nonexistent",
      }),
    ).toHaveLength(0);

    expect(validateFeedbackUpdateInput(" ").valid).toBe(false);
    expect(validateFeedbackUpdateInput("a").valid).toBe(false);
    expect(validateFeedbackUpdateInput("清理复现链接").valid).toBe(true);
  });

  it("calls listFeedback and updateFeedback via ADMIN_ROUTE_BY_ID contract paths", async () => {
    const calls: Array<{ readonly url: string; readonly method: string }> = [];
    const sample = SAMPLE_FEEDBACK_ITEMS[0];
    if (!sample) {
      throw new Error("Missing sample feedback fixture");
    }
    const updatedSample: AdminFeedbackItem = {
      ...sample,
      status: "CLOSED",
      repro_url_redacted: true,
      content: "切到下一章偶发延迟，复现帖 [REDACTED_URL] 请帮忙看看。",
    };
    const responses = [
      new Response(JSON.stringify({ items: [sample] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
      new Response(JSON.stringify(updatedSample), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ];
    const mockFetch = vi.fn<typeof fetch>(async (input, init) => {
      calls.push({ url: String(input), method: init?.method ?? "GET" });
      const next = responses.shift();
      if (!next) {
        throw new Error("Unexpected fetch");
      }
      return next;
    });

    const client = createAdminApiClient({
      adminApiBaseUrl: "https://admin.example.test",
      regionCode: "CN-Region",
      sessionToken: "sess_ops_fbk",
      fetchImpl: mockFetch,
    });

    const listed = await client.listFeedback({
      status: "OPEN",
      supportCode: "SUP-CN-904218",
      taskId: "tsk_cn_001",
    });
    expect(listed.items).toHaveLength(1);

    const updated = await client.updateFeedback(sample.feedback_id, {
      status: "CLOSED",
      redact_repro_url: true,
      reason: "复现完毕清除外链",
    });
    expect(updated.repro_url_redacted).toBe(true);
    expect(calls).toEqual([
      {
        url: "https://admin.example.test/v3/admin/feedback?status=OPEN&support_code=SUP-CN-904218&task_id=tsk_cn_001",
        method: "GET",
      },
      {
        url: `https://admin.example.test/v3/admin/feedback/${encodeURIComponent(sample.feedback_id)}`,
        method: "PATCH",
      },
    ]);
  });
});
