import {
  LayoutDashboard,
  WifiOff,
  PawPrint,
  Users,
  Calendar,
  FileText,
  Receipt,
  Package,
  MessageSquare,
  Syringe,
  BellRing,
  ClipboardList,
  BarChart3,
  Settings,
  ShieldAlert,
  Bot,
  FlaskConical,
  ClipboardCheck,
  FileSpreadsheet,
  Archive,
  Tractor,
  Store,
  Tag,
  ShieldCheck,
} from "lucide-react";

export type UserRole =
  | "admin"
  | "veterinarian"
  | "technician"
  | "front_desk"
  | "viewer";

const allRoles: UserRole[] = [
  "admin",
  "veterinarian",
  "technician",
  "front_desk",
  "viewer",
];

export function isUserRole(role?: string | null): role is UserRole {
  return allRoles.includes(role as UserRole);
}

const baseItems: {
  href: string;
  label: string;
  icon: React.ElementType;
  roles: UserRole[];
}[] = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard, roles: allRoles },
  { href: "/patients", label: "Patients", icon: PawPrint, roles: allRoles },
  { href: "/clients", label: "Clients", icon: Users, roles: allRoles },
  { href: "/farms", label: "Livestock & Herds", icon: Tractor, roles: allRoles },
  { href: "/field-visits", label: "Field Visits", icon: Tractor, roles: allRoles },
  { href: "/schedule", label: "Schedule", icon: Calendar, roles: allRoles },
  { href: "/records", label: "Records", icon: FileText, roles: allRoles },
  {
    href: "/lab-results",
    label: "Lab Inbox",
    icon: FlaskConical,
    roles: ["admin", "veterinarian", "technician", "front_desk", "viewer"],
  },
  {
    href: "/lab-orders",
    label: "Lab Orders",
    icon: ClipboardCheck,
    roles: ["admin", "veterinarian", "technician", "front_desk", "viewer"],
  },
  {
    href: "/lab-reports",
    label: "Lab Reports",
    icon: FileSpreadsheet,
    roles: ["admin", "veterinarian", "technician", "front_desk", "viewer"],
  },
  { href: "/pos", label: "Point of Sale", icon: Store, roles: allRoles },
  { href: "/billing", label: "Billing", icon: Receipt, roles: allRoles },
  {
    href: "/catalog",
    label: "Service Catalog",
    icon: Tag,
    roles: ["admin", "veterinarian", "front_desk", "viewer"],
  },
  { href: "/inventory", label: "Inventory", icon: Package, roles: allRoles },
  { href: "/inbox", label: "Inbox", icon: MessageSquare, roles: allRoles },
  {
    href: "/recalls",
    label: "Recalls",
    icon: Syringe,
    roles: ["admin", "veterinarian", "front_desk"],
  },
  {
    href: "/care-reminders",
    label: "Care Reminders",
    icon: BellRing,
    roles: allRoles,
  },
  {
    href: "/migration-archive",
    label: "Imported History",
    icon: Archive,
    roles: allRoles,
  },
  {
    href: "/whiteboard",
    label: "Whiteboard",
    icon: ClipboardList,
    roles: allRoles,
  },
  {
    href: "/agent",
    label: "Agent",
    icon: Bot,
    roles: ["admin", "veterinarian"],
  },
  {
    href: "/controlled-substances",
    label: "Controlled Substances",
    icon: ShieldAlert,
    roles: ["admin", "veterinarian"],
  },
  {
    href: "/reports",
    label: "Reports",
    icon: BarChart3,
    roles: ["admin", "veterinarian"],
  },
  {
    href: "/admin",
    label: "Practice Admin",
    icon: ShieldCheck,
    roles: ["admin"],
  },
  { href: "/settings", label: "Settings", icon: Settings, roles: ["admin"] },
];

