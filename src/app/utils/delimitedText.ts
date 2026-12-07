type Field = { value: string; separator: string; nextOffset: number; nextLine: number };

// Keep the physical position even when a quoted field spans several lines.
function* readFields(text: string, delimiters: string, quoteAnywhere = false): Generator<Field> {
  let value = "";
  let inQuotes = false;
  let line = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && (inQuotes || quoteAnywhere || value === "")) {
      if (inQuotes && text[i + 1] === '"') {
        value += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "\r" || ch === "\n") {
      const newline = ch === "\r" && text[i + 1] === "\n" ? "\r\n" : ch;
      i += newline.length - 1;
      line++;
      if (inQuotes) value += newline;
      else {
        yield { value, separator: "\n", nextOffset: i + 1, nextLine: line };
        value = "";
      }
    } else if (!inQuotes && delimiters.includes(ch)) {
      yield { value, separator: ch, nextOffset: i + 1, nextLine: line };
      value = "";
    } else {
      value += ch;
    }
  }
  yield { value, separator: "", nextOffset: text.length, nextLine: line };
}

export function detectTableDelimiter(text: string): "tab" | "comma" {
  if (text.includes("\t")) {
    for (const field of readFields(text, ",\t")) {
      if (field.separator === "\t") return "tab";
    }
  }
  return "comma";
}

export function* readDelimitedRows(text: string, delimiter: string, options: { quoteAnywhere?: boolean } = {}) {
  let cells: string[] = [];
  let start = 0;
  let lineNumber = 1;
  for (const field of readFields(text, delimiter, options.quoteAnywhere)) {
    cells.push(field.value);
    if (field.separator === delimiter) continue;
    // A final record terminator does not add an extra spreadsheet row.
    if (start < text.length || text.length === 0) {
      yield { cells, lineNumber, raw: text.slice(start, field.nextOffset) };
    }
    cells = [];
    start = field.nextOffset;
    lineNumber = field.nextLine;
  }
}
