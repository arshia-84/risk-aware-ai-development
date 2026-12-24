import RiskAwareDemo from "@/components/RiskAwareDemo";

// Demo route. The prototype component (moved from the repo-root
// risk_aware_ai_development_mvp.tsx) is mounted here so the project builds and
// renders. It is a SIMULATED local UI — no real backend/scoring/sandbox yet.
export default function DemoPage() {
  return <RiskAwareDemo />;
}
