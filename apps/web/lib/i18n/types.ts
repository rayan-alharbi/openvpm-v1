export type Locale = "en" | "ar";
export type Direction = "ltr" | "rtl";

export type PluralCategory = "zero" | "one" | "two" | "few" | "many" | "other";

export interface PluralForms {
  zero?: string;
  one?: string;
  two?: string;
  few?: string;
  many?: string;
  other: string;
}

export interface NavTranslations {
  dashboard: string;
  clients: string;
  patients: string;
  appointments: string;
  schedule: string;
  records: string;
  billing: string;
  inventory: string;
  inbox: string;
  recalls: string;
  careReminders: string;
  importedHistory: string;
  whiteboard: string;
  labInbox: string;
  agent: string;
  controlledSubstances: string;
  settings: string;
  reports: string;
  farms: string;
  fieldVisits?: string;
  logout: string;
  profile: string;
  newAction: string;
  newClient: string;
  newPatient: string;
  newAppointment: string;
  newInvoice: string;
}

export interface AuthTranslations {
  signInTitle: string;
  signInSubtitle: string;
  email: string;
  password: string;
  signInButton: string;
  signingIn: string;
  forgotPassword: string;
  dontHaveAccount: string;
  registerPractice: string;
  emailPlaceholder: string;
  passwordPlaceholder: string;
  checkoutSuccess: string;
  checkoutCancelled: string;
  serviceUnavailable: string;
  language: string;
  forgotPasswordTitle: string;
  forgotPasswordSubtitle: string;
  sendResetLink: string;
  sendingResetLink: string;
  checkInbox: string;
  backToSignIn: string;
  resetPasswordTitle: string;
  chooseNewPassword: string;
  newPassword: string;
  passwordResetDone: string;
  resettingPassword: string;
  invalidResetLink: string;
}

export interface ClientTranslations {
  title: string;
  client: string;
  clients: string;
  newClient: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  notes: string;
  searchClients: string;
  noClientsFound: string;
  manageClientsSubtitle: string;
  noPhone: string;
  noEmail: string;
  cityNotListed: string;
  addedOn: string;
  nameHeader: string;
  emailHeader: string;
  phoneHeader: string;
  cityHeader: string;
  createdHeader: string;
  emptySearchTitle: string;
  emptySearchDesc: string;
  emptyTitle: string;
  emptyDesc: string;
  addFirstClient: string;
  pluralCount: PluralForms;
}

export interface PatientTranslations {
  title: string;
  patient: string;
  patients: string;
  newPatient: string;
  name: string;
  species: string;
  breed: string;
  sex: string;
  dateOfBirth: string;
  weight: string;
  microchip: string;
  color: string;
  owner: string;
  status: string;
  searchPatients: string;
  noPatientsFound: string;
  managePatientsSubtitle: string;
  allSpecies: string;
  reviewDuplicates: string;
  nameHeader: string;
  speciesHeader: string;
  breedHeader: string;
  sexHeader: string;
  ownerHeader: string;
  emptySearchTitle: string;
  emptySearchDesc: string;
  emptyTitle: string;
  emptyDesc: string;
  addFirstPatient: string;
  pluralCount: PluralForms;
}

export interface PortalTranslations {
  welcome: string;
  portalTitle: string;
  myPets: string;
  upcomingAppointments: string;
  recentInvoices: string;
  messages: string;
  contactClinic: string;
  downloadSummary: string;
  vaccinationCertificate: string;
  bookAppointment: string;
  noAppointments: string;
  noInvoices: string;
  pluralPets: PluralForms;
}

export interface SearchTranslations {
  placeholder: string;
  shortcut: string;
  noResults: string;
  allResults: string;
  searchModalTitle: string;
  searchPlaceholderExtended: string;
  quickActions: string;
  navigation: string;
  unableToLoadResults: string;
  unableToConfirmAccess: string;
  retrySearch: string;
  patientsHeading: string;
  clientsHeading: string;
  holdingsHeading: string;
  herdsHeading: string;
  ownerLabel: string;
}

export interface ActionTranslations {
  save: string;
  cancel: string;
  delete: string;
  edit: string;
  create: string;
  confirm: string;
  back: string;
  next: string;
  search: string;
  filter: string;
  export: string;
  download: string;
  print: string;
  close: string;
  submit: string;
  add: string;
  update: string;
  remove: string;
  refresh: string;
  view: string;
}

export interface AppointmentTranslations {
  title: string;
  newAppointment: string;
  editAppointment: string;
  date: string;
  time: string;
  duration: string;
  provider: string;
  room: string;
  notes: string;
  reason: string;
  client: string;
  patient: string;
  status: {
    scheduled: string;
    confirmed: string;
    in_progress: string;
    completed: string;
    cancelled: string;
    no_show: string;
  };
  pluralCount: PluralForms;
}

export interface BillingTranslations {
  title: string;
  manageBillingSubtitle: string;
  invoice: string;
  invoices: string;
  invoiceNumber: string;
  date: string;
  dueDate: string;
  status: string;
  subtotal: string;
  tax: string;
  vat: string;
  vatRate: string;
  vatNumber: string;
  taxSummary: string;
  total: string;
  balanceDue: string;
  paid: string;
  paidAmount: string;
  paymentMethod: string;
  adjustments: string;
  credits: string;
  item: string;
  description: string;
  qty: string;
  unitPrice: string;
  lineTotal: string;
  printInvoice: string;
  downloadPdf: string;
  saudiVatNumber: string;
  qrCode: string;
  allTab: string;
  draftTab: string;
  sentTab: string;
  paidTab: string;
  overdueTab: string;
  voidTab: string;
  estimatesTab: string;
  paymentMethods: {
    cash: string;
    creditCard: string;
    debitCard: string;
    check: string;
    online: string;
    other: string;
  };
  statusOptions: {
    draft: string;
    sent: string;
    paid: string;
    partial: string;
    overdue: string;
    void: string;
  };
  pluralCount: PluralForms;
}

