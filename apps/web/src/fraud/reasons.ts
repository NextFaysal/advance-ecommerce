/**
 * Persisted fraud reasons — CRM programme W3 (2026-12-11).
 *
 * Order.fraudReasons stores WHY an order scored what it scored, frozen
 * at create time (audit §6: "score without explanation"). Shape:
 *   { score, level, action, blockKind, requiresOtp, assessedAt,
 *     reasons: [{ signal, labelBn, labelEn, points, detail }] }
 * Only TRIGGERED signals are stored (points != 0, incl. the whitelist
 * credit) — a clean order stores an empty reasons list, which is
 * itself the honest record "assessed, nothing fired". NULL on the
 * column means the order predates persistence or came through an
 * unscored path; readers must say "reasons not stored", never invent.
 *
 * Labels live here (not in the scorer) so the pure scoring module
 * stays copy-free; detail strings come from the scorer verbatim
 * (phone-masked by construction).
 */
import type { FraudAssessment, FraudSignalKey } from "./types";

export interface FraudReasonEntry {
  signal: FraudSignalKey;
  labelBn: string;
  labelEn: string;
  points: number;
  detail: string;
}

export interface FraudReasonsSnapshot {
  score: number;
  level: FraudAssessment["level"];
  action: FraudAssessment["suggestedAction"];
  blockKind: FraudAssessment["blockKind"];
  requiresOtp: boolean;
  assessedAt: string;
  reasons: FraudReasonEntry[];
}

export const FRAUD_SIGNAL_LABELS: Record<FraudSignalKey, { bn: string; en: string }> = {
  blacklist_hit: { bn: "ব্ল্যাকলিস্টে আছে", en: "Blacklist hit" },
  customer_blocked: { bn: "গ্রাহক ব্লক করা", en: "Customer blocked by admin" },
  whitelist: { bn: "হোয়াইটলিস্ট (বিশ্বাস ক্রেডিট)", en: "Whitelisted (trust credit)" },
  duplicate_order: { bn: "ডুপ্লিকেট অর্ডার", en: "Duplicate order" },
  courier_success_rate: { bn: "কুরিয়ার সাফল্যের হার কম", en: "Low courier success rate" },
  high_cod_amount: { bn: "বড় COD অর্ডার", en: "High COD amount" },
  address_mismatch: { bn: "ঠিকানার জেলা মিলছে না", en: "Address district mismatch" },
  return_history: { bn: "রিটার্নের ইতিহাস", en: "Return history" },
};

/** Freeze an assessment into the Order.fraudReasons JSON document. */
export function fraudReasonsSnapshot(assessment: FraudAssessment): FraudReasonsSnapshot {
  return {
    score: assessment.score,
    level: assessment.level,
    action: assessment.suggestedAction,
    blockKind: assessment.blockKind,
    requiresOtp: assessment.requiresOtp,
    assessedAt: assessment.assessedAt,
    reasons: assessment.signals
      .filter((s) => s.triggered)
      .map((s) => ({
        signal: s.key,
        labelBn: FRAUD_SIGNAL_LABELS[s.key].bn,
        labelEn: FRAUD_SIGNAL_LABELS[s.key].en,
        points: s.points,
        detail: s.detail,
      })),
  };
}

/** Parse a stored Order.fraudReasons value. Returns null for NULL /
 *  malformed documents — the caller renders "reasons not stored". */
export function parseFraudReasons(value: unknown): FraudReasonsSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (typeof v.score !== "number" || !Array.isArray(v.reasons)) return null;
  const reasons: FraudReasonEntry[] = [];
  for (const raw of v.reasons) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    if (typeof r.signal !== "string" || typeof r.points !== "number") continue;
    const labels = FRAUD_SIGNAL_LABELS[r.signal as FraudSignalKey];
    reasons.push({
      signal: r.signal as FraudSignalKey,
      labelBn: typeof r.labelBn === "string" ? r.labelBn : labels?.bn ?? r.signal,
      labelEn: typeof r.labelEn === "string" ? r.labelEn : labels?.en ?? r.signal,
      points: r.points,
      detail: typeof r.detail === "string" ? r.detail : "",
    });
  }
  return {
    score: v.score,
    level: (typeof v.level === "string" ? v.level : "Low") as FraudReasonsSnapshot["level"],
    action: (typeof v.action === "string"
      ? v.action
      : "auto_confirm") as FraudReasonsSnapshot["action"],
    blockKind: (typeof v.blockKind === "string"
      ? v.blockKind
      : null) as FraudReasonsSnapshot["blockKind"],
    requiresOtp: v.requiresOtp === true,
    assessedAt: typeof v.assessedAt === "string" ? v.assessedAt : "",
    reasons,
  };
}
