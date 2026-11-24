import {
  CheckCheck,
  Lock,
  RefreshCcw,
  ScrollText,
  SearchCheck,
  Trash2,
  XCircle,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { GenericPayloadDiffTable } from "../components/governance-charts";
import {
  AlertBanner,
  EmptyStateBox,
  MetricCard,
  ModalDialog,
  ReadOnlyRoleBadge,
  ScrollableTableWrap,
  SideSheet,
  StatusBadge,
  Tabs,
  TabsList,
  TabsTrigger,
  UnitNumberInput,
} from "../components/ui-primitives";
import { AdminApiError } from "../protocols/api-client";
import {
  ACTION_BUTTON_COPY,
  ADMIN_ROLE_LABELS,
  APPROVAL_STATUS_LABELS,
  AUDIT_ACTION_LABELS,
  CHANGE_REQUEST_KIND_LABELS,
  COMPENSATION_REASON_LABELS,
  EMPTY_STATE_COPY,
  ERASURE_JOB_STATUS_LABELS,
  GATE_AND_SECURITY_COPY,
  LEDGER_EVENT_LABELS,
  METRIC_TITLES,
  NAV_ITEM_LABELS,
  SUBSCRIPTION_TIER_LABELS,
  formatDays,
  formatElapsedHoursMin,
  formatEpochTimestamp,
  formatSec,
  interpolateCopy,
} from "../protocols/copy-dict";
import { DEFAULT_GOVERNANCE_THRESHOLDS, computeGenericPayloadDiff } from "../protocols/invariants";
import { canApproveChangeRequest } from "../protocols/rbac-nav";
import type {
  AdminAuditLogEntry,
  AdminRole,
  AuditActionKind,
  ChangeRequestItem,
  CompensationReason,
  ErasureTrackingJobItem,
  SanitizedAccountSupportView,
} from "../protocols/types";
import type { ViewCommonProps } from "./ops-views";

function toGovErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "合规或审批服务请求处理失败";
}

function resolveChangeRequestGateBadge(item: ChangeRequestItem): {
  readonly passed: boolean;
  readonly label: string;
} {
  const needsGoldenGate =
    item.request_kind === "RUNTIME_PARAMS" || item.request_kind === "AB_EXPERIMENT";
  if (needsGoldenGate) {
    const passed = item.schema_check_passed && item.golden_gate_passed;
    return {
      passed,
      label: passed ? "Schema 与黄金集通过" : "前置门禁未通过",
    };
  }
  return {
    passed: item.schema_check_passed,
    label: item.schema_check_passed ? "Schema 契约校验通过" : "Schema 校验未通过",
  };
}

