import { useT } from "@pcr/ui";
import { useState } from "react";
import { Badge } from "@/components/ui/badge.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { RUN_DETAIL_ZH_CN } from "@/i18n/zh-CN/run-detail.ts";
import type { SourceUnitPreviewDto, TransitionProvenanceItemDto } from "@/lib/api/run.ts";

export interface TransitionProvenanceProps {
  readonly transitions: readonly TransitionProvenanceItemDto[];
  readonly sourceUnits: readonly SourceUnitPreviewDto[];
}

export function TransitionProvenance({ transitions, sourceUnits }: TransitionProvenanceProps) {
  const t = useT(RUN_DETAIL_ZH_CN);
  const [selectedUnitId, setSelectedUnitId] = useState<string | null>(
    transitions[0]?.anchors[0]?.target_unit_id ?? null,
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("page.section_provenance")}</CardTitle>
      </CardHeader>
      <CardContent className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-3">
          {transitions.length === 0 ? (
            <p className="text-xs text-ink-muted">{t("provenance.empty")}</p>
          ) : (
            transitions.map((tr) => (
              <div
                key={tr.transition_id}
                className="space-y-2 rounded-lg border border-rule bg-paper p-3 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-ink-muted">
                    {t("provenance.template")}
                  </span>
                  <span className="font-mono text-[11px] text-ink-2">{tr.template_id}</span>
                </div>
                <div className="rounded bg-surface p-2 text-ink">{tr.rendered_text}</div>
                <div className="text-[11px] text-ink-muted">{t("provenance.anchors")}</div>
                <div className="flex flex-wrap gap-1.5">
                  {tr.anchors.map((anchor) => {
                    const active = selectedUnitId === anchor.target_unit_id;
                    return (
                      <button
                        key={`${tr.transition_id}-${anchor.slot_name}-${anchor.target_unit_id}`}
                        type="button"
                        data-entity-anchor="true"
                        onClick={() => setSelectedUnitId(anchor.target_unit_id)}
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] transition-colors ${
                          active
                            ? "border-signal bg-signal-soft text-signal-ink"
                            : "border-rule bg-surface text-ink-2 hover:bg-paper-2"
                        }`}
                      >
                        <span>{anchor.slot_name}：</span>
                        <span className="font-medium text-ink">{anchor.entity_text}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="min-w-0 space-y-2">
          <div className="text-xs font-medium text-ink-2">{t("provenance.source_preview")}</div>
          {sourceUnits.map((unit) => {
            const highlighted = selectedUnitId === unit.unit_id;
            return (
              <div
                key={unit.unit_id}
                data-highlighted-unit={highlighted ? "true" : "false"}
                className={`space-y-1 rounded-lg border p-3 text-xs ${
                  highlighted ? "border-signal bg-signal-soft/60" : "border-rule bg-paper"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-medium text-ink">{unit.unit_id}</span>
                  <Badge variant={highlighted ? "cool" : "secondary"}>{unit.author_id}</Badge>
                </div>
                <p className="text-ink">{unit.clean_text}</p>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
