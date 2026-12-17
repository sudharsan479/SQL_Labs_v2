import type { RowRateLimitConfig } from './types';

export const DEFAULT_ROW_RATE_LIMITS: RowRateLimitConfig = {
  enabled: true,
  maxRowsPerInsert: 500,
  maxRowsPerMinute: 2000,
  maxResultRows: 5000,
};

/**
 * Estimates how many rows an INSERT/REPLACE statement attempts to write
 * by counting top-level tuple groups inside VALUES (...), (...).
 */
export function estimateInsertRowCount(sql: string): number {
  const upper = sql.toUpperCase();
  if (!/^\s*(INSERT|REPLACE)\b/i.test(sql)) {
    return 0;
  }

  const valuesIdx = upper.indexOf('VALUES');
  if (valuesIdx === -1) {
    // INSERT INTO ... SELECT ... -> estimate at least 1
    return 1;
  }

  const afterValues = sql.slice(valuesIdx + 6);
  let depth = 0;
  let tupleCount = 0;
  let inSingle = false;
  let inDouble = false;

  for (let i = 0; i < afterValues.length; i++) {
    const ch = afterValues[i];
    const next = afterValues[i + 1];

    if (ch === "'" && !inDouble) {
      if (inSingle && next === "'") {
        i++;
        continue;
      }
      inSingle = !inSingle;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) continue;

    if (ch === ';') break;
    if (ch === '(') {
      if (depth === 0) tupleCount++;
      depth++;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
    }
  }

  return Math.max(1, tupleCount);
}

export interface RowUsageEvent {
  timestamp: number;
  rows: number;
}

export class UserRowRateLimiter {
  private events: RowUsageEvent[] = [];
  private config: RowRateLimitConfig;

  constructor(config: RowRateLimitConfig = DEFAULT_ROW_RATE_LIMITS) {
    this.config = { ...config };
  }

  getConfig(): RowRateLimitConfig {
    return { ...this.config };
  }

  updateConfig(patch: Partial<RowRateLimitConfig>): void {
    this.config = { ...this.config, ...patch };
  }

  private pruneOld(now: number): void {
    const cutoff = now - 60_000;
    this.events = this.events.filter((e) => e.timestamp >= cutoff);
  }

  getRowsUsedInWindow(now = Date.now()): number {
    this.pruneOld(now);
    return this.events.reduce((sum, e) => sum + e.rows, 0);
  }

  checkBeforeWrite(estimatedRows: number, now = Date.now()): {
    allowed: boolean;
    reason?: string;
    usedInWindow: number;
  } {
    const used = this.getRowsUsedInWindow(now);
    if (!this.config.enabled || estimatedRows <= 0) {
      return { allowed: true, usedInWindow: used };
    }

    if (estimatedRows > this.config.maxRowsPerInsert) {
      return {
        allowed: false,
        usedInWindow: used,
        reason: `Row rate limit exceeded: single write attempts ${estimatedRows} rows (limit is ${this.config.maxRowsPerInsert} rows per insert). Adjust limits in Architecture & Limits or use chunked import.`,
      };
    }

    if (used + estimatedRows > this.config.maxRowsPerMinute) {
      return {
        allowed: false,
        usedInWindow: used,
        reason: `Per-user minute quota exceeded: ${used} rows written in the last 60s + ${estimatedRows} exceeds ${this.config.maxRowsPerMinute} rows/min.`,
      };
    }

    return { allowed: true, usedInWindow: used };
  }

  recordWrite(rows: number, now = Date.now()): void {
    if (rows <= 0) return;
    this.pruneOld(now);
    this.events.push({ timestamp: now, rows });
  }
}
