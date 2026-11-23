/**
 * Build a compare-and-swap predicate from the timestamp that was read before
 * validating a workflow action. Legacy rows may not have timestamps, so that
 * case is matched explicitly instead of silently dropping the guard.
 */
export function snapshotVersionFilter(document) {
  const rawUpdatedAt = document?.updatedAt;
  const updatedAt = rawUpdatedAt instanceof Date
    ? rawUpdatedAt
    : (rawUpdatedAt === null || rawUpdatedAt === undefined || rawUpdatedAt === ''
      ? new Date(Number.NaN)
      : new Date(rawUpdatedAt));

  if (!Number.isNaN(updatedAt.getTime())) return { updatedAt };

  return {
    $or: [
      { updatedAt: { $exists: false } },
      { updatedAt: null },
    ],
  };
}

export const concurrentWriteMessage = (entity = 'Hồ sơ') => (
  `${entity} vừa được thay đổi trong một phiên khác. Vui lòng tải lại trước khi thao tác tiếp.`
);
