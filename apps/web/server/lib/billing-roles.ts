/**
 * Roles that may issue tax invoices, take payments, raise credit notes and
 * bill lab work. Anything that moves money needs an explicit role gate; add
 * new money-moving procedures here rather than leaving them open to every
 * signed-in user.
 */
export const BILLING_ROLES = [
  "admin",
  "manager",
  "front_desk",
  "cashier",
  "accountant",
  "veterinarian",
] as const;
