/**
 * Minimal Arduino .ino preprocessor.
 *
 * The Arduino IDE transforms a .ino sketch before compiling it:
 *   1. prepends `#include <Arduino.h>`
 *   2. auto-generates a function prototype for every function definition,
 *      so a function may be *used* before it is *defined* (the classic
 *      Arduino gotcha).
 *
 * This module implements that transformation minimally, per the ardusim
 * design: enough for ordinary sketches, not a full reimplementation of
 * arduino-builder's preprocessor.
 */

const CONTROL_KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "do",
  "else",
]);

/**
 * Replace comments and string/char literal contents with spaces, keeping
 * the input the same length (newlines preserved). Used only for detection;
 * the original source is never modified.
 */
function blankLiteralsAndComments(source: string): string {
  const out: string[] = [];
  let state: "code" | "line" | "block" | "string" | "char" = "code";
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    switch (state) {
      case "code":
        if (c === "/" && next === "/") {
          state = "line";
          out.push("  ");
          i += 2;
        } else if (c === "/" && next === "*") {
          state = "block";
          out.push("  ");
          i += 2;
        } else if (c === '"') {
          state = "string";
          out.push(c);
          i += 1;
        } else if (c === "'") {
          state = "char";
          out.push(c);
          i += 1;
        } else {
          out.push(c);
          i += 1;
        }
        break;
      case "line":
        if (c === "\n") {
          state = "code";
          out.push(c);
          i += 1;
        } else {
          out.push(" ");
          i += 1;
        }
        break;
      case "block":
        if (c === "*" && next === "/") {
          state = "code";
          out.push("  ");
          i += 2;
        } else {
          out.push(c === "\n" ? "\n" : " ");
          i += 1;
        }
        break;
      case "string":
        if (c === "\\") {
          out.push(c);
          out.push(next ?? "");
          i += 2;
        } else if (c === '"') {
          state = "code";
          out.push(c);
          i += 1;
        } else {
          out.push(c === "\n" ? "\n" : " ");
          i += 1;
        }
        break;
      case "char":
        if (c === "\\") {
          out.push(c);
          out.push(next ?? "");
          i += 2;
        } else if (c === "'") {
          state = "code";
          out.push(c);
          i += 1;
        } else {
          out.push(c === "\n" ? "\n" : " ");
          i += 1;
        }
        break;
    }
  }
  return out.join("");
}

