/**
 * Lightweight syntax highlighter emitting hljs-compatible CSS class spans.
 * No external dependencies. Supports: js/ts, python, css, html/xml, json,
 * bash/shell, sql, c/cpp, java, rust, go, ruby, yaml.
 */

function escHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Tokenize `src` using an ordered list of {re, cls} rules.
 * Earlier rules take priority at the same position; among ties, longer match wins.
 * Returns an HTML string with <span class="cls">...</span> tokens.
 */
function tokenize(src, rules) {
  const compiled = rules.map(r => ({
    re: new RegExp(r.re.source, (r.re.flags || '').replace(/[gmy]/g, '') + 'gm'),
    cls: r.cls,
  }));
  let out = '';
  let pos = 0;
  const len = src.length;

  while (pos < len) {
    let earliest = len;
    let earliestEnd = len;
    let earliestCls = null;

    for (const c of compiled) {
      c.re.lastIndex = pos;
      const m = c.re.exec(src);
      if (m !== null)
        if (m.index < earliest || (m.index === earliest && m.index + m[0].length > earliestEnd)) {
          earliest = m.index;
          earliestEnd = m.index + m[0].length;
          earliestCls = c.cls;
        }
    }

    if (earliestCls === null) {
      out += escHtml(src.slice(pos));
      break;
    }

    if (earliest > pos) out += escHtml(src.slice(pos, earliest));

    const matched = src.slice(earliest, earliestEnd);
    out += `<span class="${earliestCls}">${escHtml(matched)}</span>`;
    pos = earliestEnd > earliest ? earliestEnd : earliest + 1;
  }

  return out;
}

// ─── Language rule sets ───────────────────────────────────────────────────────

