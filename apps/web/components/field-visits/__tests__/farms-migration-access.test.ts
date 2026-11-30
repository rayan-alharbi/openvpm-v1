import React, { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { en } from "@/lib/i18n/dictionaries/en";

vi.mock("@/lib/i18n", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/i18n")>()),
  useTranslation: () => ({ t: en, locale: "en", dir: "ltr" }),
}));

import { BreedersList } from "@/app/(dashboard)/farms/components/breeders-list";

// Vitest compiles TSX with the classic JSX runtime.
vi.stubGlobal("React", React);

const render = (canMigrate: boolean) =>
  renderToStaticMarkup(
    createElement(BreedersList, {
      breeders: [],
      canMigrate,
      onSelectBreeder: () => {},
      onOpenMigration: () => {},
    })
  );

describe("livestock migration access", () => {
  it("offers the import to administrators", () => {
    expect(render(true)).toContain(en.farms.actions.previewMigration);
    expect(render(true)).not.toContain("administrators only");
  });

  it("hides every import entry point from others and says why", () => {
    expect(render(false)).toContain("available to administrators only");
    expect(render(false)).not.toContain("<button");
  });
});
