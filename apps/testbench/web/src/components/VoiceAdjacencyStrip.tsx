import { useT } from "@pcr/ui";
import { Badge } from "@/components/ui/badge.tsx";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card.tsx";
import { RUN_DETAIL_ZH_CN } from "@/i18n/zh-CN/run-detail.ts";
import type { VoiceSequenceSlotDto } from "@/lib/api/run.ts";
import { detectVoiceSlotAdjacencyCollisions } from "@/lib/testbench-helpers.ts";

export interface VoiceAdjacencyStripProps {
  readonly sequence: readonly VoiceSequenceSlotDto[];
}

const SLOT_PALETTE: Readonly<Record<string, string>> = {
  HOST_PRIMARY: "bg-cool-soft border-cool/30 text-cool",
  OP_DEDICATED: "bg-ok-soft border-ok/30 text-ok",
  NETIZEN_SLOT_0: "bg-paper-2 border-rule-2 text-ink",
  NETIZEN_SLOT_1: "bg-signal-soft border-signal/30 text-signal",
  NETIZEN_SLOT_2: "bg-warn-soft border-warn/30 text-warn",
};

export function VoiceAdjacencyStrip({ sequence }: VoiceAdjacencyStripProps) {
  const t = useT(RUN_DETAIL_ZH_CN);
  const collisions = detectVoiceSlotAdjacencyCollisions(
    sequence.map((item) => ({
      seq: item.seq,
      authorId: item.author_id,
      voiceSlot: item.voice_slot,
    })),
  );
  const collidingSeqs = new Set<number>();
  for (const col of collisions) {
    collidingSeqs.add(col.previousSeq);
    collidingSeqs.add(col.currentSeq);
  }
  const hasCollision = collisions.length > 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("page.section_voice_strip")}</CardTitle>
        <Badge variant={hasCollision ? "destructive" : "ok"}>
          {hasCollision ? t("voice.collision_alert") : t("voice.collision_ok")}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-3">
        <div
          data-voice-collision={hasCollision ? "true" : "false"}
          className="flex flex-wrap items-stretch gap-2"
        >
          {sequence.map((item) => {
            const isColliding = collidingSeqs.has(item.seq);
            const toneClass = isColliding
              ? "border-bad bg-bad-soft text-bad"
              : (SLOT_PALETTE[item.voice_slot] ?? "border-rule bg-paper text-ink");
            return (
              <div
                key={`${item.seq}-${item.author_id}`}
                data-seq-collision={isColliding ? "true" : "false"}
                className={`min-w-[140px] flex-1 rounded-lg border px-3 py-2 text-xs ${toneClass}`}
              >
                <div className="measured text-[11px] font-semibold">
                  #{item.seq} · {item.speaker_label}
                </div>
                <div className="mt-1 font-mono text-[11px]">{item.voice_slot}</div>
                <div className="font-mono text-[10px] opacity-80">{item.author_id}</div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}
