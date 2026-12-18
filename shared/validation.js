const PROJECT_NAME_MAX_LENGTH = 50;
const TODO_TEXT_MAX_LENGTH = 200;
const ALLOWED_TODO_PRIORITIES = new Set(['high', 'standard', 'low']);
const ALLOWED_TODO_PROGRESS = new Set(['todo', 'in-progress', 'completed', 'dropped']);
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function isValidEmail(email) {
  return typeof email === 'string' && EMAIL_PATTERN.test(email);
}

export function sanitizeInput(input) {
  if (typeof input !== 'string') return input;
  return input.replaceAll('\0', '').trim();
}

export const unescapeLegacyNotes = notes =>
  typeof notes === 'string' ? notes.replaceAll('&lt;', '<').replaceAll('&gt;', '>') : notes;

const sanitizeIfString = value => (typeof value === 'string' ? sanitizeInput(value) : value);

export function sanitizeProject(project) {
  if (!project || typeof project !== 'object') return project;

  const sanitizeTodo = todo => {
    if (!todo || typeof todo !== 'object') return todo;
    return {
      ...todo,
      text: sanitizeInput(todo.text || ''),
      notes: sanitizeIfString(todo.notes),
      note: sanitizeIfString(todo.note),
      description: sanitizeIfString(todo.description),
      priority: sanitizeIfString(todo.priority),
      progress: sanitizeIfString(todo.progress),
      createdBy: sanitizeIfString(todo.createdBy),
    };
  };

  const sanitizeGroup = group => {
    if (!group || typeof group !== 'object') return group;
    return {
      ...group,
      name: sanitizeInput(group.name || ''),
      createdBy: sanitizeIfString(group.createdBy),
      todos: Array.isArray(group.todos) ? group.todos.map(sanitizeTodo) : group.todos,
    };
  };

  const sanitized = {
    ...project,
    name: sanitizeInput(project.name || ''),
    createdBy: sanitizeIfString(project.createdBy),
  };

  if (Array.isArray(project.groups)) sanitized.groups = project.groups.map(sanitizeGroup);

  delete sanitized.todos;
  return sanitized;
}

export function sanitizeTodoFields(payload) {
  if (!payload || typeof payload !== 'object') return {};

  const fields = {};
  if ('text' in payload) fields.text = sanitizeInput(payload.text ?? '');
  if ('notes' in payload) fields.notes = sanitizeIfString(payload.notes);
  if ('priority' in payload) fields.priority = sanitizeIfString(payload.priority);
  if ('progress' in payload) fields.progress = sanitizeIfString(payload.progress);
  return fields;
}

const VALID = { valid: true };

function checkText(value, label, max) {
  const normalized = typeof value === 'string' ? sanitizeInput(value) : '';
  if (!normalized.trim()) return { valid: false, error: `${label} is required` };
  if (normalized.length > max) return { valid: false, error: `${label} must be ${max} characters or fewer` };
  return null;
}

function checkId(value, path) {
  const missing = value === undefined || value === null || String(value).trim() === '';
  return missing ? { valid: false, error: `${path}.id is required` } : null;
}

function checkActor(value, label) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !sanitizeInput(value))
    return { valid: false, error: `${label} must be a non-empty string when provided` };

  return null;
}

function isValidIsoDate(value) {
  if (value === undefined || value === null) return true;
  if (typeof value !== 'string' || !value.trim()) return false;
  return Number.isFinite(Date.parse(value));
}

function checkIsoDates(target, fields, label) {
  for (const field of fields) if (!isValidIsoDate(target[field])) return { valid: false, error: label(field) };

  return null;
}

function checkUniqueIds(items, label) {
  const seen = new Set();
  for (const item of items) {
    const id = String(item.id);
    if (seen.has(id)) return { valid: false, error: `${label} must have unique ids` };
    seen.add(id);
  }
  return null;
}

export function validateProjectName(name) {
  return checkText(name, 'Project name', PROJECT_NAME_MAX_LENGTH) ?? VALID;
}

export function validateGroupName(name) {
  return checkText(name, 'Group name', PROJECT_NAME_MAX_LENGTH) ?? VALID;
}

function validateTodo(todo, path) {
  if (!todo || typeof todo !== 'object') return { valid: false, error: `${path} must be an object` };

  if (todo.priority && !ALLOWED_TODO_PRIORITIES.has(todo.priority))
    return { valid: false, error: `${path}.priority must be one of: high, standard, low` };

  if (todo.progress && !ALLOWED_TODO_PROGRESS.has(todo.progress))
    return { valid: false, error: `${path}.progress must be one of: todo, in-progress, completed, dropped` };

  return (
    checkId(todo.id, path) ??
    checkText(todo.text, `${path}.text`, TODO_TEXT_MAX_LENGTH) ??
    checkActor(todo.createdBy, `${path}.createdBy`) ??
    checkActor(todo.updatedBy, `${path}.updatedBy`) ??
    checkIsoDates(todo, ['createdAt', 'statusChangedAt', 'updatedAt'], f => `${path}.${f} must be a valid ISO date`) ??
    VALID
  );
}

export function validateTodoInput(todo) {
  return validateTodo(todo, 'todo');
}

function validateGroup(group, path) {
  if (!group || typeof group !== 'object') return { valid: false, error: `${path} must be an object` };

  const invalid =
    checkId(group.id, path) ??
    checkText(group.name, `${path}.name`, PROJECT_NAME_MAX_LENGTH) ??
    checkActor(group.createdBy, `${path}.createdBy`) ??
    checkIsoDates(group, ['createdAt'], f => `${path}.${f} must be a valid ISO date`);
  if (invalid) return invalid;

  if (group.todos !== undefined && !Array.isArray(group.todos))
    return { valid: false, error: `${path}.todos must be an array when provided` };

  const todos = Array.isArray(group.todos) ? group.todos : [];
  for (const [index, todo] of todos.entries()) {
    const validTodo = validateTodo(todo, `${path}.todos[${index}]`);
    if (!validTodo.valid) return validTodo;
  }

  return checkUniqueIds(todos, `${path}.todos`) ?? VALID;
}

export function validateProjectStructure(project) {
  if (!project || typeof project !== 'object') return { valid: false, error: 'Project must be an object' };

  if (project.id !== undefined && project.id !== null && String(project.id).trim() === '')
    return { valid: false, error: 'Project id must be a non-empty string when provided' };

  const nameValidation = validateProjectName(project.name);
  if (!nameValidation.valid) return nameValidation;

  if (!project.createdBy || typeof project.createdBy !== 'string' || !sanitizeInput(project.createdBy))
    return { valid: false, error: 'Project createdBy is required' };

  const invalidDate = checkIsoDates(
    project,
    ['createdAt', 'updatedAt', 'deletedAt', 'restoredAt'],
    f => `Project ${f} must be a valid ISO date when provided`
  );
  if (invalidDate) return invalidDate;

  const groups = Array.isArray(project.groups) ? project.groups : [];
  for (const [index, group] of groups.entries()) {
    const validatedGroup = validateGroup(group, `groups[${index}]`);
    if (!validatedGroup.valid) return validatedGroup;
  }

  const duplicateGroup = checkUniqueIds(groups, 'Project groups');
  if (duplicateGroup) return duplicateGroup;

  if (Array.isArray(project.todos) && project.todos.length > 0)
    return { valid: false, error: 'Todos must be added to a group, not directly to a project' };

  return VALID;
}