// Shared string/comment helpers (used by multiple languages)
const DQSTRING = { re: /"(?:[^"\\]|\\.)*"/, cls: 'hljs-string' };
const SQSTRING = { re: /'(?:[^'\\]|\\.)*'/, cls: 'hljs-string' };
const BTSTRING = { re: /`(?:[^`\\]|\\.)*`/, cls: 'hljs-string' }; // no nested ${} coloring
const LINECOMMENT_SLSL = { re: /\/\/[^\n]*/, cls: 'hljs-comment' };
const BLOCKCOMMENT = { re: /\/\*[\s\S]*?\*\//, cls: 'hljs-comment' };
const HASH_COMMENT = { re: /#[^\n]*/, cls: 'hljs-comment' };
const NUMBER_BASE = {
  re: /\b(?:0[xX][0-9a-fA-F]+[nN]?|0[bB][01]+[nN]?|0[oO][0-7]+[nN]?|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[nN]?)\b/,
  cls: 'hljs-number',
};

// ── JavaScript / TypeScript ────────────────────────────────────────────────────
const JS_RULES = [
  BLOCKCOMMENT,
  LINECOMMENT_SLSL,
  BTSTRING,
  DQSTRING,
  SQSTRING,
  NUMBER_BASE,
  {
    re: /\b(?:abstract|as|async|await|break|case|catch|class|const|continue|debugger|declare|default|delete|do|else|enum|export|extends|finally|for|from|function|if|implements|import|in|instanceof|interface|let|module|namespace|new|of|override|private|protected|public|readonly|return|satisfies|static|super|switch|throw|try|type|typeof|using|var|void|while|with|yield)\b/,
    cls: 'hljs-keyword',
  },
  { re: /\b(?:true|false|null|undefined|NaN|Infinity)\b/, cls: 'hljs-literal' },
  {
    re: /\b(?:Array|BigInt|Boolean|Date|Error|EvalError|Float32Array|Float64Array|Function|Int16Array|Int32Array|Int8Array|JSON|Map|Math|Number|Object|Promise|Proxy|RangeError|ReferenceError|Reflect|RegExp|Set|String|Symbol|SyntaxError|TypeError|URIError|Uint16Array|Uint32Array|Uint8Array|WeakMap|WeakRef|WeakSet|clearInterval|clearTimeout|console|decodeURI|decodeURIComponent|document|encodeURI|encodeURIComponent|eval|fetch|globalThis|isFinite|isNaN|parseFloat|parseInt|queueMicrotask|setInterval|setTimeout|window|Blob|Buffer|File|FormData|Headers|NodeList|Request|Response|URL|URLSearchParams|XMLHttpRequest|AbortController|AbortSignal|Event|EventTarget|HTMLElement)\b/,
    cls: 'hljs-built_in',
  },
  { re: /\b([A-Z][A-Za-z0-9_$]*)\b(?!\s*\()/, cls: 'hljs-title' },
  { re: /\b[A-Za-z_$][\w$]*(?=\s*\()/, cls: 'hljs-title' },
  { re: /@[A-Za-z_$][\w$]*/, cls: 'hljs-meta' },
];

// ── Python ────────────────────────────────────────────────────────────────────
const PY_RULES = [
  { re: /"""[\s\S]*?"""|'''[\s\S]*?'''/, cls: 'hljs-string' },
  HASH_COMMENT,
  { re: /(?:[frbuFRBU]{0,2}(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'))/, cls: 'hljs-string' },
  NUMBER_BASE,
  {
    re: /\b(?:and|as|assert|async|await|break|class|continue|def|del|elif|else|except|exec|finally|for|from|global|if|import|in|is|lambda|nonlocal|not|or|pass|print|raise|return|try|while|with|yield)\b/,
    cls: 'hljs-keyword',
  },
  { re: /\b(?:True|False|None)\b/, cls: 'hljs-literal' },
  {
    re: /\b(?:abs|all|any|bin|bool|breakpoint|bytearray|bytes|callable|chr|classmethod|compile|complex|copyright|credits|delattr|dict|dir|divmod|enumerate|eval|exec|exit|filter|float|format|frozenset|getattr|globals|hasattr|hash|help|hex|id|input|int|isinstance|issubclass|iter|len|license|list|locals|map|max|memoryview|min|next|object|oct|open|ord|pow|print|property|quit|range|repr|reversed|round|set|setattr|slice|sorted|staticmethod|str|sum|super|tuple|type|vars|zip|self|cls|__init__|__str__|__repr__|__len__|__iter__|__next__|__enter__|__exit__)\b/,
    cls: 'hljs-built_in',
  },
  { re: /\b[A-Za-z_][\w]*(?=\s*\()/, cls: 'hljs-title' },
  { re: /\bdef\s+([A-Za-z_]\w*)/, cls: 'hljs-title' },
  { re: /\bclass\s+([A-Za-z_]\w*)/, cls: 'hljs-title' },
  { re: /@[A-Za-z_][\w.]*/, cls: 'hljs-meta' },
];

// ── CSS ───────────────────────────────────────────────────────────────────────
const CSS_RULES = [
  BLOCKCOMMENT,
  LINECOMMENT_SLSL,
  { re: /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/, cls: 'hljs-string' },
  {
    re: /\b(?:\d+\.?\d*|\.\d+)(?:%|px|em|rem|vh|vw|vmin|vmax|pt|pc|cm|mm|in|ex|ch|fr|deg|rad|turn|s|ms|dpi|dpcm|dppx)?\b/,
    cls: 'hljs-number',
  },
  { re: /#[0-9a-fA-F]{3,8}\b/, cls: 'hljs-number' },
  {
    re: /\b(?:important|not|is|has|where|matches|any|lang|dir|nth-child|nth-last-child|nth-of-type|nth-last-of-type|hover|focus|focus-visible|focus-within|active|visited|link|checked|disabled|enabled|placeholder|root|empty|first-child|last-child|first-of-type|last-of-type|only-child|only-of-type|target|before|after|first-line|first-letter|selection|backdrop|marker|placeholder|var|calc|clamp|min|max|rgb|rgba|hsl|hsla|oklch|lch|lab|color|linear-gradient|radial-gradient|conic-gradient|url|env|attr)\b/,
    cls: 'hljs-built_in',
  },
  {
    re: /@(?:import|media|keyframes|charset|font-face|supports|layer|container|property|scope|starting-style)\b/,
    cls: 'hljs-keyword',
  },
  { re: /![a-z]+/, cls: 'hljs-keyword' },
  { re: /[.#]?[a-zA-Z-_][\w-]*\s*(?=\{)/, cls: 'hljs-selector-tag' },
  { re: /--[a-zA-Z-_][\w-]*/, cls: 'hljs-variable' },
  { re: /[a-zA-Z-]+(?=\s*:)/, cls: 'hljs-attr' },
];

// ── HTML / XML ─────────────────────────────────────────────────────────────────
const HTML_RULES = [
  { re: /<!--[\s\S]*?-->/, cls: 'hljs-comment' },
  { re: /<!\[CDATA\[[\s\S]*?\]\]>/, cls: 'hljs-meta' },
  { re: /<!DOCTYPE[^>]*>|<\?[\s\S]*?\?>/, cls: 'hljs-meta' },
  { re: /<\/[A-Za-z][A-Za-z0-9_:-]*\s*>/, cls: 'hljs-name' },
  { re: /<[A-Za-z][A-Za-z0-9_:-]*/, cls: 'hljs-name' },
  { re: /\/>|>/, cls: 'hljs-name' },
  { re: /[A-Za-z][A-Za-z0-9_:-]*\s*=/, cls: 'hljs-attr' },
  DQSTRING,
  SQSTRING,
  { re: /&[#A-Za-z0-9]+;/, cls: 'hljs-symbol' },
];

// ── JSON ───────────────────────────────────────────────────────────────────────
const JSON_RULES = [
  { re: /"(?:[^"\\]|\\.)*"\s*(?=:)/, cls: 'hljs-attr' },
  DQSTRING,
  NUMBER_BASE,
  { re: /\b(?:true|false|null)\b/, cls: 'hljs-literal' },
];

// ── Shell / Bash ───────────────────────────────────────────────────────────────
const SHELL_RULES = [
  HASH_COMMENT,
  { re: /\$\{[^}]*\}|\$[A-Za-z_]\w*/, cls: 'hljs-variable' },
  { re: /"(?:[^"\\$]|\\.|\$[^{]|\$\{[^}]*\})*"/, cls: 'hljs-string' },
  { re: /'[^']*'/, cls: 'hljs-string' },
  { re: /`[^`]*`/, cls: 'hljs-string' },
  {
    re: /\b(?:if|then|else|elif|fi|for|while|until|do|done|case|esac|in|function|return|local|export|declare|readonly|unset|source|alias|trap|set|shift|break|continue|exit)\b/,
    cls: 'hljs-keyword',
  },
  {
    re: /\b(?:echo|printf|read|cd|ls|pwd|mkdir|rm|mv|cp|chmod|chown|cat|grep|sed|awk|find|xargs|sort|uniq|head|tail|wc|cut|tr|tee|curl|wget|ssh|scp|git|npm|yarn|pnpm|bun|node|python|python3|pip|apt|brew|sudo|systemctl|docker|kubectl|cargo|go|make|cmake)\b/,
    cls: 'hljs-built_in',
  },
  { re: /\d+/, cls: 'hljs-number' },
];

