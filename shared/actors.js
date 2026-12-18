const ACTOR_KEY_REGEX = /By$/;
const ACTOR_NAME_SUFFIX_REGEX = /ByName$/;
const ACTOR_ID_SUFFIX_REGEX = /ById$/;

function isPlainObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

export function collectActorIds(value, ids) {
  if (!value || typeof value !== 'object') return;

  if (Array.isArray(value)) {
    value.forEach(item => collectActorIds(item, ids));
    return;
  }

  for (const [key, entry] of Object.entries(value)) {
    if (ACTOR_KEY_REGEX.test(key) && typeof entry === 'string' && entry.trim()) ids.add(entry.trim());

    if (entry && typeof entry === 'object') collectActorIds(entry, ids);
  }
}

export function hydrateActorNames(value, userNames) {
  if (!value || typeof value !== 'object') return value;

  if (Array.isArray(value)) return value.map(item => hydrateActorNames(item, userNames));

  const hydrated = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry && typeof entry === 'object') {
      hydrated[key] = hydrateActorNames(entry, userNames);
      continue;
    }

    if (ACTOR_KEY_REGEX.test(key) && typeof entry === 'string') {
      const actorId = entry.trim();
      const baseKey = key.endsWith('Id') ? key.slice(0, -2) : key;
      hydrated[`${baseKey}Id`] = actorId;
      hydrated[`${baseKey}Name`] = userNames.get(actorId) || actorId || 'Unknown';
      hydrated[baseKey] = actorId;
      continue;
    }

    hydrated[key] = entry;
  }

  return hydrated;
}

function restoreActorIds(value) {
  if (!value || typeof value !== 'object') return value;

  if (Array.isArray(value)) return value.map(item => restoreActorIds(item));

  const restored = {};
  for (const [key, entry] of Object.entries(value)) {
    if (ACTOR_NAME_SUFFIX_REGEX.test(key) || ACTOR_ID_SUFFIX_REGEX.test(key)) continue;

    if (entry && typeof entry === 'object') {
      restored[key] = restoreActorIds(entry);
      continue;
    }

    if (ACTOR_KEY_REGEX.test(key)) {
      const actorId = value[`${key}Id`];
      restored[key] = typeof actorId === 'string' && actorId.trim() ? actorId.trim() : entry;
      continue;
    }

    restored[key] = entry;
  }

  return restored;
}

export function normalizePayloadActorIds(payload) {
  if (!isPlainObject(payload) && !Array.isArray(payload)) return payload;
  return restoreActorIds(payload);
}

export function replaceActorId(value, fromId, toId) {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(item => replaceActorId(item, fromId, toId));

  const replaced = {};
  for (const [key, entry] of Object.entries(value))
    if (entry && typeof entry === 'object') replaced[key] = replaceActorId(entry, fromId, toId);
    else if (ACTOR_KEY_REGEX.test(key) && typeof entry === 'string' && entry.trim() === fromId) replaced[key] = toId;
    else replaced[key] = entry;

  return replaced;
}
