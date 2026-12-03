import { useT } from "@pcr/ui";
import { Badge } from "@/components/ui/badge.tsx";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card.tsx";
import { COMMON_ZH_CN } from "@/i18n/zh-CN/common.ts";
import { RUN_DETAIL_ZH_CN } from "@/i18n/zh-CN/run-detail.ts";
import type { ScriptUnitRowDto } from "@/lib/api/run.ts";

export interface ScriptTableProps {
  readonly units: readonly ScriptUnitRowDto[];
}

const EMOTION_KEY_MAP: Readonly<Record<string, keyof typeof COMMON_ZH_CN>> = {
  NEUTRAL: "emotion.NEUTRAL",
  EMPHATIC: "emotion.EMPHATIC",
  SARCASTIC: "emotion.SARCASTIC",
  LAUGHING: "emotion.LAUGHING",
  DOUBTFUL: "emotion.DOUBTFUL",
  SOLEMN: "emotion.SOLEMN",
  EXCITED: "emotion.EXCITED",
  WHISPER: "emotion.WHISPER",
};

export function ScriptTable({ units }: ScriptTableProps) {
  const tDetail = useT(RUN_DETAIL_ZH_CN);
  const tCommon = useT(COMMON_ZH_CN);

  return (
    <Card>
      <CardHeader>
        <div className="space-y-1">
          <CardTitle>{tDetail("page.section_script")}</CardTitle>
          <CardDescription>{tDetail("script.verbatim_locked")}</CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <div className="min-w-0 overflow-x-auto rounded-lg border border-rule">
          <table className="w-full min-w-[780px] border-collapse text-left text-xs">
            <thead className="bg-paper-2 text-[11px] text-ink-muted">
              <tr>
                <th className="px-3 py-2 font-medium">{tDetail("script.col_seq")}</th>
                <th className="px-3 py-2 font-medium">{tDetail("script.col_role")}</th>
                <th className="px-3 py-2 font-medium">{tDetail("script.col_slot")}</th>
                <th className="px-3 py-2 font-medium">{tDetail("script.col_emotion")}</th>
                <th className="px-3 py-2 text-right font-medium">{tDetail("script.col_pause")}</th>
                <th className="px-3 py-2 font-medium">{tDetail("script.col_text")}</th>
                <th className="px-3 py-2 font-medium">{tDetail("script.col_hash")}</th>
                <th className="px-3 py-2 text-right font-medium">{tDetail("script.col_parity")}</th>
              </tr>
            </thead>
            <tbody>
              {units.map((unit) => {
                const isVerbatim = unit.utterance_kind === "SAME_LANG_VERBATIM";
                return (
                  <tr
                    key={`${unit.seq}-${unit.unit_id}`}
                    data-verbatim-readonly={isVerbatim ? "true" : "false"}
                    className="border-b border-rule last:border-b-0"
                  >
                    <td className="measured px-3 py-2 text-ink">{unit.seq}</td>
                    <td className="px-3 py-2 text-ink">
                      <div>{unit.speaker_role}</div>
                      {isVerbatim ? (
                        <Badge variant="cool" className="mt-1">
                          {tDetail("script.verbatim_locked")}
                        </Badge>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 font-mono text-ink-2">{unit.voice_slot}</td>
                    <td className="px-3 py-2 text-ink-2">
                      {tCommon(EMOTION_KEY_MAP[unit.emotion] ?? "emotion.NEUTRAL")}
                    </td>
                    <td className="measured px-3 py-2 text-right text-ink-2">
                      {unit.pause_before_ms} {tCommon("term.ms")}
                    </td>
                    <td className="max-w-xs px-3 py-2 text-ink">
                      <div className={isVerbatim ? "select-text rounded bg-paper-2 p-1.5" : ""}>
                        {unit.display_text}
                      </div>
                    </td>
                    <td className="measured px-3 py-2 text-ink-muted">
                      {unit.text_sha256.slice(0, 14)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Badge variant={unit.hash_matched ? "ok" : "destructive"}>
                        {unit.hash_matched
                          ? tDetail("script.parity_match")
                          : tDetail("script.parity_mismatch")}
                      </Badge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}
