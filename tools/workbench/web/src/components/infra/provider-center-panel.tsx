import type { VendorCheckRecord } from "@/components/infra/infra-readiness";
import { ProviderHubCard } from "@/components/infra/provider-hub-cards";
import { LlmVendorsCard, TtsVendorSubTable } from "@/components/infra/vendor-tables";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import type {
  LlmVendorInstance,
  ModelCapabilityKind,
  ProviderAccountView,
  StoredModelMetadata,
  TtsVendorInstance,
} from "@/types/workbench";
import { Activity, Building2, Plus } from "lucide-react";

export function ProviderCenterPanel(props: {
  providers: readonly ProviderAccountView[];
  storedModels: readonly StoredModelMetadata[];
  llmVendors: readonly LlmVendorInstance[];
  ttsVendors: readonly TtsVendorInstance[];
  loading: boolean;
  discoveringProviderId: string | null;
  probingIds: ReadonlySet<string>;
  batchProbing: boolean;
  auditioningId: string | null;
  togglingId: string | null;
  checkMap: Readonly<Record<string, VendorCheckRecord>>;
  onAddProvider: () => void;
  onEditProvider: (provider: ProviderAccountView) => void;
  onDeleteProvider: (provider: ProviderAccountView, modelCount: number) => void;
  onDiscoverProvider: (provider: ProviderAccountView) => void;
  onAttachModel: (provider: ProviderAccountView, capability: ModelCapabilityKind) => void;
  onEditAttachedLlm: (provider: ProviderAccountView, model: LlmVendorInstance) => void;
  onEditAttachedTts: (provider: ProviderAccountView, model: TtsVendorInstance) => void;
  onEditLegacyLlm: (model: LlmVendorInstance) => void;
  onEditLegacyTts: (model: TtsVendorInstance) => void;
  onAddLegacyLlm: () => void;
  onBatchProbeLlm: () => void;
  onToggleLlm: (model: LlmVendorInstance, enabled: boolean) => void;
  onToggleTts: (model: TtsVendorInstance, enabled: boolean) => void;
  onProbeLlm: (model: LlmVendorInstance) => void;
  onAuditionTts: (model: TtsVendorInstance) => void;
  onDeleteLlm: (model: LlmVendorInstance) => void;
  onDeleteTts: (model: TtsVendorInstance) => void;
}) {
  const providerIds = new Set(props.providers.map((p) => p.id));
  const legacyLlms = props.llmVendors.filter(
    (m) => !m.provider_id || !providerIds.has(m.provider_id),
  );
  const legacyTts = props.ttsVendors.filter(
    (m) => !m.provider_id || !providerIds.has(m.provider_id),
  );
  const enabledLlmCount = props.llmVendors.filter((v) => v.enabled).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-rule bg-surface px-4 py-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">统一厂商凭证与专项模型中心</h3>
          <p className="mt-0.5 text-xs text-ink-muted">
            每个云厂商仅维护一份区域与密钥凭证；同一厂商下可挂载多个文本大模型与语音合成模型，选择模型时自动关联
            Base URL、协议、支持语种、音色库与计价方式。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={props.batchProbing || enabledLlmCount === 0}
            onClick={props.onBatchProbeLlm}
          >
            <Activity aria-hidden="true" className="size-3.5" />
            {props.batchProbing ? "巡检中..." : `批量巡检大模型 (${enabledLlmCount})`}
          </Button>
          <Button type="button" size="sm" onClick={props.onAddProvider}>
            <Plus aria-hidden="true" className="size-3.5" />
            新增厂商凭证
          </Button>
        </div>
      </div>

      {props.providers.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center gap-3 py-10 text-center">
            <Building2 aria-hidden="true" className="size-8 text-muted-foreground/70" />
            <div className="space-y-1">
              <p className="text-sm font-medium text-ink">尚未配置统一厂商凭证</p>
              <p className="max-w-md text-xs text-muted-foreground">
                点击「新增厂商凭证」选择千问、DeepSeek、OpenAI、Gemini
                等厂商并填入一次密钥，即可在同一卡片下自由挂载多个文本大模型与语音模型。
              </p>
            </div>
            <Button type="button" size="sm" onClick={props.onAddProvider}>
              <Plus aria-hidden="true" className="size-3.5" />
              新增厂商凭证
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {props.providers.map((provider) => {
            const pLlms = props.llmVendors.filter((m) => m.provider_id === provider.id);
            const pTts = props.ttsVendors.filter((m) => m.provider_id === provider.id);
            const storedCount = props.storedModels.filter(
              (m) => m.vendor_key === provider.vendor_key,
            ).length;
            return (
              <ProviderHubCard
                key={provider.id}
                provider={provider}
                llmModels={pLlms}
                ttsModels={pTts}
                storedModelCount={storedCount}
                discovering={props.discoveringProviderId === provider.id}
                probingIds={props.probingIds}
                auditioningId={props.auditioningId}
                togglingId={props.togglingId}
                checkMap={props.checkMap}
                onEditProvider={() => props.onEditProvider(provider)}
                onDeleteProvider={() =>
                  props.onDeleteProvider(provider, pLlms.length + pTts.length)
                }
                onDiscoverModels={() => props.onDiscoverProvider(provider)}
                onAttachModel={(cap) => props.onAttachModel(provider, cap)}
                onEditLlm={(m) => props.onEditAttachedLlm(provider, m)}
                onEditTts={(m) => props.onEditAttachedTts(provider, m)}
                onToggleLlm={props.onToggleLlm}
                onToggleTts={props.onToggleTts}
                onProbeLlm={props.onProbeLlm}
                onAuditionTts={props.onAuditionTts}
                onDeleteLlm={props.onDeleteLlm}
                onDeleteTts={props.onDeleteTts}
              />
            );
          })}
        </div>
      )}

      {legacyLlms.length > 0 ? (
        <LlmVendorsCard
          llmVendors={legacyLlms}
          loading={props.loading}
          probingIds={props.probingIds}
          togglingId={props.togglingId}
          batchProbing={props.batchProbing}
          checkMap={props.checkMap}
          onAdd={props.onAddLegacyLlm}
          onBatchProbe={props.onBatchProbeLlm}
          onToggleEnabled={props.onToggleLlm}
          onProbe={props.onProbeLlm}
          onEdit={props.onEditLegacyLlm}
          onRequestDelete={props.onDeleteLlm}
        />
      ) : null}

      {legacyTts.length > 0 ? (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">独立历史语音模型</CardTitle>
            <CardDescription>
              以下语音配置尚未绑定统一厂商凭证，仍可正常参与路由、启停、试听与编辑。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <TtsVendorSubTable
              vendors={legacyTts}
              llmVendors={props.llmVendors}
              loading={props.loading}
              emptyText="暂无独立历史语音模型。"
              auditioningId={props.auditioningId}
              togglingId={props.togglingId}
              checkMap={props.checkMap}
              onToggleEnabled={props.onToggleTts}
              onAudition={props.onAuditionTts}
              onEdit={props.onEditLegacyTts}
              onRequestDelete={props.onDeleteTts}
            />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