// ── SQL ────────────────────────────────────────────────────────────────────────
const SQL_RULES = [
  { re: /--[^\n]*/, cls: 'hljs-comment' },
  { re: /\/\*[\s\S]*?\*\//, cls: 'hljs-comment' },
  SQSTRING,
  DQSTRING,
  { re: /\b\d+(?:\.\d+)?\b/, cls: 'hljs-number' },
  {
    re: /\b(?:SELECT|FROM|WHERE|INSERT|INTO|VALUES|UPDATE|SET|DELETE|CREATE|TABLE|DROP|ALTER|ADD|COLUMN|INDEX|VIEW|DATABASE|SCHEMA|TRIGGER|PROCEDURE|FUNCTION|RETURNING|JOIN|LEFT|RIGHT|INNER|OUTER|FULL|CROSS|ON|UNION|ALL|DISTINCT|AS|ORDER|BY|GROUP|HAVING|LIMIT|OFFSET|WITH|CTE|RECURSIVE|EXISTS|IN|NOT|AND|OR|NULL|IS|LIKE|BETWEEN|CASE|WHEN|THEN|ELSE|END|CAST|COALESCE|NULLIF|IF|PRIMARY|KEY|FOREIGN|REFERENCES|UNIQUE|DEFAULT|CHECK|CONSTRAINT|TRANSACTION|BEGIN|COMMIT|ROLLBACK|GRANT|REVOKE)\b/i,
    cls: 'hljs-keyword',
  },
  {
    re: /\b(?:COUNT|SUM|AVG|MIN|MAX|ROUND|FLOOR|CEIL|ABS|UPPER|LOWER|LENGTH|SUBSTR|SUBSTRING|REPLACE|TRIM|LTRIM|RTRIM|CONCAT|NOW|CURRENT_TIMESTAMP|DATE|TIME|YEAR|MONTH|DAY|EXTRACT|CONVERT|CAST|ISNULL|IFNULL|DECODE|ROW_NUMBER|RANK|DENSE_RANK|LEAD|LAG|FIRST_VALUE|LAST_VALUE|NTILE)\b/i,
    cls: 'hljs-built_in',
  },
  {
    re: /\b(?:INT|INTEGER|BIGINT|SMALLINT|TINYINT|FLOAT|DOUBLE|DECIMAL|NUMERIC|REAL|VARCHAR|CHAR|TEXT|NVARCHAR|NCHAR|BLOB|CLOB|DATE|TIME|DATETIME|TIMESTAMP|BOOLEAN|BOOL|JSON|UUID|SERIAL|BINARY|VARBINARY)\b/i,
    cls: 'hljs-type',
  },
];

// ── C / C++ ────────────────────────────────────────────────────────────────────
const C_RULES = [
  BLOCKCOMMENT,
  LINECOMMENT_SLSL,
  {
    re: /#\s*(?:include|define|undef|ifdef|ifndef|if|elif|else|endif|pragma|error|warning)\b[^\n]*/,
    cls: 'hljs-meta',
  },
  DQSTRING,
  SQSTRING,
  { re: /\b(?:0[xX][0-9a-fA-F]+[uUlL]*|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?[fFlLuU]*)\b/, cls: 'hljs-number' },
  {
    re: /\b(?:alignas|alignof|and|and_eq|asm|auto|bitand|bitor|bool|break|case|catch|char|char8_t|char16_t|char32_t|class|compl|concept|const|consteval|constexpr|constinit|const_cast|continue|co_await|co_return|co_yield|decltype|default|delete|do|double|dynamic_cast|else|enum|explicit|export|extern|false|float|for|friend|goto|if|inline|int|long|mutable|namespace|new|noexcept|not|not_eq|nullptr|operator|or|or_eq|private|protected|public|register|reinterpret_cast|requires|return|short|signed|sizeof|static|static_assert|static_cast|struct|switch|template|this|thread_local|throw|true|try|typedef|typeid|typename|union|unsigned|using|virtual|void|volatile|wchar_t|while|xor|xor_eq)\b/,
    cls: 'hljs-keyword',
  },
  {
    re: /\b(?:printf|scanf|malloc|calloc|realloc|free|memcpy|memset|memmove|strlen|strcpy|strcat|strcmp|strncpy|strncat|strncmp|fprintf|sprintf|sscanf|fopen|fclose|fread|fwrite|fgets|fputs|puts|abort|exit|std|cout|cin|cerr|endl|string|vector|map|set|unordered_map|unordered_set|list|deque|queue|stack|pair|tuple|make_pair|make_tuple|unique_ptr|shared_ptr|weak_ptr|make_unique|make_shared|move|forward|swap)\b/,
    cls: 'hljs-built_in',
  },
  { re: /\b[A-Z][A-Z0-9_]+\b/, cls: 'hljs-variable' },
  { re: /\b[A-Za-z_]\w*(?=\s*\()/, cls: 'hljs-title' },
];

// ── Java ───────────────────────────────────────────────────────────────────────
const JAVA_RULES = [
  BLOCKCOMMENT,
  LINECOMMENT_SLSL,
  { re: /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/, cls: 'hljs-string' },
  { re: /\b(?:0[xX][0-9a-fA-F]+[lL]?|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?[fFdDlL]?)\b/, cls: 'hljs-number' },
  {
    re: /\b(?:abstract|assert|boolean|break|byte|case|catch|char|class|const|continue|default|do|double|else|enum|extends|final|finally|float|for|goto|if|implements|import|instanceof|int|interface|long|native|new|package|private|protected|public|record|return|sealed|short|static|strictfp|super|switch|synchronized|this|throw|throws|transient|try|var|void|volatile|while|yield)\b/,
    cls: 'hljs-keyword',
  },
  { re: /\b(?:true|false|null)\b/, cls: 'hljs-literal' },
  {
    re: /\b(?:String|Object|Integer|Long|Double|Float|Boolean|Character|Byte|Short|System|Math|StringBuilder|StringBuffer|Thread|Runnable|Exception|RuntimeException|NullPointerException|IllegalArgumentException|IllegalStateException|List|ArrayList|LinkedList|Map|HashMap|LinkedHashMap|TreeMap|Set|HashSet|LinkedHashSet|TreeSet|Optional|Stream|Collectors|Arrays|Collections|Objects|Comparable|Comparator|Iterable|Iterator|Enum|Record)\b/,
    cls: 'hljs-built_in',
  },
  { re: /@[A-Za-z]\w*/, cls: 'hljs-meta' },
  { re: /\b[A-Z][A-Za-z0-9_]*(?=\s*[<({])/, cls: 'hljs-title' },
  { re: /\b[A-Za-z_]\w*(?=\s*\()/, cls: 'hljs-title' },
];

// ── Rust ───────────────────────────────────────────────────────────────────────
const RUST_RULES = [
  BLOCKCOMMENT,
  LINECOMMENT_SLSL,
  { re: /r#*"[\s\S]*?"#*/, cls: 'hljs-string' },
  DQSTRING,
  SQSTRING,
  {
    re: /\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?:_?(?:f32|f64|i8|i16|i32|i64|i128|isize|u8|u16|u32|u64|u128|usize))?\b/,
    cls: 'hljs-number',
  },
  {
    re: /\b(?:as|async|await|break|const|continue|crate|dyn|else|enum|extern|false|fn|for|if|impl|in|let|loop|match|mod|move|mut|pub|ref|return|self|Self|static|struct|super|trait|true|type|union|unsafe|use|where|while|abstract|become|box|do|final|macro|override|priv|try|typeof|unsized|virtual|yield)\b/,
    cls: 'hljs-keyword',
  },
  {
    re: /\b(?:i8|i16|i32|i64|i128|isize|u8|u16|u32|u64|u128|usize|f32|f64|bool|char|str|String|Vec|Box|Option|Result|Some|None|Ok|Err|panic|assert|assert_eq|assert_ne|println|print|eprintln|eprint|format|write|writeln|todo|unimplemented|unreachable|dbg|env|include|cfg|derive|allow|warn|deny|forbid|macro_rules|use|mod|pub|fn|struct|enum|trait|impl|type|const|static|let|mut|ref|self|super|crate)\b/,
    cls: 'hljs-built_in',
  },
  { re: /'[A-Za-z_]\w*/, cls: 'hljs-symbol' },
  { re: /#!?\[[^\]]*\]/, cls: 'hljs-meta' },
  { re: /\b[A-Z][A-Za-z0-9_]*\b/, cls: 'hljs-title' },
  { re: /\b[a-z_]\w*(?=\s*\()/, cls: 'hljs-title' },
];

// ── Go ────────────────────────────────────────────────────────────────────────
const GO_RULES = [
  BLOCKCOMMENT,
  LINECOMMENT_SLSL,
  { re: /`[^`]*`/, cls: 'hljs-string' },
  DQSTRING,
  SQSTRING,
  { re: /\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?(?:i)?\b/, cls: 'hljs-number' },
  {
    re: /\b(?:break|case|chan|const|continue|default|defer|else|fallthrough|for|func|go|goto|if|import|interface|map|package|range|return|select|struct|switch|type|var)\b/,
    cls: 'hljs-keyword',
  },
  { re: /\b(?:true|false|nil|iota)\b/, cls: 'hljs-literal' },
  {
    re: /\b(?:append|cap|close|complex|copy|delete|imag|len|make|new|panic|print|println|real|recover|bool|byte|complex64|complex128|error|float32|float64|int|int8|int16|int32|int64|rune|string|uint|uint8|uint16|uint32|uint64|uintptr|any)\b/,
    cls: 'hljs-built_in',
  },
  { re: /\b[A-Z][A-Za-z0-9_]*\b/, cls: 'hljs-title' },
  { re: /\b[a-z_]\w*(?=\s*\()/, cls: 'hljs-title' },
];

// ── Ruby ──────────────────────────────────────────────────────────────────────
const RUBY_RULES = [
  HASH_COMMENT,
  { re: /=begin[\s\S]*?=end/, cls: 'hljs-comment' },
  { re: /(?:<<~?[-]?(['"]?)(\w+)\1[\s\S]*?\n\s*\2)/, cls: 'hljs-string' },
  { re: /"(?:[^"\\#]|\\.|#\{[^}]*\})*"/, cls: 'hljs-string' },
  SQSTRING,
  { re: /:[A-Za-z_]\w*/, cls: 'hljs-symbol' },
  { re: /\b(?:0[xX][0-9a-fA-F]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/, cls: 'hljs-number' },
  {
    re: /\b(?:alias|and|begin|break|case|class|def|defined|do|else|elsif|end|ensure|extend|false|for|if|in|include|module|next|nil|not|or|prepend|private|protected|public|raise|redo|rescue|retry|return|self|send|super|then|true|undef|unless|until|when|while|yield)\b/,
    cls: 'hljs-keyword',
  },
  {
    re: /\b(?:puts|print|p|pp|require|require_relative|attr_accessor|attr_reader|attr_writer|initialize|to_s|to_i|to_f|to_a|to_h|Array|Hash|String|Integer|Float|Range|Regexp|Symbol|Proc|Lambda|IO|File|Dir|Pathname|Struct|OpenStruct|Comparable|Enumerable|Enumerator|Kernel|BasicObject|Object|Module|Class|NilClass|TrueClass|FalseClass|Numeric|Integer|Float|String|Symbol|Array|Hash|Range|Regexp|IO|File|Exception|RuntimeError|StandardError|ArgumentError|TypeError|NameError|NoMethodError|IndexError|KeyError|StopIteration|Errno)\b/,
    cls: 'hljs-built_in',
  },
  { re: /@{1,2}[A-Za-z_]\w*|\$[A-Za-z_]\w*/, cls: 'hljs-variable' },
  { re: /\b[A-Z][A-Za-z0-9_]*\b/, cls: 'hljs-title' },
];

// ── YAML ──────────────────────────────────────────────────────────────────────
const YAML_RULES = [
  HASH_COMMENT,
  { re: /(?:^|\s)(?:---|\.\.\.)(?:\s|$)/, cls: 'hljs-meta' },
  { re: /&[A-Za-z_]\w*|\*[A-Za-z_]\w*/, cls: 'hljs-symbol' },
  { re: /!!?[A-Za-z_][\w/]*/, cls: 'hljs-meta' },
  { re: /:\s*["'].*["']|:\s*[^#\n,[\]{}"'\n]+/, cls: 'hljs-string' },
  DQSTRING,
  SQSTRING,
  { re: /\b(?:true|false|yes|no|on|off|null|~)\b/, cls: 'hljs-literal' },
  { re: /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/, cls: 'hljs-number' },
  { re: /^\s*[A-Za-z_][\w-]*\s*(?=:)/m, cls: 'hljs-attr' },
];

// ── Markdown ──────────────────────────────────────────────────────────────────
const MARKDOWN_RULES = [
  { re: /^#{1,6}\s+.+$/m, cls: 'hljs-section' },
  { re: /(?:\*\*|__)(?:[^*_]|\\.)+(?:\*\*|__)/, cls: 'hljs-strong' },
  { re: /(?:\*|_)(?:[^*_]|\\.)+(?:\*|_)/, cls: 'hljs-emphasis' },
  { re: /`[^`]+`/, cls: 'hljs-code' },
  { re: /```[\s\S]*?```/, cls: 'hljs-code' },
  { re: /\[([^\]]*)\]\(([^)]*)\)/, cls: 'hljs-link' },
  { re: /!\[([^\]]*)\]\(([^)]*)\)/, cls: 'hljs-link' },
  { re: /^\s*[-*+]\s|^\s*\d+\.\s/m, cls: 'hljs-bullet' },
  { re: /^\s*>.+$/m, cls: 'hljs-quote' },
  { re: /(?:https?|ftp):\/\/\S+/, cls: 'hljs-link' },
];

// ── Diff ─────────────────────────────────────────────────────────────────────
const DIFF_RULES = [
  { re: /^\+\+\+[^\n]*$/m, cls: 'hljs-meta' },
  { re: /^---[^\n]*$/m, cls: 'hljs-meta' },
  { re: /^@@[^@]*@@/m, cls: 'hljs-meta' },
  { re: /^\+.*/m, cls: 'hljs-addition' },
  { re: /^-.*/m, cls: 'hljs-deletion' },
];

// ── Language registry ─────────────────────────────────────────────────────────
const LANG_MAP = {
  javascript: JS_RULES,
  js: JS_RULES,
  jsx: JS_RULES,
  typescript: JS_RULES,
  ts: JS_RULES,
  tsx: JS_RULES,
  python: PY_RULES,
  py: PY_RULES,
  css: CSS_RULES,
  scss: CSS_RULES,
  less: CSS_RULES,
  html: HTML_RULES,
  xml: HTML_RULES,
  svg: HTML_RULES,
  htm: HTML_RULES,
  json: JSON_RULES,
  jsonc: JSON_RULES,
  bash: SHELL_RULES,
  sh: SHELL_RULES,
  shell: SHELL_RULES,
  zsh: SHELL_RULES,
  fish: SHELL_RULES,
  sql: SQL_RULES,
  mysql: SQL_RULES,
  postgresql: SQL_RULES,
  sqlite: SQL_RULES,
  c: C_RULES,
  cpp: C_RULES,
  'c++': C_RULES,
  cc: C_RULES,
  cxx: C_RULES,
  h: C_RULES,
  java: JAVA_RULES,
  rust: RUST_RULES,
  rs: RUST_RULES,
  go: GO_RULES,
  golang: GO_RULES,
  ruby: RUBY_RULES,
  rb: RUBY_RULES,
  yaml: YAML_RULES,
  yml: YAML_RULES,
  markdown: MARKDOWN_RULES,
  md: MARKDOWN_RULES,
  diff: DIFF_RULES,
  patch: DIFF_RULES,
};

/**
 * Highlight a code string for the given language alias.
 * Returns an HTML string with hljs-compatible span classes.
 * If the language is unknown, returns plain escaped HTML.
 *
 * @param {string} code
 * @param {string} [lang]
 * @returns {string} HTML
 */
export function highlight(code, lang) {
  if (!code) return '';
  const rules = lang ? LANG_MAP[lang.toLowerCase()] : null;
  if (!rules) return escHtml(code);
  return tokenize(code, rules);
}
