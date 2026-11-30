/**
 * Copy deck for the welcome surface and its Polaroid guide cards, kept as
 * data so tests can hold the voice: fourth-grade reading level, benefits
 * before features, warm, and never an em or en dash.
 */

import type { WelcomeCardId } from "@/lib/welcome/cards";

export const WELCOME_COPY = {
  headlineAdmin: (practiceName: string) =>
    `Welcome to OpenVPM, ${practiceName}!`,
  headlineStaff: (firstName: string) => `Welcome, ${firstName}!`,
  headlineFallback: "Welcome to OpenVPM!",
  subline:
    "Here is what OpenVPM can do for your clinic today. Pick a card and we will show you in about a minute.",
  skip: "Skip for now",
  reopenHint: "You can come back any time from Guides in Settings.",
  setupInstead: "Set up my clinic instead",
  doneBadge: "Done",
  allDone: {
    title: "You tried them all!",
    body: "That was every guide. Ready to make OpenVPM yours? Add your logo, your team, and your real clients.",
    accept: "Make it mine",
    later: "Later",
  },
} as const;

export interface WelcomeCardCopy {
  caption: string;
  sub: string;
  chip: string;
}

export const WELCOME_CARD_COPY: Record<WelcomeCardId, WelcomeCardCopy> = {
  "ask-ai": {
    caption: "Ask the AI about a pet",
    sub: "Stop digging through charts. Just ask.",
    chip: "About 1 minute",
  },
  "your-day": {
    caption: "See your day at a glance",
    sub: "Every visit and every pet on one screen.",
    chip: "About 2 minutes",
  },
  "client-portal": {
    caption: "Give clients their own portal",
    sub: "Pet parents see visits and bills without calling you.",
    chip: "About 1 minute",
  },
  "calendar-feed": {
    caption: "See your schedule in your own calendar",
    sub: "Your clinic's day, right inside Google, Apple, or Outlook.",
    chip: "About 1 minute",
  },
};

/** The animated AI vignette's scripted exchange. */
export const AI_VIGNETTE = {
  question: "Which pets are overdue for vaccines?",
  answer: "Biscuit is 5 days past due for the DHPP shot.",
} as const;

/*
 * Arabic copy deck. Same voice: short, warm, benefits first. Kept beside the
 * English deck so both stay in step when a card changes.
 */
export const WELCOME_COPY_AR = {
  headlineAdmin: (practiceName: string) =>
    `أهلًا بك في OpenVPM، ${practiceName}!`,
  headlineStaff: (firstName: string) => `أهلًا ${firstName}!`,
  headlineFallback: "أهلًا بك في OpenVPM!",
  subline:
    "هذا ما يمكن أن يقدّمه OpenVPM لعيادتك اليوم. اختر بطاقة وسنريك خلال دقيقة تقريبًا.",
  skip: "تخطَّ الآن",
  reopenHint: "يمكنك العودة في أي وقت من الأدلة في الإعدادات.",
  setupInstead: "أفضّل إعداد عيادتي أولًا",
  doneBadge: "تم",
  allDone: {
    title: "جرّبتها كلها!",
    body: "هذه كانت جميع الأدلة. هل أنت جاهز لتخصيص OpenVPM؟ أضف شعارك وفريقك وعملاءك الحقيقيين.",
    accept: "خصّصه لعيادتي",
    later: "لاحقًا",
  },
} as const;

export const WELCOME_CARD_COPY_AR: Record<WelcomeCardId, WelcomeCardCopy> = {
  "ask-ai": {
    caption: "اسأل الذكاء الاصطناعي عن حيوان",
    sub: "لا داعي للبحث في الملفات. اسأل فقط.",
    chip: "دقيقة تقريبًا",
  },
  "your-day": {
    caption: "شاهد يومك بنظرة واحدة",
    sub: "كل زيارة وكل حيوان في شاشة واحدة.",
    chip: "دقيقتان تقريبًا",
  },
  "client-portal": {
    caption: "امنح عملاءك بوابتهم الخاصة",
    sub: "يرى أصحاب الحيوانات الزيارات والفواتير دون الاتصال بك.",
    chip: "دقيقة تقريبًا",
  },
  "calendar-feed": {
    caption: "شاهد مواعيدك في تقويمك الخاص",
    sub: "يوم عيادتك داخل تقويم Google أو Apple أو Outlook.",
    chip: "دقيقة تقريبًا",
  },
};

export const AI_VIGNETTE_AR = {
  question: "أي الحيوانات تأخّرت عن موعد التطعيم؟",
  answer: "بسكوت متأخر 5 أيام عن جرعة DHPP.",
} as const;

type WelcomeCopyDeck = {
  headlineAdmin: (practiceName: string) => string;
  headlineStaff: (firstName: string) => string;
  headlineFallback: string;
  subline: string;
  skip: string;
  reopenHint: string;
  setupInstead: string;
  doneBadge: string;
  allDone: { title: string; body: string; accept: string; later: string };
};

/** The welcome deck for the active UI locale. */
export function welcomeCopyFor(locale: string): WelcomeCopyDeck {
  return locale === "ar" ? WELCOME_COPY_AR : WELCOME_COPY;
}

export function welcomeCardCopyFor(
  locale: string,
): Record<WelcomeCardId, WelcomeCardCopy> {
  return locale === "ar" ? WELCOME_CARD_COPY_AR : WELCOME_CARD_COPY;
}

export function aiVignetteFor(locale: string): {
  question: string;
  answer: string;
} {
  return locale === "ar" ? AI_VIGNETTE_AR : AI_VIGNETTE;
}
