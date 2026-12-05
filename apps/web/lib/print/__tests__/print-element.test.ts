import { describe, expect, it } from "vitest";
import { lightClassNames, printDocumentCss } from "../print-element";

describe("print document", () => {
  it("drops dark mode so receipts print black on white", () => {
    expect(lightClassNames("font-sans dark antialiased")).toBe("font-sans antialiased");
  });

  it("unclips the printed element and keeps the caller's page size", () => {
    const css = printDocumentCss("@page { size: 80mm auto; margin: 0; }");
    expect(css).toContain("@page { size: 80mm auto; margin: 0; }");
    // A dialog's max-height/overflow cut receipts off after the first item.
    expect(css).toMatch(/max-height: none !important/);
    expect(css).toMatch(/overflow: visible !important/);
    expect(css).toMatch(/\.no-print \{ display: none !important; \}/);
  });
});