export const CORE_PATHS = [
  "/",
  "/pos",
  "/schedule",
  "/patients",
  "/clients",
  "/billing",
  "/inbox",
];
export type NavigationItem = (typeof baseItems)[number] & {
  description: string;
};
const descriptions: Record<string, string> = {
  "/pos": "Point of sale cash register, shift reconciliation, and fast Saudi VAT checkout",
  "/farms": "Breeders, agricultural holdings, herds, and MEWA livestock registry",
  "/field-visits": "Field visits, herd clinical examinations, and mobile veterinary operations",
  "/records": "Clinical notes and patient records",
  "/lab-results": "Review incoming laboratory results",
  "/lab-orders": "Create and track diagnostic laboratory orders",
  "/lab-reports": "Diagnostic laboratory reports and clinical trends",
  "/catalog": "Unified catalog of services, products, and clinic packages",
  "/inventory": "Stock, products and supplies",
  "/recalls": "Vaccination recalls and follow-ups",
  "/care-reminders": "Upcoming preventive care",
  "/migration-archive": "Records imported from another system",
  "/whiteboard": "See the clinic’s active visits",
  "/agent": "Ask for help with clinic work",
  "/controlled-substances": "Controlled drug records and accountability",
  "/reports": "Practice activity and financial reports",
  "/admin": "Practice administration, billing recovery, and operations",
};
/** Arabic tool descriptions for the Tools dialog, keyed like `descriptions`. */
export const NAV_DESCRIPTIONS_AR: Record<string, string> = {
  "/pos": "صندوق نقطة البيع ومطابقة الورديات والدفع السريع مع ضريبة القيمة المضافة",
  "/farms": "المربّون والحيازات الزراعية والقطعان وسجل الثروة الحيوانية لدى الوزارة",
  "/field-visits": "الزيارات الحقلية والفحوص السريرية للقطعان والعمل البيطري المتنقل",
  "/records": "الملاحظات السريرية وسجلات المرضى",
  "/lab-results": "مراجعة نتائج المختبر الواردة",
  "/lab-orders": "إنشاء طلبات المختبر التشخيصية ومتابعتها",
  "/lab-reports": "تقارير المختبر التشخيصية والاتجاهات السريرية",
  "/catalog": "دليل موحّد للخدمات والمنتجات وباقات العيادة",
  "/inventory": "المخزون والمنتجات والمستلزمات",
  "/recalls": "تذكيرات التطعيم والمتابعات",
  "/care-reminders": "الرعاية الوقائية القادمة",
  "/migration-archive": "سجلات مستوردة من نظام آخر",
  "/whiteboard": "الزيارات الجارية في العيادة",
  "/agent": "اطلب المساعدة في أعمال العيادة",
  "/controlled-substances": "سجلات الأدوية المراقبة والمساءلة عنها",
  "/reports": "تقارير نشاط العيادة وتقاريرها المالية",
  "/admin": "إدارة العيادة واسترداد الفوترة والعمليات",
  "/offline/field.html": "حضّر الزيارات المنزلية واكتب الملاحظات واطبع الإيصالات دون اتصال",
};
const fieldItem: NavigationItem = {
  href: "/offline/field.html",
  label: "Offline Field",
  icon: WifiOff,
  roles: ["admin"],
  description: "Prepare house calls, write notes and print receipts offline",
};
export const TOOL_PATHS = [
  ...baseItems
    .filter(
      (item) => !CORE_PATHS.includes(item.href) && item.href !== "/settings",
    )
    .map((item) => item.href),
  fieldItem.href,
];
export function availableNavigation(
  role: string | null | undefined,
  fieldEnabled = false,
) {
  if (!isUserRole(role)) return [];
  return [...baseItems, ...(fieldEnabled ? [fieldItem] : [])]
    .filter((item) => item.roles.includes(role))
    .map((item) => ({
      ...item,
      description:
        descriptions[item.href] ??
        (item.href === fieldItem.href ? fieldItem.description : ""),
    }));
}
export function isNavigationActive(href: string, pathname: string) {
  return href === "/"
    ? pathname === "/"
    : pathname === href || pathname.startsWith(`${href}/`);
}
