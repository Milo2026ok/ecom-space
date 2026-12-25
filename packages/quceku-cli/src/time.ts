const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;

/**
 * Formats a Date as Beijing Time (Asia/Shanghai, UTC+8) in `YYYY-MM-DD HH:mm:ss`.
 */
export function formatBeijingCompact(date: Date = new Date()): string {
  const shifted = new Date(date.getTime() + BEIJING_OFFSET_MS);
  return shifted.toISOString().replace('T', ' ').slice(0, 19);
}

/**
 * Formats a Date as Beijing Time (Asia/Shanghai, UTC+8) ISO-8601 string with `+08:00`.
 */
export function formatBeijingIso(date: Date = new Date()): string {
  const shifted = new Date(date.getTime() + BEIJING_OFFSET_MS);
  return `${shifted.toISOString().slice(0, 19)}+08:00`;
}

/**
 * Computes consistent tri-timestamps in Beijing Time satisfying:
 * source_updated_at <= data_cutoff_at <= executed_at
 */
export function buildTriTimestamps(options?: {
  latestDate?: string;
  sourceUpdatedAt?: string;
  now?: Date;
}): {
  source_updated_at: string;
  executed_at: string;
  data_cutoff_at: string;
} {
  const executedAt = formatBeijingCompact(options?.now);
  const executedDate = executedAt.slice(0, 10);
  const latestDate = options?.latestDate && /^\d{4}-\d{2}-\d{2}$/.test(options.latestDate)
    ? options.latestDate
    : '';

  let dataCutoffAt = executedAt;
  if (latestDate && latestDate < executedDate) {
    dataCutoffAt = `${latestDate} 23:59:59`;
  }

  let sourceUpdatedAt = options?.sourceUpdatedAt?.trim() || '';
  if (!sourceUpdatedAt) {
    if (latestDate && latestDate < executedDate) {
      sourceUpdatedAt = `${latestDate} 23:55:00`;
    } else {
      sourceUpdatedAt = dataCutoffAt;
    }
  } else if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(sourceUpdatedAt) && sourceUpdatedAt > dataCutoffAt) {
    sourceUpdatedAt = dataCutoffAt;
  }

  return {
    source_updated_at: sourceUpdatedAt,
    executed_at: executedAt,
    data_cutoff_at: dataCutoffAt,
  };
}
