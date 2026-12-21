export function pct(sortedAsc: number[], p: number): number | null;
export function absStats(values: number[]): { samples: number; p50Ms: number | null; p95Ms: number | null; maxMs: number | null };
export function toCsv(columns: string[], rows: Record<string, unknown>[]): string;
export function growth(series: number[], skip?: number): number | null;
export function firstAfter<T extends { t: number }>(events: T[], fromMs: number, pred: (e: T) => boolean): number | null;
export function spread(values: (number | null | undefined)[]): number | null;
export function createAssertions(): {
  items: { name: string; ok: boolean; detail: string }[];
  check(name: string, ok: unknown, detail?: string): boolean;
  failed(): { name: string; ok: boolean; detail: string }[];
};
export function distinct<T extends Record<string, unknown>>(events: T[], field: keyof T): unknown[];
