/**
 * Print one element on its own, from a hidden iframe.
 *
 * window.print() prints the whole app: the sidebar, the billing list behind
 * an invoice, toasts. Receipts inside a dialog came out worst, clipped to the
 * dialog's scroll box: an 80mm receipt stopped after its first item and the
 * totals never printed. Copying the element into an empty document with the
 * page's stylesheets prints the document alone, at full length, on the page
 * size the caller asks for.
 */

export interface PrintElementOptions {
  /** @page rule and any print-only CSS for this document. */
  pageCss: string;
  /** Document title, used by "Save as PDF" for the file name. */
  title?: string;
}

const PRINT_FRAME_ID = "openvpm-print-frame";

/** CSS for the print document: no app chrome, light colours, full height. */
export function printDocumentCss(pageCss: string): string {
  return `
${pageCss}
html, body {
  margin: 0 !important;
  padding: 0 !important;
  background: #ffffff !important;
  color: #000000;
  height: auto !important;
  overflow: visible !important;
}
body > * {
  position: static !important;
  max-height: none !important;
  overflow: visible !important;
  transform: none !important;
  box-shadow: none !important;
  visibility: visible !important;
}
.no-print { display: none !important; }
* {
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}
`;
}

/** Class names to carry over to the print document, dark mode excluded. */
export function lightClassNames(className: string): string {
  return className
    .split(/\s+/)
    .filter((c) => c && c !== "dark")
    .join(" ");
}

function waitForStylesheets(doc: Document): Promise<void> {
  const links = Array.from(doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'));
  return Promise.all(
    links.map(
      (link) =>
        new Promise<void>((resolve) => {
          if (link.sheet) return resolve();
          link.addEventListener("load", () => resolve(), { once: true });
          link.addEventListener("error", () => resolve(), { once: true });
          setTimeout(resolve, 3000);
        })
    )
  ).then(() => undefined);
}

export async function printElement(
  element: HTMLElement,
  { pageCss, title }: PrintElementOptions
): Promise<void> {
  document.getElementById(PRINT_FRAME_ID)?.remove();

  const frame = document.createElement("iframe");
  frame.id = PRINT_FRAME_ID;
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  // Off screen but laid out: some browsers print a blank page from a
  // display:none or zero-size frame.
  Object.assign(frame.style, {
    position: "fixed",
    left: "-10000px",
    top: "0",
    width: "1024px",
    height: "768px",
    border: "0",
  });
  document.body.appendChild(frame);

  const win = frame.contentWindow;
  const doc = frame.contentDocument;
  if (!win || !doc) {
    frame.remove();
    throw new Error("Couldn't open a print frame");
  }

  const head = Array.from(
    document.head.querySelectorAll<HTMLElement>('style, link[rel="stylesheet"]')
  )
    .map((node) => node.outerHTML)
    .join("\n");
  const root = document.documentElement;

  doc.open();
  doc.write(
    `<!DOCTYPE html><html lang="${root.lang || "ar"}" dir="${element.closest("[dir]")?.getAttribute("dir") || root.dir || "rtl"}" class="${lightClassNames(root.className)}" style="color-scheme: light">` +
      `<head><meta charset="utf-8"><base href="${document.baseURI}"><title></title>${head}` +
      `<style>${printDocumentCss(pageCss)}</style></head>` +
      `<body class="${lightClassNames(document.body.className)}"></body></html>`
  );
  doc.close();
  doc.title = title ?? document.title;
  doc.body.appendChild(doc.importNode(element, true));

  await waitForStylesheets(doc);
  await doc.fonts?.ready;

  const cleanup = () => setTimeout(() => frame.remove(), 1000);
  win.addEventListener("afterprint", cleanup, { once: true });
  win.focus();
  win.print();
  // Browsers that don't block on print() or fire afterprint.
  setTimeout(() => frame.remove(), 60_000);
}