export interface SettingsTranslations {
  title: string;
  general: string;
  clinicProfile: string;
  localization: string;
  language: string;
  timezone: string;
  currency: string;
  vatNumber: string;
  security: string;
  team: string;
  templates: string;
  integrations: string;
  dataExport: string;
}

export interface OnboardingTranslations {
  welcome: string;
  step: string;
  practiceDetails: string;
  bringData: string;
  selectLanguage: string;
  getStarted: string;
  finish: string;
  clinicName: string;
  clinicAddress: string;
  clinicPhone: string;
  preferredLocale: string;
}

export interface ErrorTranslations {
  generic: string;
  required: string;
  invalidEmail: string;
  invalidPhone: string;
  notFound: string;
  unauthorized: string;
  networkError: string;
  tryAgain: string;
  saveFailed: string;
}

export interface FarmTranslations {
  title: string;
  subtitle: string;
  breeders: string;
  holdings: string;
  herds: string;
  breederProfile: string;
  searchPlaceholder: string;
  regionFilter: string;
  allRegions: string;
  allSpecies: string;
  allStatuses: string;
  allPurposes: string;
  entityType: {
    individual: string;
    commercial_entity: string;
  };
  fields: {
    holdingNumber: string;
    nationalId: string;
    commercialRegistration: string;
    agriculturalRegistry: string;
    serviceLocation: string;
    coordinates: string;
    contactName: string;
    contactPhone: string;
    isPrimary: string;
    notes: string;
    status: string;
    currentCount: string;
    ageGroup: string;
    purpose: string;
    species: string;
    mewaNumber: string;
    name: string;
    city: string;
    region: string;
    address: string;
  };
  species: {
    ovine: string;
    caprine: string;
    camelid: string;
    bovine: string;
    poultry: string;
    equine: string;
    other: string;
  };
  purpose: {
    dairy: string;
    meat: string;
    breeding: string;
    wool: string;
    racing: string;
    beauty: string;
    mixed: string;
    other: string;
  };
  status: {
    active: string;
    quarantined: string;
    archived: string;
  };
  movementTypes: {
    opening: string;
    addition: string;
    birth: string;
    mortality: string;
    sale: string;
    transfer_out: string;
    transfer_in: string;
    adjustment: string;
  };
  mewaLabels: {
    mewaCode: string;
    mewaHoldingNumber: string;
    mewaHerdNumber: string;
    electronicTag: string;
    earTag: string;
    brandMark: string;
    unifiedRegistry: string;
  };
  ledger: {
    title: string;
    subtitle: string;
    date: string;
    movement: string;
    delta: string;
    headCountAfter: string;
    servedCount: string;
    reason: string;
    recordedBy: string;
    emptyTitle: string;
    emptyDesc: string;
  };
  actions: {
    addHolding: string;
    addHerd: string;
    recordMovement: string;
    transferHeads: string;
    recordVisit: string;
    linkPatient: string;
    unlinkPatient: string;
    previewMigration: string;
    executeMigration: string;
    archiveHerd: string;
    confirmArchive: string;
    backToBreeders: string;
    backToHoldings: string;
    viewLedger: string;
    save: string;
    cancel: string;
    submit: string;
  };
  modals: {
    addHoldingTitle: string;
    addHoldingDesc: string;
    recordMovementTitle: string;
    recordMovementDesc: string;
    transferHeadsTitle: string;
    transferHeadsDesc: string;
    recordVisitTitle: string;
    recordVisitDesc: string;
    linkPatientTitle: string;
    linkPatientDesc: string;
    migrationTitle: string;
    migrationDesc: string;
    migrationDryRunBadge: string;
    migrationCommittedSuccess: string;
    quantity: string;
    destinationHerd: string;
    servedCount: string;
    reason: string;
    notes: string;
    tagNumber: string;
    tagType: string;
    selectPatient: string;
  };
  badges: {
    individual: string;
    entity: string;
    primary: string;
    active: string;
    quarantined: string;
    archived: string;
    headCount: string;
    served: string;
  };
  emptyStates: {
    breedersTitle: string;
    breedersDesc: string;
    holdingsTitle: string;
    holdingsDesc: string;
    herdsTitle: string;
    herdsDesc: string;
  };
  pluralBreeders: PluralForms;
  pluralHoldings: PluralForms;
  pluralHerds: PluralForms;
  pluralHeads: PluralForms;
}

export interface Dictionary {
  common: {
    appName: string;
    loading: string;
    all: string;
    none: string;
    yes: string;
    no: string;
  };
  nav: NavTranslations;
  actions: ActionTranslations;
  auth: AuthTranslations;
  clients: ClientTranslations;
  patients: PatientTranslations;
  portal: PortalTranslations;
  search: SearchTranslations;
  appointments: AppointmentTranslations;
  billing: BillingTranslations;
  farms: FarmTranslations;
  settings: SettingsTranslations;
  onboarding: OnboardingTranslations;
  errors: ErrorTranslations;
}