/** Collapse all whitespace runs to a single space. */
function squeeze(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Extract `name` and `args` from the trailing `name(args)` of a segment,
 * returning the return-type tokens that precede it. Returns null when the
 * segment is not a plain function definition head.
 */
function parseDefinitionHead(segment: string): {
  returnType: string;
  name: string;
  args: string;
} | null {
  const close = segment.lastIndexOf(")");
  if (close === -1) return null;
  // Find the '(' matching that ')'.
  let depth = 0;
  let open = -1;
  for (let i = close; i >= 0; i--) {
    const c = segment[i];
    if (c === ")") depth++;
    else if (c === "(") {
      depth--;
      if (depth === 0) {
        open = i;
        break;
      }
    }
  }
  if (open === -1) return null;
  const before = segment.slice(0, open);
  const nameMatch = before.match(/([A-Za-z_][A-Za-z0-9_]*)$/);
  if (!nameMatch) return null;
  const name = nameMatch[1];
  if (CONTROL_KEYWORDS.has(name)) return null;
  const returnType = squeeze(before.slice(0, before.length - name.length));
  if (returnType === "") return null;
  // Something like `x = f()` or an attribute mess is not a definition head.
  if (returnType.includes("=") || returnType.includes("(")) return null;
  const args = squeeze(segment.slice(open + 1, close));
  return { returnType, name, args };
}

/**
 * Strip default-argument values from a parameter list.
 * Keeps prototypes valid without conflicting with existing declarations
 * that already specify defaults.
 */
function stripDefaultArgs(args: string): string {
  if (!args.includes("=")) return args;
  const parts: string[] = [];
  let dParen = 0, dAngle = 0, dBrace = 0, dBracket = 0;
  let current = "";
  for (let i = 0; i < args.length; i++) {
    const c = args[i];
    if (c === "(") dParen++;
    else if (c === ")") dParen = Math.max(0, dParen - 1);
    else if (c === "<") dAngle++;
    else if (c === ">") dAngle = Math.max(0, dAngle - 1);
    else if (c === "{") dBrace++;
    else if (c === "}") dBrace = Math.max(0, dBrace - 1);
    else if (c === "[") dBracket++;
    else if (c === "]") dBracket = Math.max(0, dBracket - 1);
    if (c === "," && dParen === 0 && dAngle === 0 && dBrace === 0 && dBracket === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += c;
  }
  parts.push(current);

  return parts
    .map((p) => {
      let p1=0,p2=0,p3=0,p4=0;
      for (let i = 0; i < p.length; i++) {
        const c = p[i];
        if (c === "(") p1++; else if (c === ")") p1 = Math.max(0,p1-1);
        else if (c === "<") p2++; else if (c === ">") p2 = Math.max(0,p2-1);
        else if (c === "{") p3++; else if (c === "}") p3 = Math.max(0,p3-1);
        else if (c === "[") p4++; else if (c === "]") p4 = Math.max(0,p4-1);
        if (c === "=" && p1===0 && p2===0 && p3===0 && p4===0) return p.slice(0, i).trimEnd();
      }
      return p.trimEnd();
    })
    .join(", ")
    .trim();
}

/**
 * Collect prototype declarations for every top-level function definition in
 * `cleanSource` (comment/string-blanked text), in order of definition.
 */
function collectPrototypes(cleanSource: string): string[] {
  // Preprocessor lines (and their backslash continuations) carry no
  // definitions we can prototype; blank them for detection purposes.
  const lines = cleanSource.split("\n");
  const detection: string[] = [];
  let inDirective = false;
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (inDirective || trimmed.startsWith("#")) {
      detection.push("");
      inDirective = line.endsWith("\\");
    } else {
      detection.push(line);
    }
  }
  const text = detection.join("\n");

  // Collect existing top-level forward declarations so we don't duplicate them.
  // (Only top-level; ignore calls inside function bodies.)
  const declared = new Set<string>();
  {
    let d = 0;
    let b = -1;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === "{") { if (d === 0) { /* entering def */ } d++; b = i; }
      else if (c === "}") { d = Math.max(0, d - 1); b = i; }
      else if (c === ";" && d === 0) {
        const seg = text.slice(b + 1, i);
        const h = parseDefinitionHead(seg);
        if (h) declared.add(h.name);
        b = i;
      }
    }
  }

  const prototypes: string[] = [];
  let depth = 0;
  let boundary = -1; // index of last ';' '}' or '{'
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{" && depth === 0) {
      const segment = text.slice(boundary + 1, i);
      const head = parseDefinitionHead(segment);
      if (head && !declared.has(head.name)) {
        prototypes.push(`${head.returnType} ${head.name}(${stripDefaultArgs(head.args)});`);
      }
      depth++;
      boundary = i;
    } else if (c === "}") {
      depth = Math.max(0, depth - 1);
      boundary = i;
    } else if (c === ";") {
      boundary = i;
    }
  }
  return prototypes;
}

/**
 * Index at which generated code should be inserted: at the start of the
 * sketch's first real code line — i.e. after its leading run of blank
 * lines, comments, and preprocessor lines — so that prototypes see any
 * types the sketch's own #includes bring in, and the generated include
 * never lands inside a function body.
 */
function findInsertionPoint(source: string): number {
  let i = 0;
  while (i < source.length) {
    const lineEnd = source.indexOf("\n", i);
    const end = lineEnd === -1 ? source.length : lineEnd + 1;
    const line = source.slice(i, lineEnd === -1 ? source.length : lineEnd);
    const trimmed = line.trim();
    if (trimmed === "") {
      i = end;
      continue;
    }
    if (trimmed.startsWith("//") || trimmed.startsWith("#")) {
      i = end;
      continue;
    }
    if (trimmed.startsWith("/*")) {
      const close = source.indexOf("*/", i);
      if (close === -1) break; // unterminated; stop skipping
      i = close + 2;
      const nl = source.indexOf("\n", i);
      i = nl === -1 ? source.length : nl + 1;
      continue;
    }
    break; // first real code line: insert here
  }
  return i;
}

/**
 * Transform .ino source into compilable C++: prepend `#include <Arduino.h>`
 * and one auto-generated prototype per top-level function definition.
 */
export function preprocessIno(source: string): string {
  const clean = blankLiteralsAndComments(source);
  const prototypes = collectPrototypes(clean);
  const at = findInsertionPoint(source);
  const generated =
    "#include <Arduino.h>\n" +
    (prototypes.length > 0 ? prototypes.join("\n") + "\n\n" : "\n");
  return source.slice(0, at) + generated + source.slice(at);
}
