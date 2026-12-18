export const ACCOUNT_EXPORT_FORMAT = 'pond-account-export';
export const ACCOUNT_EXPORT_VERSION = 1;

export function buildAccountExport(projects, exportedAt = new Date().toISOString()) {
  return { format: ACCOUNT_EXPORT_FORMAT, version: ACCOUNT_EXPORT_VERSION, exportedAt, projects };
}

export function isAccountExport(payload) {
  return payload?.format === ACCOUNT_EXPORT_FORMAT && Array.isArray(payload.projects);
}

export function accountExportFilename(exportedAt) {
  return `pond-export-${String(exportedAt).slice(0, 10)}.json`;
}

export const serializeAccountExport = payload => JSON.stringify(payload);
