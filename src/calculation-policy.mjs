export const CALCULATION_POLICY_VERSION='2026-12-01-v11-explicit-scopes-and-row-evidence';
// Projection methods, not observed facts or per-user contract terms.
// Rationale and official tax references: docs/constant-audit.md.
export const FORECAST_POLICY=Object.freeze({expenseHistoryMonths:3,receiptClaimMatchDays:120,recurringMinObservations:2,recurringRecentMonths:3,loanEvidenceMonths:3,loanMaximumGapMonths:1});
export const TAX_YEAR_RULES=Object.freeze({2025:{maxBlueDeduction:650000},2026:{maxBlueDeduction:650000},2027:{maxBlueDeduction:750000},2028:{maxBlueDeduction:750000}});

// Last complete review of the full reference list; separate from data/calculation time.
export const TAX_REFERENCE_REVIEW_DATE='2026-11-26';

// Display/advice selection only; these thresholds never remove spending from totals.
export const HOUSEHOLD_ANALYSIS_POLICY=Object.freeze({largePaymentYen:100000,halfYearChangeHintYen:30000,increaseHintCount:3,maxComparisonMonths:24});
