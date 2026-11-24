import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { WorkbenchApiError, apiSaveProviderAccount } from "@/lib/api-client";
import { REGION_LABELS } from "@/lib/ui-labels";
import {
  type ProviderAccountView,
  REGION_CODES,
  type RegionCode,
  type UnifiedVendorCatalogEntry,
} from "@/types/workbench";
import { KeyRound } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

export interface ProviderAccountDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  catalogVendors: readonly UnifiedVendorCatalogEntry[];
  editingProvider: ProviderAccountView | null;
  onSaved: (provider: ProviderAccountView) => void;
}

function formatError(err: unknown): string {
  if (err instanceof WorkbenchApiError) {
    return `[${err.httpStatus} ${err.errorCode}] ${err.message}`;
  }
  return err instanceof Error ? err.message : "保存厂商凭证失败";
}

function buildProviderSavePayload(params: {
  editingId?: string;
  vendorKey: string;
  displayName: string;
  region: RegionCode;
  apiKey: string;
  appId: string;
  groupId: string;
  defaultLlmBaseUrl: string;
  defaultTtsBaseUrl: string;
}): Parameters<typeof apiSaveProviderAccount>[0] {
  const payload: Parameters<typeof apiSaveProviderAccount>[0] = {
    vendor_key: params.vendorKey,
    display_name: params.displayName.trim(),
    region: params.region,
    default_llm_base_url: params.defaultLlmBaseUrl.trim(),
    default_tts_base_url: params.defaultTtsBaseUrl.trim(),
  };
  if (params.editingId) {
    payload.id = params.editingId;
  }
  if (params.apiKey.trim()) {
    payload.api_key = params.apiKey.trim();
  }
  if (params.appId.trim()) {
    payload.app_id = params.appId.trim();
  }
  if (params.groupId.trim()) {
    payload.group_id = params.groupId.trim();
  }
  return payload;
}

