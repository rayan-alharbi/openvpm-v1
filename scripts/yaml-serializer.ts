export function toYaml(obj: unknown, indent = 0): string {
  const pad = "  ".repeat(indent);

  if (obj === null || obj === undefined) {
    return "null";
  }

  if (typeof obj === "boolean") {
    return obj ? "true" : "false";
  }

  if (typeof obj === "number") {
    return String(obj);
  }

  if (typeof obj === "string") {
    // If multiline string
    if (obj.includes("\n")) {
      const lines = obj.split("\n");
      return `|\n${lines.map((l) => `${pad}  ${l}`).join("\n")}`;
    }
    // If empty string
    if (obj === "") {
      return '""';
    }
    // Check if string needs quotes
    if (
      /^[0-9]+$/.test(obj) ||
      /^(true|false|null|yes|no|on|off)$/i.test(obj) ||
      /^[*&!%@`#~]/.test(obj) ||
      /[\r\t\0]/.test(obj) ||
      obj.startsWith(" ") ||
      obj.endsWith(" ") ||
      obj.includes(": ") ||
      obj.includes(' #') ||
      obj.startsWith("- ") ||
      obj.includes('"') ||
      obj.includes("'") ||
      /[{}\[\],]/.test(obj)
    ) {
      return JSON.stringify(obj);
    }
    return obj;
  }

  if (Array.isArray(obj)) {
    if (obj.length === 0) return "[]";
    return obj
      .map((item) => {
        if (typeof item === "object" && item !== null && !Array.isArray(item)) {
          const innerYaml = toYaml(item, indent + 1);
          // First key of the object goes on the same line as '- '
          const lines = innerYaml.split("\n");
          const firstLine = lines[0].trimStart();
          const restLines = lines.slice(1);
          if (restLines.length === 0) {
            return `${pad}- ${firstLine}`;
          }
          return `${pad}- ${firstLine}\n${restLines.join("\n")}`;
        } else {
          return `${pad}- ${toYaml(item, indent + 1)}`;
        }
      })
      .join("\n");
  }

  if (typeof obj === "object") {
    const keys = Object.keys(obj as Record<string, unknown>);
    if (keys.length === 0) return "{}";
    return keys
      .map((key) => {
        const val = (obj as Record<string, unknown>)[key];
        // Format key
        const formattedKey = /^[a-zA-Z0-9_\-\./]+$/.test(key)
          ? key
          : JSON.stringify(key);

        if (val === null || val === undefined) {
          return `${pad}${formattedKey}: null`;
        }
        if (typeof val === "object") {
          if (Array.isArray(val) && val.length === 0) {
            return `${pad}${formattedKey}: []`;
          }
          if (!Array.isArray(val) && Object.keys(val).length === 0) {
            return `${pad}${formattedKey}: {}`;
          }
          const nested = toYaml(val, indent + 1);
          return `${pad}${formattedKey}:\n${nested}`;
        }
        return `${pad}${formattedKey}: ${toYaml(val, indent)}`;
      })
      .join("\n");
  }

  return String(obj);
}
