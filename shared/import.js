export function extractImportableProject(raw, newId) {
  const rawGroups = Array.isArray(raw?.groups) ? raw.groups : [];
  return {
    name: raw?.name,
    groups: rawGroups.map(g => ({
      id: newId(),
      name: g?.name,
      createdBy: g?.createdBy,
      createdAt: g?.createdAt,
      todos: (Array.isArray(g?.todos) ? g.todos : []).map(t => ({
        ...(t && typeof t === 'object' ? t : {}),
        id: newId(),
      })),
    })),
  };
}

export function toTimestamp(value) {
  if (value === null || value === undefined) return null;
  const date = new Date(value);
  const year = date.getUTCFullYear();
  return year >= 1 && year <= 9999 ? date.toISOString() : null;
}
