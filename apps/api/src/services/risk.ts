import type { RiskAssessment } from '@easystart/shared';
export type RiskInput = { amountBaseUnits: string; recipient: string; recent: Array<{ recipient?: string; status?: string; amountBaseUnits?: string; createdAt?: string }> ; now?: number };
/** Explainable, configurable rules. A risk alert is not a determination of fraud. */
export function assessRisk(input: RiskInput): RiskAssessment {
  const now = input.now ?? Date.now(), reasons: string[] = []; let score = 0;
  const thresholdText = process.env.RISK_LARGE_AMOUNT_WEI || '1000000000000000000';
  const threshold = /^\d+$/.test(thresholdText) ? BigInt(thresholdText) : 1000000000000000000n;
  if (BigInt(input.amountBaseUnits) >= threshold) { score += 30; reasons.push('Amount exceeds the configured review threshold.'); }
  if (!input.recent.some((t) => t.recipient?.toLowerCase() === input.recipient.toLowerCase() && t.status === 'confirmed')) { score += 15; reasons.push('This is a new recipient for this account.'); }
  const lastTenMinutes = input.recent.filter((t) => t.createdAt && Date.parse(t.createdAt) >= now - 600_000);
  if (lastTenMinutes.length >= 5) { score += 25; reasons.push('Several payment attempts were created in the last ten minutes.'); }
  if (lastTenMinutes.filter((t) => t.status === 'failed' || t.status === 'rejected').length >= 3) { score += 15; reasons.push('Several recent payment attempts failed or were rejected.'); }
  if (lastTenMinutes.some((t) => t.recipient?.toLowerCase() === input.recipient.toLowerCase() && t.amountBaseUnits === input.amountBaseUnits && ['awaiting_signature', 'submitted', 'confirming'].includes(t.status ?? ''))) { score += 25; reasons.push('A similar payment is already in progress.'); }
  score = Math.min(100, score);
  const category = score >= 70 ? 'high' : score >= 30 ? 'medium' : 'low';
  return { score, category, reasons: reasons.length ? reasons : ['No configured risk rules were triggered.'], reviewRequired: category === 'high' };
}