function AccountResultDetail(props: {
  readonly view: SanitizedAccountSupportView;
  readonly isSupport: boolean;
  readonly onOpenCompModal: () => void;
}): ReactNode {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
      <div className="surface-card">
        <div className="page-header-row" style={{ alignItems: "center" }}>
          <div>
            <h2 className="section-title">单点命中账户最小可见元数据摘要</h2>
            <p className="metric-card-sub">
              脱敏标识: <span className="mono-code">{props.view.masked_account_id}</span> |
              注册归属区: <span className="mono-code">{props.view.home_region}</span>
            </p>
          </div>
          {props.isSupport ? (
            <button type="button" className="btn btn-primary" onClick={props.onOpenCompModal}>
              {ACTION_BUTTON_COPY.submitCompensationRequest}
            </button>
          ) : (
            <ReadOnlyRoleBadge />
          )}
        </div>

        <div className="kpi-grid-4">
          <MetricCard
            title="当前订阅档位"
            valueText={props.view.subscription_tier}
            unit={SUBSCRIPTION_TIER_LABELS[props.view.subscription_tier]}
            subtitle={
              props.view.subscription_expires_epoch_ms
                ? `有效期至: ${formatEpochTimestamp(props.view.subscription_expires_epoch_ms)}`
                : "长期免费基础档"
            }
          />
          <MetricCard
            title={METRIC_TITLES.govRemainingMonthlyQuotaSec}
            valueText={formatSec(props.view.remaining_monthly_standard_sec)}
            subtitle="按 1.0x 标准语速折算云端合成余额"
          />
          <MetricCard
            title="当日公平使用已消耗次数"
            valueText={`${props.view.daily_fup_used_count} / ${props.view.daily_fup_limit_count}`}
            unit="次/day"
            subtitle="r_daily_fup 单日采编与重生成频控"
          />
        </div>
      </div>

      <div className="surface-card">
        <h2 className="section-title">最近周期配额变动脱敏流水 (零帖子标识与零外链)</h2>
        <ScrollableTableWrap>
          <table className="data-table">
            <thead>
              <tr>
                <th>发生时间 (UTC)</th>
                <th>变动事件枚举</th>
                <th className="col-num">变动标准时长 (sec)</th>
                <th>公共缓存免扣标识</th>
              </tr>
            </thead>
            <tbody>
              {props.view.recent_ledger_events.map((ev) => (
                <tr key={`${ev.occurred_at_epoch_ms}-${ev.event_code}`}>
                  <td className="mono-code">{formatEpochTimestamp(ev.occurred_at_epoch_ms)}</td>
                  <td>
                    <span className="mono-code" style={{ marginRight: "6px" }}>
                      {ev.event_code}
                    </span>
                    <span>{LEDGER_EVENT_LABELS[ev.event_code]}</span>
                  </td>
                  <td className="col-num">
                    {ev.delta_standard_sec > 0
                      ? `+${ev.delta_standard_sec} sec`
                      : `${ev.delta_standard_sec} sec`}
                  </td>
                  <td>
                    {ev.cache_hit_exempt ? (
                      <StatusBadge tone="healthy" label="PUBLIC 命中免扣" />
                    ) : (
                      <span className="metric-card-sub">标准核销/入账</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollableTableWrap>
      </div>
    </div>
  );
}

export function AccountLookupView(props: ViewCommonProps): ReactNode {
  const [credKind, setCredKind] = useState<"ACCOUNT_ID" | "STORE_TX">("ACCOUNT_ID");
  const [credValue, setCredValue] = useState("");
  const [ticketRef, setTicketRef] = useState("");
  const [lookupState, setLookupState] = useState<"INITIAL" | "NOT_FOUND" | "HIT">("INITIAL");
  const [accountView, setAccountView] = useState<SanitizedAccountSupportView | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [compModalOpen, setCompModalOpen] = useState(false);
  const [compReason, setCompReason] = useState<CompensationReason>("SYSTEM_FAULT_DEDUCTION");
  const [compSec, setCompSec] = useState(600);
  const [receiptMsg, setReceiptMsg] = useState<string | null>(null);

  const isSupport = props.roles.includes("SUPPORT");
  const demoAccountId =
    props.regionCode === "CN-Region" ? "acc_cn_masked_8801" : "acc_gl_masked_7701";
  const demoTxId = props.regionCode === "CN-Region" ? "txn_apple_cn_90001" : "txn_stripe_gl_80001";

  const handleLookup = async () => {
    setFormError(null);
    if (ticketRef.trim().length < 4) {
      setFormError(GATE_AND_SECURITY_COPY.ticketRefRequiredError);
      return;
    }
    try {
      const res = await props.client.lookupAccount({
        ticket_ref_id: ticketRef.trim(),
        ...(credKind === "ACCOUNT_ID"
          ? { exact_masked_account_id: credValue.trim() }
          : { store_transaction_id: credValue.trim() }),
      });
      setAccountView(res);
      setLookupState("HIT");
    } catch (err) {
      if (err instanceof AdminApiError && err.errorCode === "RESOURCE_NOT_FOUND") {
        setAccountView(null);
        setLookupState("NOT_FOUND");
      } else {
        setFormError(toGovErrorMessage(err));
      }
    }
  };

  const overCompCap =
    compSec <= 0 ||
    !Number.isInteger(compSec) ||
    compSec > DEFAULT_GOVERNANCE_THRESHOLDS.q_comp_max_sec;

  const handleSubmitCompensation = async () => {
    if (!accountView || overCompCap) return;
    try {
      setFormError(null);
      const req = await props.client.submitChangeRequest({
        request_kind: "QUOTA_COMPENSATION",
        ticket_ref_id: ticketRef.trim(),
        after_payload: {
          masked_account_id: accountView.masked_account_id,
          compensation_standard_sec: compSec,
          reason: compReason,
        },
      });
      setCompModalOpen(false);
      setReceiptMsg(
        interpolateCopy(GATE_AND_SECURITY_COPY.compensationSubmittedReceipt, {
          ticket_id: req.request_id,
          comp_sec: compSec,
          region_code: props.regionCode,
        }),
      );
    } catch (err) {
      setCompModalOpen(false);
      setFormError(toGovErrorMessage(err));
    }
  };

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.governance.account_lookup"]}</h1>
          <p className="page-subtitle">
            凭精确账户标识或订单号查询单条记录，不提供列表翻页。每次查询写入审计表。
          </p>
        </div>
      </div>

      {receiptMsg ? (
        <AlertBanner tone="pending" title="人工配额补偿申请已入列" description={receiptMsg} />
      ) : null}

      <div className="surface-card" style={{ maxWidth: "820px" }}>
        <div className="form-grid">
          <div className="form-field">
            <label htmlFor="lookup-cred-kind" className="form-label">
              精确凭据类型
            </label>
            <select
              id="lookup-cred-kind"
              className="select-control"
              value={credKind}
              onChange={(ev) => setCredKind(ev.target.value as "ACCOUNT_ID" | "STORE_TX")}
            >
              <option value="ACCOUNT_ID">精确账户脱敏标识 (exact_masked_account_id)</option>
              <option value="STORE_TX">应用商店订阅交易单号 (store_transaction_id)</option>
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="lookup-ticket-ref" className="form-label">
              关联外部客诉工单编号 (必填)
            </label>
            <input
              id="lookup-ticket-ref"
              autoComplete="off"
              className="input-control mono-code"
              value={ticketRef}
              onChange={(ev) => setTicketRef(ev.target.value)}
              placeholder="例如 CS-2026-88412"
            />
          </div>
        </div>

        <div className="form-field">
          <label htmlFor="lookup-cred-val" className="form-label">
            精确凭据字符串
          </label>
          <input
            id="lookup-cred-val"
            autoComplete="off"
            className="input-control mono-code"
            value={credValue}
            onChange={(ev) => setCredValue(ev.target.value)}
            placeholder={credKind === "ACCOUNT_ID" ? demoAccountId : demoTxId}
          />
          <span className="field-hint">{GATE_AND_SECURITY_COPY.exactCredentialHelper}</span>
          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", marginTop: "4px" }}>
            <button
              type="button"
              className="btn"
              style={{ minHeight: "26px", padding: "2px 8px", fontSize: "12px" }}
              onClick={() => {
                setCredKind("ACCOUNT_ID");
                setCredValue(demoAccountId);
                setTicketRef("CS-2026-88412");
              }}
            >
              快捷填入本区域演练账户 ({demoAccountId})
            </button>
            <button
              type="button"
              className="btn"
              style={{ minHeight: "26px", padding: "2px 8px", fontSize: "12px" }}
              onClick={() => {
                setCredKind("STORE_TX");
                setCredValue(demoTxId);
                setTicketRef("CS-2026-88419");
              }}
            >
              快捷填入演练交易单号 ({demoTxId})
            </button>
          </div>
        </div>

        {formError ? (
          <span className="field-error" role="alert">
            {formError}
          </span>
        ) : null}

        <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}>
          <button
            type="button"
            className="btn"
            onClick={() => {
              setCredValue("");
              setTicketRef("");
              setAccountView(null);
              setLookupState("INITIAL");
              setFormError(null);
            }}
          >
            {ACTION_BUTTON_COPY.clearLookupCredential}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={credValue.trim().length < 6}
            onClick={() => void handleLookup()}
          >
            <SearchCheck size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{ACTION_BUTTON_COPY.executeSingleLookup}</span>
          </button>
        </div>
      </div>

      {lookupState === "INITIAL" ? (
        <EmptyStateBox
          icon={<SearchCheck size={20} strokeWidth={1.75} aria-hidden="true" />}
          title={EMPTY_STATE_COPY.accountLookupInitial.title}
          description={EMPTY_STATE_COPY.accountLookupInitial.description}
        />
      ) : lookupState === "NOT_FOUND" ? (
        <EmptyStateBox
          icon={<XCircle size={20} strokeWidth={1.75} aria-hidden="true" />}
          title={EMPTY_STATE_COPY.accountLookupNotFound.title}
          description={interpolateCopy(EMPTY_STATE_COPY.accountLookupNotFound.description, {
            region_code: props.regionCode,
          })}
        />
      ) : accountView ? (
        <AccountResultDetail
          view={accountView}
          isSupport={isSupport}
          onOpenCompModal={() => setCompModalOpen(true)}
        />
      ) : null}

      <ModalDialog
        open={compModalOpen}
        title={ACTION_BUTTON_COPY.submitCompensationRequest}
        regionCode={props.regionCode}
        onClose={() => setCompModalOpen(false)}
        footer={
          <>
            <button type="button" className="btn" onClick={() => setCompModalOpen(false)}>
              {ACTION_BUTTON_COPY.cancelCompensation}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={overCompCap}
              onClick={() => void handleSubmitCompensation()}
            >
              {ACTION_BUTTON_COPY.submitCompensationRequest}
            </button>
          </>
        }
      >
        <div className="form-grid">
          <div className="form-field">
            <label htmlFor="comp-readonly-acct" className="form-label">
              目标账户脱敏标识
            </label>
            <input
              id="comp-readonly-acct"
              className="input-control mono-code"
              value={accountView?.masked_account_id ?? ""}
              readOnly
            />
          </div>
          <div className="form-field">
            <label htmlFor="comp-readonly-ticket" className="form-label">
              绑定外部客诉工单号
            </label>
            <input
              id="comp-readonly-ticket"
              className="input-control mono-code"
              value={ticketRef}
              readOnly
            />
          </div>
        </div>
        <div className="form-field">
          <label htmlFor="comp-reason-select" className="form-label">
            封闭补偿原因枚举 (禁止写入客诉自由文本原文)
          </label>
          <select
            id="comp-reason-select"
            className="select-control mono-code"
            value={compReason}
            onChange={(ev) => setCompReason(ev.target.value as CompensationReason)}
          >
            {(Object.keys(COMPENSATION_REASON_LABELS) as CompensationReason[]).map((code) => (
              <option key={code} value={code}>
                {code} · {COMPENSATION_REASON_LABELS[code]}
              </option>
            ))}
          </select>
        </div>
        <UnitNumberInput
          label="申请补偿云端合成标准时长"
          value={compSec}
          unit="sec"
          min={60}
          max={DEFAULT_GOVERNANCE_THRESHOLDS.q_comp_max_sec}
          step={60}
          hint={`单笔客诉补偿硬上限: ${formatSec(DEFAULT_GOVERNANCE_THRESHOLDS.q_comp_max_sec)}`}
          {...(overCompCap
            ? {
                errorMessage: interpolateCopy(GATE_AND_SECURITY_COPY.compensationCapExceeded, {
                  input_sec: compSec,
                  q_comp_max_sec: DEFAULT_GOVERNANCE_THRESHOLDS.q_comp_max_sec,
                }),
              }
            : {})}
          onChange={setCompSec}
        />
      </ModalDialog>
    </>
  );
}

function ErasureSubstepDetail(props: {
  readonly job: ErasureTrackingJobItem;
  readonly isDevops: boolean;
  readonly onRetry: (jobId: string) => void;
}): ReactNode {
  const steps = [
    { name: "1. 区域账户主记录与配额账本擦除", ok: props.job.ledger_erased, elapsed: "4 min" },
    {
      name: "2. 活跃 SSE 流式会话强制终止与令牌吊销",
      ok: props.job.sessions_erased,
      elapsed: "2 min",
    },
    {
      name: "3. 云端 PRIVATE 私有缓存加密密钥销毁与块释放",
      ok: props.job.private_keys_shredded,
      elapsed: "18 min",
    },
    {
      name: "4. 客户端本机数据销毁信令下发回执",
      ok: props.job.client_wipe_dispatched,
      elapsed: "14 min",
    },
  ];
  const hasFailedStep = steps.some((s) => !s.ok) && props.job.job_status !== "COMPLETED";

  return (
    <div className="surface-card">
      <div className="page-header-row" style={{ alignItems: "center" }}>
        <h2 className="section-title">任务 {props.job.job_id} 子存储域级联清理状态明细</h2>
        {props.isDevops && hasFailedStep ? (
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => props.onRetry(props.job.job_id)}
          >
            <RefreshCcw size={14} strokeWidth={1.75} aria-hidden="true" />
            <span>{ACTION_BUTTON_COPY.triggerSubstepRetry}</span>
          </button>
        ) : null}
      </div>
      <ScrollableTableWrap>
        <table className="data-table">
          <thead>
            <tr>
              <th>子存储域清理步骤</th>
              <th>执行状态</th>
              <th className="col-num">步骤耗时 (min)</th>
            </tr>
          </thead>
          <tbody>
            {steps.map((s) => (
              <tr key={s.name}>
                <td>{s.name}</td>
                <td>
                  {s.ok ? (
                    <StatusBadge tone="healthy" label="已回执完成" />
                  ) : (
                    <StatusBadge tone="p0" label="待执行或需重试" />
                  )}
                </td>
                <td className="col-num">{s.elapsed}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollableTableWrap>
    </div>
  );
}

export function ErasureTrackingView(props: ViewCommonProps): ReactNode {
  const [jobs, setJobs] = useState<readonly ErasureTrackingJobItem[]>([]);
  const [receiptQuery, setReceiptQuery] = useState("");
  const [expandedJobId, setExpandedJobId] = useState<string>("");
  const [retryNotice, setRetryNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isDevops = props.roles.includes("DEVOPS");
  const isSupportOnly =
    props.roles.includes("SUPPORT") && !isDevops && !props.roles.includes("APPROVER");

  const reload = useCallback(async () => {
    try {
      setErrorMsg(null);
      const res = await props.client.listErasureJobs();
      setJobs(res.jobs);
      if (res.jobs[0] && !expandedJobId) {
        setExpandedJobId(res.jobs[0].job_id);
      }
    } catch (err) {
      setErrorMsg(toGovErrorMessage(err));
    }
  }, [props.client, expandedJobId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const riskJob = jobs.find((j) => j.job_status === "SLA_BREACH_RISK" || j.elapsed_min >= 1200);
  const visibleJobs = isSupportOnly
    ? receiptQuery.trim()
      ? jobs.filter((j) => j.job_id === receiptQuery.trim())
      : []
    : jobs;
  const activeDetailJob = visibleJobs.find((j) => j.job_id === expandedJobId) ?? null;

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.governance.erasure_tracking"]}</h1>
          <p className="page-subtitle">
            查看账户注销后 24 hours 数据擦除任务进度与各存储域完成回执。
          </p>
        </div>
      </div>

      {errorMsg ? (
        <AlertBanner tone="p0" title="擦除履约查询或重试失败" description={errorMsg} />
      ) : null}

      {retryNotice ? (
        <AlertBanner tone="healthy" title="幂等重试已下发" description={retryNotice} />
      ) : null}

      {riskJob ? (
        <AlertBanner
          tone="p0"
          title="24 hours 数据擦除履约高优告警"
          description={interpolateCopy(GATE_AND_SECURITY_COPY.erasureBreachOrFailedAlert, {
            erasure_task_id: riskJob.job_id,
            elapsed_hours: Math.floor(riskJob.elapsed_min / 60),
            elapsed_min: riskJob.elapsed_min % 60,
            failed_step_name: "private_keys_shredded",
          })}
        />
      ) : null}

      {isSupportOnly ? (
        <div className="surface-card" style={{ maxWidth: "640px" }}>
          <div className="form-field">
            <label htmlFor="support-erasure-receipt" className="form-label">
              输入用户擦除回执单号单点查询履约状态
            </label>
            <input
              id="support-erasure-receipt"
              className="input-control mono-code"
              value={receiptQuery}
              onChange={(ev) => setReceiptQuery(ev.target.value)}
              placeholder={jobs[0]?.job_id ?? "ers_cn_risk_03"}
            />
          </div>
        </div>
      ) : null}

      {visibleJobs.length === 0 ? (
        <EmptyStateBox
          icon={<Trash2 size={20} strokeWidth={1.75} aria-hidden="true" />}
          title={EMPTY_STATE_COPY.erasureNoTimeout.title}
          description={interpolateCopy(EMPTY_STATE_COPY.erasureNoTimeout.description, {
            region_code: props.regionCode,
          })}
        />
      ) : (
        <ScrollableTableWrap>
          <table className="data-table">
            <thead>
              <tr>
                <th>擦除任务单号</th>
                <th>关联标识 (完结后自动隐去)</th>
                <th className="col-num">{METRIC_TITLES.govErasureElapsedHours}</th>
                <th className="col-num">24 hours 倒计时进度</th>
                <th>履约状态</th>
                <th>步骤明细</th>
              </tr>
            </thead>
            <tbody>
              {visibleJobs.map((job) => {
                const pctOf24h = Math.min(100, Math.round((job.elapsed_min / 1440) * 100));
                const tone =
                  job.job_status === "COMPLETED"
                    ? "healthy"
                    : job.job_status === "SLA_BREACH_RISK" || job.elapsed_min >= 1200
                      ? "p0"
                      : "warning";
                return (
                  <tr key={job.job_id}>
                    <td className="mono-code">{job.job_id}</td>
                    <td className="mono-code">
                      {job.job_status === "COMPLETED" ? "已完结脱敏归档" : job.masked_account_ref}
                    </td>
                    <td className="col-num">{formatElapsedHoursMin(job.elapsed_min)}</td>
                    <td className="col-num">{pctOf24h}% / 24 hours</td>
                    <td>
                      <StatusBadge
                        tone={tone}
                        code={job.job_status}
                        label={ERASURE_JOB_STATUS_LABELS[job.job_status]}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => setExpandedJobId(job.job_id)}
                      >
                        展开子步骤
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollableTableWrap>
      )}

      {activeDetailJob ? (
        <ErasureSubstepDetail
          job={activeDetailJob}
          isDevops={isDevops}
          onRetry={(jobId) => {
            props.client
              .retryErasureJob(jobId)
              .then(async () => {
                setRetryNotice(`已触发任务 ${jobId} 失败子步骤幂等重试并写入操作审计。`);
                await reload();
              })
              .catch((err: unknown) => setErrorMsg(toGovErrorMessage(err)));
          }}
        />
      ) : null}
    </>
  );
}

function ApprovalReviewDrawer(props: {
  readonly item: ChangeRequestItem | null;
  readonly regionCode: ViewCommonProps["regionCode"];
  readonly currentAdminId: string;
  readonly currentRoles: readonly AdminRole[];
  readonly onClose: () => void;
  readonly onApprove: (id: string, comment: string) => Promise<void>;
  readonly onReject: (id: string, comment: string) => Promise<void>;
}): ReactNode {
  const [reviewComment, setReviewComment] = useState(
    "已核验契约边界、评测门禁与业务工单，批准生效",
  );

  if (!props.item) return null;
  const req = props.item;
  const decision = canApproveChangeRequest({
    approverAdminId: props.currentAdminId,
    approverRoles: props.currentRoles,
    proposedByAdminId: req.proposed_by_admin_id,
    approvalStatus: req.approval_status,
  });
  const isSelfProposed = req.proposed_by_admin_id === props.currentAdminId;
  const payloadDiffs = computeGenericPayloadDiff(req.before_payload, req.after_payload);

  return (
    <SideSheet
      open={true}
      title={`异人复核审阅面板 · ${req.request_id}`}
      regionCode={props.regionCode}
      onClose={props.onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={props.onClose}>
            {ACTION_BUTTON_COPY.closeReviewPanel}
          </button>
          {req.approval_status === "PENDING_APPROVAL" ? (
            <>
              <button
                type="button"
                className="btn btn-danger"
                disabled={!decision.allowed || reviewComment.trim().length < 2}
                onClick={() => void props.onReject(req.request_id, reviewComment)}
              >
                {ACTION_BUTTON_COPY.rejectChangeRequest}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={!decision.allowed || reviewComment.trim().length < 2}
                onClick={() => void props.onApprove(req.request_id, reviewComment)}
              >
                {ACTION_BUTTON_COPY.approveAndApply}
              </button>
            </>
          ) : null}
        </>
      }
    >
      {req.approval_status === "PENDING_APPROVAL" && isSelfProposed ? (
        <AlertBanner
          tone="pending"
          title="MAKER_CHECKER_VIOLATION · 职责分离硬性阻断"
          description={GATE_AND_SECURITY_COPY.makerCheckerSelfBlockBanner}
        />
      ) : null}

      {req.approval_status === "PENDING_APPROVAL" &&
      !isSelfProposed &&
      !props.currentRoles.includes("APPROVER") ? (
        <AlertBanner
          tone="neutral"
          title="仅限独立 APPROVER 执行审批决议"
          description="当前会话角色不含 APPROVER 权限，仅可只读查看差异。可在顶部切换至 赵安全官 (APPROVER) 执行批准。"
        />
      ) : null}

      <ScrollableTableWrap>
        <table className="data-table">
          <tbody>
            <tr>
              <th>变更单类型</th>
              <td>
                <span className="mono-code">{req.request_kind}</span> ·{" "}
                {CHANGE_REQUEST_KIND_LABELS[req.request_kind]}
              </td>
            </tr>
            <tr>
              <th>发起人账号与角色</th>
              <td className="mono-code">
                {req.proposed_by_admin_id} ({req.proposed_by_role})
              </td>
            </tr>
            <tr>
              <th>关联需求或工单号</th>
              <td className="mono-code">{req.ticket_ref_id ?? "未绑定"}</td>
            </tr>
            <tr>
              <th>自动前置门禁状态</th>
              <td>
                <StatusBadge
                  tone={resolveChangeRequestGateBadge(req).passed ? "healthy" : "p0"}
                  label={resolveChangeRequestGateBadge(req).label}
                />
              </td>
            </tr>
          </tbody>
        </table>
      </ScrollableTableWrap>

      <h3 className="metric-card-title">变更前后结构化字段级 Diff 对比</h3>
      <GenericPayloadDiffTable items={payloadDiffs} />

      {req.approval_status === "PENDING_APPROVAL" ? (
        <div className="form-field">
          <label htmlFor="approver-comment-select" className="form-label">
            受控审阅结论说明
          </label>
          <select
            id="approver-comment-select"
            className="select-control"
            value={reviewComment}
            onChange={(ev) => setReviewComment(ev.target.value)}
          >
            <option value="已核验契约边界、评测门禁与业务工单，批准生效">
              已核验契约边界、评测门禁与业务工单，批准生效
            </option>
            <option value="已完成双人交叉核查，风险可控予以放行">
              已完成双人交叉核查，风险可控予以放行
            </option>
            <option value="变更依据或参数幅度需补充评估，予以驳回">
              变更依据或参数幅度需补充评估，予以驳回
            </option>
          </select>
        </div>
      ) : null}
    </SideSheet>
  );
}

export function ApprovalsView(props: ViewCommonProps): ReactNode {
  const isApprover = props.roles.includes("APPROVER");
  const [activeQueue, setActiveQueue] = useState(isApprover ? "pending" : "mine");
  const [requests, setRequests] = useState<readonly ChangeRequestItem[]>([]);
  const [reviewingItem, setReviewingItem] = useState<ChangeRequestItem | null>(null);
  const [actionBanner, setActionBanner] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setErrorMsg(null);
      const res = await props.client.listChangeRequests();
      setRequests(res.requests);
    } catch (err) {
      setErrorMsg(toGovErrorMessage(err));
    }
  }, [props.client]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    setActiveQueue(isApprover ? "pending" : "mine");
  }, [isApprover]);

  const filteredRequests = requests.filter((r) => {
    if (activeQueue === "pending") return r.approval_status === "PENDING_APPROVAL";
    if (activeQueue === "mine") return r.proposed_by_admin_id === props.adminId;
    return r.approval_status !== "PENDING_APPROVAL";
  });

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.governance.approvals"]}</h1>
          <p className="page-subtitle">
            审批待生效配置与配额补偿申请。提交人与审批人必须为不同账号。
          </p>
        </div>
        <Tabs defaultValue={activeQueue} value={activeQueue} onValueChange={setActiveQueue}>
          <TabsList ariaLabel="异人复核队列分区切换">
            <TabsTrigger value="pending">待我复核</TabsTrigger>
            <TabsTrigger value="mine">我发起的申请</TabsTrigger>
            <TabsTrigger value="archived">审批历史归档</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {errorMsg ? <AlertBanner tone="p0" title="审批流请求被拒绝" description={errorMsg} /> : null}

      {actionBanner ? (
        <AlertBanner
          tone="healthy"
          title="异人审批决议已生效并写入审计表"
          description={actionBanner}
        />
      ) : null}

      {filteredRequests.length === 0 ? (
        <EmptyStateBox
          icon={<CheckCheck size={20} strokeWidth={1.75} aria-hidden="true" />}
          title={EMPTY_STATE_COPY.approvalsQueueEmpty.title}
          description={interpolateCopy(EMPTY_STATE_COPY.approvalsQueueEmpty.description, {
            region_code: props.regionCode,
          })}
        />
      ) : (
        <ScrollableTableWrap>
          <table className="data-table">
            <thead>
              <tr>
                <th>审批单号</th>
                <th>变更域类别</th>
                <th>发起人账号与角色</th>
                <th>发起时间</th>
                <th>前置门禁状态</th>
                <th>当前审批状态</th>
                <th>审阅操作</th>
              </tr>
            </thead>
            <tbody>
              {filteredRequests.map((item) => {
                const gateBadge = resolveChangeRequestGateBadge(item);
                return (
                  <tr key={item.request_id}>
                    <td className="mono-code">{item.request_id}</td>
                    <td>
                      <span className="mono-code">{item.request_kind}</span> ·{" "}
                      {CHANGE_REQUEST_KIND_LABELS[item.request_kind]}
                    </td>
                    <td className="mono-code">
                      {item.proposed_by_admin_id} ({ADMIN_ROLE_LABELS[item.proposed_by_role]})
                    </td>
                    <td className="mono-code">{formatEpochTimestamp(item.created_at_epoch_ms)}</td>
                    <td>
                      <StatusBadge
                        tone={gateBadge.passed ? "healthy" : "p0"}
                        label={gateBadge.label}
                      />
                    </td>
                    <td>
                      <StatusBadge
                        tone={
                          item.approval_status === "APPROVED"
                            ? "healthy"
                            : item.approval_status === "PENDING_APPROVAL"
                              ? "pending"
                              : "warning"
                        }
                        code={item.approval_status}
                        label={APPROVAL_STATUS_LABELS[item.approval_status]}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => setReviewingItem(item)}
                      >
                        审阅详情
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </ScrollableTableWrap>
      )}

      <ApprovalReviewDrawer
        item={reviewingItem}
        regionCode={props.regionCode}
        currentAdminId={props.adminId}
        currentRoles={props.roles}
        onClose={() => setReviewingItem(null)}
        onApprove={async (id, comment) => {
          try {
            setErrorMsg(null);
            const updated = await props.client.approveChangeRequest(id, comment);
            setReviewingItem(null);
            setActionBanner(
              `单据 ${updated.request_id} 已由独立审批人 ${props.adminId} 批准并在 ${props.regionCode} 原子生效。`,
            );
            await reload();
          } catch (err) {
            setReviewingItem(null);
            setErrorMsg(toGovErrorMessage(err));
          }
        }}
        onReject={async (id, comment) => {
          try {
            setErrorMsg(null);
            const updated = await props.client.rejectChangeRequest(id, comment);
            setReviewingItem(null);
            setActionBanner(`单据 ${updated.request_id} 已被驳回。`);
            await reload();
          } catch (err) {
            setReviewingItem(null);
            setErrorMsg(toGovErrorMessage(err));
          }
        }}
      />
    </>
  );
}

export function AuditLogsView(props: ViewCommonProps): ReactNode {
  const [entries, setEntries] = useState<readonly AdminAuditLogEntry[]>([]);
  const [actorFilter, setActorFilter] = useState("");
  const [roleFilter, setRoleFilter] = useState<"" | AdminRole>("");
  const [actionFilter, setActionFilter] = useState<"" | AuditActionKind>("");
  const [resourceFilter, setResourceFilter] = useState("");
  const [selectedEntry, setSelectedEntry] = useState<AdminAuditLogEntry | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    props.client
      .listAuditLogs(100)
      .then((res) => {
        setErrorMsg(null);
        setEntries(res.entries);
      })
      .catch((err: unknown) => setErrorMsg(toGovErrorMessage(err)));
  }, [props.client]);

  const filtered = entries.filter((e) => {
    const actorOk = !actorFilter.trim() || e.actor_admin_id.includes(actorFilter.trim());
    const roleOk = !roleFilter || e.actor_role === roleFilter;
    const actOk = !actionFilter || e.action_kind === actionFilter;
    const resOk = !resourceFilter.trim() || e.target_resource_id.includes(resourceFilter.trim());
    return actorOk && roleOk && actOk && resOk;
  });

  return (
    <>
      <div className="page-header-row">
        <div>
          <h1 className="page-title">{NAV_ITEM_LABELS["nav.governance.audit_logs"]}</h1>
          <p className="page-subtitle">只读检索后台操作审计记录。数据库触发器禁止修改与删除。</p>
        </div>
        <StatusBadge
          tone="neutral"
          label={`Append-Only 只追加存储 · 最短留存 ${formatDays(DEFAULT_GOVERNANCE_THRESHOLDS.w_ops_audit_days)}`}
        />
      </div>

      {errorMsg ? <AlertBanner tone="p0" title="审计日志查询失败" description={errorMsg} /> : null}

      <AlertBanner
        tone="neutral"
        title="独立加密合规审计库物理隔离声明"
        description={GATE_AND_SECURITY_COPY.encryptedComplianceVaultBlocked}
      />

      <div className="surface-card">
        <div className="form-grid">
          <div className="form-field">
            <label htmlFor="audit-actor-id" className="form-label">
              操作人账号标识
            </label>
            <input
              id="audit-actor-id"
              className="input-control mono-code"
              value={actorFilter}
              onChange={(ev) => setActorFilter(ev.target.value)}
              placeholder="例如 adm_devops_lin"
            />
          </div>
          <div className="form-field">
            <label htmlFor="audit-role-select" className="form-label">
              操作人 RBAC 角色枚举
            </label>
            <select
              id="audit-role-select"
              className="select-control"
              value={roleFilter}
              onChange={(ev) => setRoleFilter(ev.target.value as "" | AdminRole)}
            >
              <option value="">全部角色</option>
              {(Object.keys(ADMIN_ROLE_LABELS) as AdminRole[]).map((r) => (
                <option key={r} value={r}>
                  {r} · {ADMIN_ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="audit-action-select" className="form-label">
              审计动作枚举 (AuditActionKind)
            </label>
            <select
              id="audit-action-select"
              className="select-control"
              value={actionFilter}
              onChange={(ev) => setActionFilter(ev.target.value as "" | AuditActionKind)}
            >
              <option value="">全部受控动作</option>
              {(Object.keys(AUDIT_ACTION_LABELS) as AuditActionKind[]).map((a) => (
                <option key={a} value={a}>
                  {a} · {AUDIT_ACTION_LABELS[a]}
                </option>
              ))}
            </select>
          </div>
          <div className="form-field">
            <label htmlFor="audit-target-id" className="form-label">
              目标资源标识
            </label>
            <input
              id="audit-target-id"
              className="input-control mono-code"
              value={resourceFilter}
              onChange={(ev) => setResourceFilter(ev.target.value)}
              placeholder="例如 cr_cn_1002"
            />
          </div>
        </div>
      </div>

      <ScrollableTableWrap>
        <table className="data-table">
          <thead>
            <tr>
              <th>审计流水号</th>
              <th>发生时间戳 (ms 精度)</th>
              <th>操作人账号</th>
              <th>角色枚举</th>
              <th>源网络脱敏地址</th>
              <th>动作枚举</th>
              <th>目标资源标识</th>
              <th>关联审批人</th>
              <th>只读快照</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((entry) => (
              <tr
                key={entry.audit_id}
                className={selectedEntry?.audit_id === entry.audit_id ? "is-selected" : undefined}
              >
                <td className="mono-code">{entry.audit_id}</td>
                <td className="mono-code">{formatEpochTimestamp(entry.occurred_at_epoch_ms)}</td>
                <td className="mono-code">{entry.actor_admin_id}</td>
                <td>
                  <StatusBadge
                    tone="primary"
                    code={entry.actor_role}
                    label={ADMIN_ROLE_LABELS[entry.actor_role]}
                  />
                </td>
                <td className="mono-code">{entry.source_ip_masked}</td>
                <td>
                  <span className="mono-code">{entry.action_kind}</span> ·{" "}
                  {AUDIT_ACTION_LABELS[entry.action_kind]}
                </td>
                <td className="mono-code">{entry.target_resource_id}</td>
                <td className="mono-code">{entry.approver_admin_id ?? "无"}</td>
                <td>
                  <button type="button" className="btn" onClick={() => setSelectedEntry(entry)}>
                    查看快照
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ScrollableTableWrap>

      <SideSheet
        open={selectedEntry !== null}
        title="只追加内部操作审计脱敏快照"
        regionCode={props.regionCode}
        onClose={() => setSelectedEntry(null)}
      >
        {selectedEntry ? (
          <ScrollableTableWrap>
            <table className="data-table">
              <tbody>
                <tr>
                  <th>审计流水号</th>
                  <td className="mono-code">{selectedEntry.audit_id}</td>
                </tr>
                <tr>
                  <th>合规区域</th>
                  <td className="mono-code">{selectedEntry.region_code}</td>
                </tr>
                <tr>
                  <th>毫秒级纪元时间</th>
                  <td className="mono-code">{selectedEntry.occurred_at_epoch_ms} ms</td>
                </tr>
                <tr>
                  <th>操作人标识与角色</th>
                  <td className="mono-code">
                    {selectedEntry.actor_admin_id} ({selectedEntry.actor_role})
                  </td>
                </tr>
                <tr>
                  <th>动作类别</th>
                  <td>
                    <ScrollText
                      size={14}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      style={{ verticalAlign: "text-bottom", marginRight: "6px" }}
                    />
                    {selectedEntry.action_kind} · {AUDIT_ACTION_LABELS[selectedEntry.action_kind]}
                  </td>
                </tr>
                <tr>
                  <th>目标资源标识</th>
                  <td className="mono-code">{selectedEntry.target_resource_id}</td>
                </tr>
                <tr>
                  <th>独立复核审批人</th>
                  <td className="mono-code">{selectedEntry.approver_admin_id ?? "不适用"}</td>
                </tr>
                <tr>
                  <th>防篡改引擎状态</th>
                  <td>
                    <Lock
                      size={14}
                      strokeWidth={1.75}
                      aria-hidden="true"
                      style={{ verticalAlign: "text-bottom", marginRight: "6px" }}
                    />
                    trg_admin_audit_no_update & trg_admin_audit_no_delete 已锁定
                  </td>
                </tr>
              </tbody>
            </table>
          </ScrollableTableWrap>
        ) : null}
      </SideSheet>
    </>
  );
}
