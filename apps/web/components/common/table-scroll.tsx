"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Horizontal-scroll wrapper for wide tables. Shows a trailing-edge fade while
 * more columns sit off-screen so narrow viewports discover that the table
 * scrolls horizontally. Works in both LTR and RTL layouts.
 */
export function TableScroll({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [moreTrailing, setMoreTrailing] = React.useState(false);

  React.useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      const remaining =
        el.scrollWidth - el.clientWidth - Math.abs(el.scrollLeft);
      setMoreTrailing(remaining > 1);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, []);

  return (
    <div className={cn("relative overflow-hidden", className)}>
      <div ref={scrollRef} className="overflow-x-auto">
        {children}
      </div>
      {moreTrailing ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 end-0 w-10 ltr:bg-gradient-to-l rtl:bg-gradient-to-r from-card to-transparent"
        />
      ) : null}
    </div>
  );
}