export function ProviderAccountDialog({
  open,
  onOpenChange,
  catalogVendors,
  editingProvider,
  onSaved,
}: ProviderAccountDialogProps) {
  const [vendorKey, setVendorKey] = useState("qwen");
  const [displayName, setDisplayName] = useState("");
  const [region, setRegion] = useState<RegionCode>("CN-Region");
  const [apiKey, setApiKey] = useState("");
  const [appId, setAppId] = useState("");
  const [groupId, setGroupId] = useState("");
  const [defaultLlmBaseUrl, setDefaultLlmBaseUrl] = useState("");
  const [defaultTtsBaseUrl, setDefaultTtsBaseUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const selectedTemplate = catalogVendors.find((c) => c.vendor_key === vendorKey) ?? null;

  const applyTemplate = useCallback(
    (nextKey: string) => {
      setVendorKey(nextKey);
      setErrorMsg(null);
      const tpl = catalogVendors.find((c) => c.vendor_key === nextKey);
      if (!tpl) return;
      setDisplayName(tpl.display_name);
      setRegion(tpl.default_region);
      setDefaultLlmBaseUrl(tpl.default_llm_base_url);
      setDefaultTtsBaseUrl(tpl.default_tts_base_url);
    },
    [catalogVendors],
  );

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setApiKey("");
    if (editingProvider) {
      setVendorKey(editingProvider.vendor_key);
      setDisplayName(editingProvider.display_name);
      setRegion(editingProvider.region);
      setAppId(editingProvider.app_id ?? "");
      setGroupId(editingProvider.group_id ?? "");
      setDefaultLlmBaseUrl(editingProvider.default_llm_base_url);
      setDefaultTtsBaseUrl(editingProvider.default_tts_base_url);
      return;
    }
    const firstKey = catalogVendors[0]?.vendor_key ?? "qwen";
    applyTemplate(firstKey);
  }, [open, editingProvider, catalogVendors, applyTemplate]);

  const showAppOrGroup = Boolean(
    selectedTemplate?.requires_app_id ||
      selectedTemplate?.requires_group_id ||
      vendorKey === "custom",
  );

  const handleSave = async () => {
    if (!displayName.trim()) {
      setErrorMsg("请填写厂商显示名称。");
      return;
    }
    if (!editingProvider && !apiKey.trim()) {
      setErrorMsg("请填写该厂商的访问密钥（API Key）。");
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const payload = buildProviderSavePayload({
        ...(editingProvider ? { editingId: editingProvider.id } : {}),
        vendorKey,
        displayName,
        region,
        apiKey,
        appId,
        groupId,
        defaultLlmBaseUrl,
        defaultTtsBaseUrl,
      });
      const saved = await apiSaveProviderAccount(payload);
      onSaved(saved);
      onOpenChange(false);
    } catch (err) {
      setErrorMsg(formatError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <KeyRound aria-hidden="true" className="size-4 text-cool" />
            {editingProvider ? `编辑厂商凭证：${editingProvider.display_name}` : "新增模型厂商凭证"}
          </DialogTitle>
          <DialogDescription>
            每个模型厂商只需配置一次区域与访问密钥，保存后即可在该厂商下挂载任意文本大模型与语音合成模型。
          </DialogDescription>
        </DialogHeader>

        {errorMsg ? (
          <Alert variant="destructive">
            <AlertTitle>校验提示</AlertTitle>
            <AlertDescription>{errorMsg}</AlertDescription>
          </Alert>
        ) : null}

        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>厂商模板</Label>
              <Select
                value={vendorKey}
                disabled={Boolean(editingProvider)}
                onValueChange={applyTemplate}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {catalogVendors.map((c) => (
                    <SelectItem key={c.vendor_key} value={c.vendor_key}>
                      {c.display_name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>所属区域</Label>
              <Select value={region} onValueChange={(v) => setRegion(v as RegionCode)}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {REGION_CODES.map((r) => (
                    <SelectItem key={r} value={r}>
                      {REGION_LABELS[r]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="prov-display-name">厂商显示名称</Label>
            <Input
              id="prov-display-name"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="如 阿里云百炼 / 千问 (Qwen)"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="prov-api-key">
              访问密钥 (API Key)
              {editingProvider?.has_api_key ? (
                <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                  留空保留原密钥 {editingProvider.masked_key_preview}
                </span>
              ) : null}
            </Label>
            <Input
              id="prov-api-key"
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={
                editingProvider?.has_api_key ? "已配置密钥，留空不修改" : "输入厂商 API Key"
              }
              className="font-mono text-xs"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="prov-llm-url">默认文本模型接口地址（选填）</Label>
              <Input
                id="prov-llm-url"
                value={defaultLlmBaseUrl}
                onChange={(e) => setDefaultLlmBaseUrl(e.target.value)}
                placeholder="https://maas.qianwenaiapi.com/compatible-mode/v1"
                className="font-mono text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="prov-tts-url">默认语音模型接口地址（选填）</Label>
              <Input
                id="prov-tts-url"
                value={defaultTtsBaseUrl}
                onChange={(e) => setDefaultTtsBaseUrl(e.target.value)}
                placeholder="https://cn-beijing.maas.qianwenaiapi.com/api/v1"
                className="font-mono text-xs"
              />
            </div>
          </div>

          {showAppOrGroup ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="prov-app-id">应用标识 App ID（火山引擎等选填）</Label>
                <Input
                  id="prov-app-id"
                  value={appId}
                  onChange={(e) => setAppId(e.target.value)}
                  className="font-mono text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="prov-group-id">分组标识 Group ID（MiniMax 等选填）</Label>
                <Input
                  id="prov-group-id"
                  value={groupId}
                  onChange={(e) => setGroupId(e.target.value)}
                  className="font-mono text-xs"
                />
              </div>
            </div>
          ) : null}
        </div>

        <DialogFooter className="gap-2 pt-2">
          <Button
            type="button"
            variant="outline"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button type="button" disabled={saving} onClick={() => void handleSave()}>
            {saving ? "保存中..." : "保存厂商凭证"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
