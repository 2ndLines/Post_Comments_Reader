import type { AdminFeedbackItem, AdminRole } from "@pcr/contracts";
import { validateLocaleDictionary } from "@pcr/ui";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { AdminRootProvider, getVisibleNavItems } from "../src/App.tsx";
import { FEEDBACK_ZH_CN } from "../src/i18n/zh-CN/feedback.ts";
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
      const { container, unmount } = render(
        <AdminRootProvider>
          <FeedbackView
            activeRole={role}
            regionCode="CN-Region"
            items={SAMPLE_FEEDBACK_ITEMS}
            onUpdateFeedback={() => undefined}
          />
        </AdminRootProvider>,
      );
      expect(container.querySelector('[data-feedback-lock="ADMIN_RBAC_FORBIDDEN"]')).not.toBeNull();
      expect(container.textContent).not.toContain("fbk_cn_20261128_01");
      expect(container.textContent).not.toContain("SUP-CN-904218");
      unmount();
    }
  });

  it("unlocks FeedbackView for ops and owner with localized labels and zero ASCII dictionary leaks", () => {
    expect(validateLocaleDictionary(FEEDBACK_ZH_CN)).toEqual([]);
    for (const role of ["ops", "owner"] as const) {
      const { container, unmount } = render(
        <AdminRootProvider>
          <FeedbackView
            activeRole={role}
            regionCode="CN-Region"
            items={SAMPLE_FEEDBACK_ITEMS}
            onUpdateFeedback={() => undefined}
          />
        </AdminRootProvider>,
      );
      expect(container.querySelector('[data-feedback-unlocked="true"]')).not.toBeNull();
      expect(container.textContent).toContain("用户意见与建议工单");
      expect(container.textContent).toContain("fbk_cn_20261128_01");
      expect(container.textContent).toContain("SUP-CN-904218");
      expect(container.textContent).not.toContain("fbk_gl_20261128_01");
      unmount();
    }
  });

  it("opens DetailDrawer on row click, validates update reason, submits update, and closes via Escape", () => {
    const onUpdateFeedback = vi.fn();
    render(
      <AdminRootProvider>
        <FeedbackView
          activeRole="ops"
          regionCode="CN-Region"
          items={SAMPLE_FEEDBACK_ITEMS}
          onUpdateFeedback={onUpdateFeedback}
        />
      </AdminRootProvider>,
    );

    fireEvent.click(screen.getByText("fbk_cn_20261128_01"));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeTruthy();
    expect(screen.getByText("意见详情 · fbk_cn_20261128_01")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: FEEDBACK_ZH_CN["feedback.form_submit"] }));
    expect(screen.getByText(FEEDBACK_ZH_CN["feedback.form_reason_error"])).toBeTruthy();
    expect(onUpdateFeedback).not.toHaveBeenCalled();

    fireEvent.change(
      screen.getByPlaceholderText(FEEDBACK_ZH_CN["feedback.form_reason_placeholder"]),
      {
        target: { value: "已核实并清除复现链接" },
      },
    );
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: FEEDBACK_ZH_CN["feedback.form_submit"] }));

    expect(onUpdateFeedback).toHaveBeenCalledWith("fbk_cn_20261128_01", {
      status: "OPEN",
      internal_note: null,
      external_ticket_ref: null,
      redact_repro_url: true,
      reason: "已核实并清除复现链接",
    });

    fireEvent.keyDown(dialog, { key: "Escape", code: "Escape", keyCode: 27 });
    expect(screen.queryByText("意见详情 · fbk_cn_20261128_01")).toBeNull();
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
