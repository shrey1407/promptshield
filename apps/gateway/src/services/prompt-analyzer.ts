/**
 * PromptAnalyzer — AI-security analysis. Scores a prompt's injection/leak risk from detector
 * signals. Async so a model-backed analyzer (LLM judge) can drop in behind the same interface.
 * See docs/15-development-plan.md (P6.2).
 */
import type { DetectorRegistry } from '@promptshield/core';

export interface AnalysisResult {
  riskScore: number; // 0–1
  labels: string[];
  recommendation: 'allow' | 'review' | 'block';
}

export class PromptAnalyzer {
  constructor(private readonly detectors: DetectorRegistry) {}

  async analyze(text: string): Promise<AnalysisResult> {
    const detections = this.detectors.all().flatMap((d) => d.detect(text));
    const labels = [...new Set(detections.map((d) => d.category))];
    const hasInjection = detections.some((d) => d.category === 'prompt_injection');
    const highCount = detections.filter((d) => d.severity === 'high').length;

    const risk = Math.min(
      1,
      (hasInjection ? 0.6 : 0) + highCount * 0.2 + labels.length * 0.05,
    );
    const recommendation = risk >= 0.6 ? 'block' : risk >= 0.3 ? 'review' : 'allow';
    return { riskScore: Number(risk.toFixed(2)), labels, recommendation };
  }
}
