# Documentation and comment style

Reference sheet for JSDoc and inline comments. Modeled on the flat style used in
[isahooman/slate](https://github.com/isahooman/slate) (see `bot/components/core/fileHandler.js`).
Enforced by the `jsdoc/*` rules in `eslint.config.js`.

## Rules

- One JSDoc block per function, class and method. Place it directly above the declaration.
- Start with a plain sentence describing what it does. Add extra lines only for behavior that is not obvious.
- Keep the tags flat: `@param`, `@returns`, `@author`. No nested object types like `{{a: string}}`.
- Document object properties with dotted `@param` lines instead.
- `@param {type} name Description.` with no hyphen between the name and description.
- Optional params use `[name]`. Defaults go in the code, not the doc.
- Every `@returns` has a type and a description, including `{Promise<void>}`.
- Use simple types: `string`, `number`, `boolean`, `object`, `Function`, `string[]`, `Promise<object>`, `object|null`.
- Finish with `@author isahooman`.
- Inline `//` comments are full sentences in sentence case, on their own line above the step they explain.
  Comment the why or the step, not what the syntax already says.

## Function template

```js
/**
 * Short description of what the function does.
 * Extra detail only when needed.
 * @param {string} target Path to operate on.
 * @param {object} [options] Optional settings.
 * @param {boolean} [options.strict] Fail on warnings.
 * @returns {Promise<string[]>} Matching paths.
 * @author isahooman
 */
async function example(target, options = {}) {
  // Resolve the path before checking it.
  const resolved = path.resolve(target);
  ...
}
```

## No return value

```js
/**
 * Removes the temporary build directory.
 * @returns {Promise<void>} Resolves when finished.
 * @author isahooman
 */
```

## Module-level values

```js
/**
 * Bun plugin that resolves `/shared/...` imports.
 * @type {object}
 * @author isahooman
 */
```

## Scope

JSDoc is required everywhere, including `client/`. The client override that turned the `jsdoc/require-*` rules off
has been removed, so client files now report warnings until they are documented.
