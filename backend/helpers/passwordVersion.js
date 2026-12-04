// Older accounts have no stored version until the first password or access change.
export function passwordVersionFilter(version) {
  if (version === 0) {
    return { $or: [{ passwordVersion: 0 }, { passwordVersion: { $exists: false } }] };
  }
  return { passwordVersion: version };
}
