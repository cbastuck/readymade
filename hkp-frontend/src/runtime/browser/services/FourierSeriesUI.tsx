import { useState } from "react";
import ServiceUI from "hkp-frontend/src/ui-components/service/ServiceUI";
import { ServiceUIProps } from "hkp-frontend/src/types";
import InputField from "hkp-frontend/src/components/shared/InputField";

type Summary = Array<{ label?: string; circles: number }>;

export default function FourierSeriesUI(props: ServiceUIProps) {
  const { service } = props;
  const [samples, setSamples] = useState(0);
  const [summary, setSummary] = useState<Summary>([]);

  return (
    <ServiceUI
      {...props}
      onInit={(s: any) => {
        if (s?.samples !== undefined) setSamples(s.samples);
      }}
      onNotification={(n: any) => {
        if (n?.samples !== undefined) setSamples(n.samples);
        if (n?.summary) setSummary(n.summary);
      }}
    >
      <div className="flex flex-col gap-2" style={{ minWidth: 240 }}>
        <InputField
          label="Resample to"
          value={String(samples)}
          unit={samples > 0 ? "points" : "as given"}
          onChange={(v) => {
            const next = Number(v) || 0;
            setSamples(next);
            service.configure({ samples: next });
          }}
        />
        {summary.length > 0 && (
          <div className="text-xs text-muted-foreground">
            {summary.length === 1
              ? `${summary[0].circles} circles`
              : `${summary.length} paths · ${summary
                  .map((s) => `${s.label ?? "·"} ${s.circles}`)
                  .join(", ")}`}
          </div>
        )}
      </div>
    </ServiceUI>
  );
}
