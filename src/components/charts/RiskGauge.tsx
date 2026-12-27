// Phase P3: project risk-score gauge (semicircular SVG arc). Accessible via
// role="meter" semantics on the wrapper plus printed text (score + tier).

import React from "react";
import { RISK_COLORS } from "./RiskDistributionChart";
import { tierForScore } from "./riskChartData";

// Phase P4: score→tier boundaries live in ./riskChartData (shared with the
// distribution legend); re-exported here so existing imports keep working.
export { tierForScore };

export function RiskGauge({
  score,
  label = "Highest risk score",
  size = 150,
}: {
  score: number;
  label?: string;
  size?: number;
}) {
  const clamped = Math.min(100, Math.max(0, Math.round(score)));
  const tier = tierForScore(clamped);
  const color = RISK_COLORS[tier];

  // Semicircle arc from 180° to 0° in a 200x115 viewBox.
  const arcRadius = 84;
  const cx = 100;
  const cy = 100;
  // Point on the semicircle at the score angle (π = left, 0 = right).
  const angle = Math.PI - (clamped / 100) * Math.PI;
  const pointX = cx + arcRadius * Math.cos(angle);
  const pointY = cy - arcRadius * Math.sin(angle);
  const arcPath = `M ${cx - arcRadius} ${cy} A ${arcRadius} ${arcRadius} 0 0 1 ${pointX.toFixed(1)} ${pointY.toFixed(1)}`;

  return (
    <figure className="flex flex-col items-center" data-testid="risk-gauge">
      <svg
        width={size}
        height={size * 0.58}
        viewBox="0 0 200 115"
        role="img"
        aria-label={`${label}: ${clamped} out of 100 (${tier} risk)`}
        className="max-w-full"
      >
        <title>{`${label}: ${clamped} out of 100 (${tier} risk)`}</title>
        <path d={`M ${cx - arcRadius} ${cy} A ${arcRadius} ${arcRadius} 0 0 1 ${cx + arcRadius} ${cy}`} fill="none" stroke="rgba(148,197,255,0.14)" strokeWidth="13" strokeLinecap="round" />
        {clamped > 0 && <path d={arcPath} fill="none" stroke={color} strokeWidth="13" strokeLinecap="round" />}
      </svg>
      <figcaption className="-mt-8 text-center">
        <span className="block text-2xl font-bold text-slate-50">
          {clamped}
          <span className="text-sm font-medium text-slate-500">/100</span>
        </span>
        <span
          className="mt-0.5 inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide"
          style={{ color, borderColor: color }}
        >
          {tier} risk
        </span>
        <span className="mt-1 block text-[11px] text-slate-500">{label}</span>
      </figcaption>
    </figure>
  );
}

export default RiskGauge;
