import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Calendar, Plus } from "lucide-react";
import { PageHeader } from "../page-header";
import { StatCard } from "../stat-card";
import { StatusPill } from "../status-pill";
import { EmptyState } from "../empty-state";
import { Select } from "../../ui/select";
import { Skeleton } from "../../ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../ui/table";

describe("shared UI & common design primitives", () => {
  it("renders PageHeader with back link, badge, and actions", () => {
    const markup = renderToStaticMarkup(
      createElement(PageHeader, {
        title: "Patients",
        description: "Active clinic roster",
        backHref: "/",
        backLabel: "Dashboard",
        badge: createElement(StatusPill, { label: "12 active", tone: "success" }),
        actions: createElement("button", { type: "button" }, "New Patient"),
      }),
    );

    expect(markup).toContain("Patients");
    expect(markup).toContain("Active clinic roster");
    expect(markup).toContain('href="/"');
    expect(markup).toContain("12 active");
    expect(markup).toContain("New Patient");
  });

  it("renders StatCard with tabular-data value and optional link", () => {
    const markup = renderToStaticMarkup(
      createElement(StatCard, {
        label: "Today's Appointments",
        value: 18,
        description: "Scheduled for today",
        icon: Calendar,
        tone: "primary",
        href: "/schedule",
      }),
    );

    expect(markup).toContain("Today&#x27;s Appointments");
    expect(markup).toContain("18");
    expect(markup).toContain("tabular-data");
    expect(markup).toContain('href="/schedule"');
  });

  it("renders Table with horizontal scroll wrapper and numeric cells", () => {
    const markup = renderToStaticMarkup(
      createElement(
        Table,
        null,
        createElement(
          TableHeader,
          null,
          createElement(
            TableRow,
            null,
            createElement(TableHead, null, "Patient"),
            createElement(TableHead, { numeric: true }, "Balance"),
          ),
        ),
        createElement(
          TableBody,
          null,
          createElement(
            TableRow,
            null,
            createElement(TableCell, null, "Biscuit"),
            createElement(TableCell, { numeric: true }, "$120.00"),
          ),
        ),
      ),
    );

    expect(markup).toContain("overflow-x-auto");
    expect(markup).toContain("Biscuit");
    expect(markup).toContain("$120.00");
    expect(markup).toContain("text-end tabular-data");
  });

  it("renders Select, Skeleton, and EmptyState cleanly", () => {
    const markup = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement(
          Select,
          { "aria-label": "Species", defaultValue: "canine" },
          createElement("option", { value: "canine" }, "Canine"),
        ),
        createElement(Skeleton, { className: "h-4 w-20" }),
        createElement(EmptyState, {
          icon: Calendar,
          title: "No records yet",
          description: "Add your first record to get started.",
          action: {
            label: "Add Record",
            onClick: () => undefined,
            icon: Plus,
          },
        }),
      ),
    );

    expect(markup).toContain("<select");
    expect(markup).toContain("Canine");
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain("No records yet");
    expect(markup).toContain("Add Record");
  });
});
