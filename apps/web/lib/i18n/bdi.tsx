import * as React from "react";

export interface BdiProps extends React.HTMLAttributes<HTMLElement> {
  children: React.ReactNode;
  /** Direction override. Defaults to 'ltr' which is standard for SKUs, phone numbers, codes. */
  dir?: "ltr" | "rtl" | "auto";
}

/**
 * Bi-directional isolation wrapper component.
 * Isolates embedded LTR content (SKU, phone numbers, external links, currency codes, prices)
 * from surrounding RTL text to prevent character-level bidirectional flipping.
 */
export function Bdi({ children, dir = "ltr", className, ...props }: BdiProps) {
  return (
    <bdi dir={dir} className={className} {...props}>
      {children}
    </bdi>
  );
}

/**
 * Convenience component specifically for LTR content embedded in RTL pages
 * (e.g. phone numbers like +96650..., SKU codes, URLs).
 */
export function LtrContent({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLElement>) {
  return (
    <span dir="ltr" className={className} {...props}>
      {children}
    </span>
  );
}
