import { int, mysqlEnum, mysqlTable, text, mediumtext, timestamp, varchar, datetime, boolean, index, uniqueIndex } from "drizzle-orm/mysql-core";

/**
 * Core user table backing auth flow.
 */
export const users = mysqlTable("users", {
  id: int("id").autoincrement().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  passwordHash: varchar("passwordHash", { length: 255 }),
  role: mysqlEnum("role", ["user", "admin"]).default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

/**
 * Résidents de l'atelier
 */
export const residents = mysqlTable("residents", {
  id: int("id").autoincrement().primaryKey(),
  firstName: varchar("firstName", { length: 100 }).notNull(),
  lastName: varchar("lastName", { length: 100 }).notNull(),
  email: varchar("email", { length: 320 }).notNull(),
  phone: varchar("phone", { length: 20 }),
  isActive: boolean("isActive").default(true).notNull(),
  isDeleted: boolean("isDeleted").default(false).notNull(), // Archivage au lieu de suppression définitive
  hasMissedCheckout: boolean("hasMissedCheckout").default(false).notNull(), // Indique si le résident a oublié de pointer en partant
  missedCheckoutAttendanceId: int("missedCheckoutAttendanceId"), // ID du pointage oublié pour accès direct
  outOfPackageMinutes: int("outOfPackageMinutes").default(0).notNull(), // Cumul des minutes hors forfait EN ATTENTE (dépassements non encore reportés ni abandonnés)
  settledOutOfPackageMinutes: int("settledOutOfPackageMinutes").default(0).notNull(), // Minutes hors forfait SOLDÉES (abandonnées à la création d'un forfait), à ne plus recompter
  shelfNumber: varchar("shelfNumber", { length: 20 }), // Numéro d'étagère attribué au résident
  shelfTicktickTaskRef: varchar("shelfTicktickTaskRef", { length: 100 }), // Tâche TickTick « étagère à vider » ("projectId/taskId"), cochée quand l'étagère est vidée
  artistSignature: mediumtext("artistSignature"), // Signature artistique en base64 (image PNG)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type Resident = typeof residents.$inferSelect;
export type InsertResident = typeof residents.$inferInsert;

/**
 * Forfaits des résidents
 * Types de forfaits disponibles:
 * - 15h valables 8 semaines
 * - 30h valables 8 semaines
 * - 30h valables 4 semaines
 * - 180h valables 6 mois
 */
export const packages = mysqlTable("packages", {
  id: int("id").autoincrement().primaryKey(),
  residentId: int("residentId")
    .notNull()
    .references(() => residents.id, { onDelete: 'cascade' }),
  packageType: varchar("packageType", { length: 50 }).notNull(), // "15h_8w", "30h_8w", "30h_4w", "180h_6m" ou "custom_{id}"
  totalHours: int("totalHours").notNull(), // ATTENTION: Malgré le nom, ce champ stocke des MINUTES (ex: 900 = 15h)
  usedHours: int("usedHours").default(0).notNull(), // ATTENTION: Malgré le nom, ce champ stocke des MINUTES
  deductedMinutes: int("deductedMinutes").default(0), // Minutes déduites lors de la création (heures hors forfait reportées)
  startDate: datetime("startDate").notNull(),
  endDate: datetime("endDate").notNull(),
  isActive: boolean("isActive").default(true).notNull(),
  status: mysqlEnum("status", ["active", "pending", "expired"]).default("active").notNull(), // pending = en attente de validation par Nicolas
  reminderSent: boolean("reminderSent").default(false).notNull(), // E-mail de rappel envoyé (7 jours avant)
  expirationEmailSent: boolean("expirationEmailSent").default(false).notNull(), // E-mail d'expiration envoyé
  wixPaymentId: varchar("wixPaymentId", { length: 100 }), // ID du paiement Wix à l'origine de la création (évite les doublons si le webhook est renvoyé)
  autoStart: boolean("autoStart").default(false).notNull(), // Forfait payé d'avance, en file : démarre tout seul quand le forfait en cours est fini
  shelfEmailSent: boolean("shelfEmailSent").default(false).notNull(), // E-mail "étagère à vider" envoyé (J+7 après la fin du forfait)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => ({
  residentIdIdx: index("packages_residentId_idx").on(table.residentId),
  isActiveIdx: index("packages_isActive_idx").on(table.isActive),
  wixPaymentIdIdx: uniqueIndex("packages_wixPaymentId_idx").on(table.wixPaymentId),
}));

export type Package = typeof packages.$inferSelect;
export type InsertPackage = typeof packages.$inferInsert;

/**
 * Pointages des résidents (arrivées et départs)
 */
export const attendances = mysqlTable("attendances", {
  id: int("id").autoincrement().primaryKey(),
  residentId: int("residentId")
    .notNull()
    .references(() => residents.id, { onDelete: 'cascade' }),
  packageId: int("packageId")
    .references(() => packages.id, { onDelete: 'cascade' }),
  checkInTime: datetime("checkInTime").notNull(),
  checkOutTime: datetime("checkOutTime"),
  durationMinutes: int("durationMinutes"), // Durée en minutes
  attendanceType: mysqlEnum("attendanceType", ["normal", "adjustment_add", "adjustment_subtract"]).default("normal").notNull(), // Type de pointage
  note: varchar("note", { length: 255 }), // Note optionnelle (ex: raison de l'ajustement)
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => ({
  residentIdIdx: index("attendances_residentId_idx").on(table.residentId),
  packageIdIdx: index("attendances_packageId_idx").on(table.packageId),
}));

export type Attendance = typeof attendances.$inferSelect;
export type InsertAttendance = typeof attendances.$inferInsert;

/**
 * Historique des e-mails envoyés
 */
export const emailLogs = mysqlTable("emailLogs", {
  id: int("id").autoincrement().primaryKey(),
  residentId: int("residentId")
    .notNull()
    .references(() => residents.id, { onDelete: 'cascade' }),
  packageId: int("packageId")
    .references(() => packages.id, { onDelete: 'set null' }),
  emailType: mysqlEnum("emailType", ["reminder", "expiration", "session_summary", "guide", "shelf_release", "integrity_alert", "payment_queued"]).notNull(),
  recipientEmail: varchar("recipientEmail", { length: 320 }).notNull(),
  subject: varchar("subject", { length: 255 }).notNull(),
  sentAt: timestamp("sentAt").defaultNow().notNull(),
  success: boolean("success").default(true).notNull(),
}, (table) => ({
  residentIdIdx: index("emailLogs_residentId_idx").on(table.residentId),
}));

export type EmailLog = typeof emailLogs.$inferSelect;
export type InsertEmailLog = typeof emailLogs.$inferInsert;

/**
 * Notes et commentaires sur les résidents
 */
export const notes = mysqlTable("notes", {
  id: int("id").autoincrement().primaryKey(),
  residentId: int("residentId")
    .notNull()
    .references(() => residents.id, { onDelete: 'cascade' }),
  content: text("content").notNull(),
  createdBy: varchar("createdBy", { length: 255 }).notNull(), // Nom de l'utilisateur qui a créé la note
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
}, (table) => ({
  residentIdIdx: index("notes_residentId_idx").on(table.residentId),
}));

export type Note = typeof notes.$inferSelect;
export type InsertNote = typeof notes.$inferInsert;

/**
 * Configuration des templates d'emails
 */
export const emailTemplates = mysqlTable("emailTemplates", {
  id: int("id").autoincrement().primaryKey(),
  templateType: mysqlEnum("templateType", ["reminder", "expiration", "session_summary"]).notNull().unique(),
  subject: varchar("subject", { length: 255 }).notNull(),
  body: text("body").notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type EmailTemplate = typeof emailTemplates.$inferSelect;
export type InsertEmailTemplate = typeof emailTemplates.$inferInsert;

/**
 * Configuration générale de l'atelier (singleton : une seule ligne, id=1)
 */
export const atelierSettings = mysqlTable("atelierSettings", {
  id: int("id").autoincrement().primaryKey(),
  totalShelves: int("totalShelves").default(0).notNull(), // Nombre total d'étagères dans l'atelier
  reminderDaysBeforeExpiry: int("reminderDaysBeforeExpiry").default(7).notNull(), // Nombre de jours avant expiration pour envoyer le rappel
  guideEmailEnabled: boolean("guideEmailEnabled").default(true).notNull(), // Envoyer le guide des bonnes pratiques à l'inscription
  // Liens de paiement pour les emails (JSON stocké en texte)
  paymentLinks: text("paymentLinks"), // JSON: { links: [{ label: string, url: string }] }
  wixAutoActivatePackage: boolean("wixAutoActivatePackage").default(true).notNull(), // Forfait créé par paiement Wix : actif immédiatement (true) ou en attente de validation (false)
  reminderSendHour: int("reminderSendHour").default(9).notNull(), // Heure (0-23, Europe/Paris) d'envoi des rappels automatiques
  missedCheckoutCutoffHour: int("missedCheckoutCutoffHour").default(22).notNull(), // Heure (0-23, Europe/Paris) de clôture automatique des pointages oubliés
  autoPaymentLinksEnabled: boolean("autoPaymentLinksEnabled").default(true).notNull(), // Liens de paiement Wix personnels dans les e-mails
  paymentLinkValidityDays: int("paymentLinkValidityDays").default(15).notNull(), // Durée de validité de ces liens (jours)
  paymentLinkPackageTypeIds: text("paymentLinkPackageTypeIds"), // JSON : ids des forfaits proposés ; null = tous les forfaits en vente
  ticktickEmail: varchar("ticktickEmail", { length: 320 }), // Adresse « ajouter des tâches par e-mail » de TickTick : copie des alertes de l'atelier ; null = désactivé
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});
export type AtelierSettings = typeof atelierSettings.$inferSelect;
export type InsertAtelierSettings = typeof atelierSettings.$inferInsert;

/**
 * Types de forfaits configurables
 * Permet de créer, modifier et supprimer les types de forfaits proposés aux résidents
 */
export const packageTypes = mysqlTable("packageTypes", {
  id: int("id").autoincrement().primaryKey(),
  label: varchar("label", { length: 100 }).notNull(), // Ex: "15h / 8 semaines"
  totalMinutes: int("totalMinutes").notNull(), // Nombre d'heures en MINUTES (ex: 900 = 15h)
  durationWeeks: int("durationWeeks").notNull(), // Durée de validité en semaines
  price: int("price").notNull(), // Prix en euros
  isActive: boolean("isActive").default(true).notNull(), // Visible lors de la création d'un forfait
  sortOrder: int("sortOrder").default(0).notNull(), // Ordre d'affichage
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().onUpdateNow().notNull(),
});

export type PackageType = typeof packageTypes.$inferSelect;
export type InsertPackageType = typeof packageTypes.$inferInsert;

/**
 * Tokens d'action à usage unique (correction heure de sortie, création forfait en attente)
 */
export const actionTokens = mysqlTable("actionTokens", {
  id: int("id").autoincrement().primaryKey(),
  token: varchar("token", { length: 64 }).notNull().unique(),
  actionType: mysqlEnum("actionType", ["fix_checkout", "create_pending_package"]).notNull(),
  residentId: int("residentId").notNull().references(() => residents.id, { onDelete: 'cascade' }),
  attendanceId: int("attendanceId").references(() => attendances.id, { onDelete: 'cascade' }), // Pour fix_checkout
  packageTypeId: int("packageTypeId"), // Pour create_pending_package
  usedAt: datetime("usedAt"), // NULL = pas encore utilisé
  expiresAt: datetime("expiresAt").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
});

export type ActionToken = typeof actionTokens.$inferSelect;
export type InsertActionToken = typeof actionTokens.$inferInsert;

/**
 * Historique « Annuler » de la page de gestion des forfaits : état (forfaits,
 * pointages, champs du résident) avant et après chaque action, par résident.
 */
export const undoActions = mysqlTable("undoActions", {
  id: int("id").autoincrement().primaryKey(),
  residentId: int("residentId").notNull().references(() => residents.id, { onDelete: 'cascade' }),
  label: varchar("label", { length: 255 }).notNull(),
  beforeState: mediumtext("beforeState").notNull(),
  afterState: mediumtext("afterState").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => ({
  residentIdIdx: index("undoActions_residentId_idx").on(table.residentId),
}));

export type UndoAction = typeof undoActions.$inferSelect;

/**
 * Liens de paiement Wix personnels (un par forfait en vente, créés au rappel,
 * valables 15 jours, à usage unique). Permet de savoir avec certitude quel
 * résident a payé quel forfait quand Wix signale un paiement.
 */
export const wixPaymentLinks = mysqlTable("wixPaymentLinks", {
  id: int("id").autoincrement().primaryKey(),
  residentId: int("residentId").notNull().references(() => residents.id, { onDelete: 'cascade' }),
  packageTypeId: int("packageTypeId").notNull(),
  wixPaymentLinkId: varchar("wixPaymentLinkId", { length: 100 }).notNull(),
  url: varchar("url", { length: 500 }).notNull(),
  amount: int("amount").notNull(), // Prix en euros au moment de la création
  expiresAt: datetime("expiresAt").notNull(),
  paidAt: datetime("paidAt"),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
}, (table) => ({
  residentIdIdx: index("wixPaymentLinks_residentId_idx").on(table.residentId),
  wixPaymentLinkIdIdx: uniqueIndex("wixPaymentLinks_wixPaymentLinkId_idx").on(table.wixPaymentLinkId),
}));

export type WixPaymentLink = typeof wixPaymentLinks.$inferSelect;

/**
 * Pointages envoyés par la tablette (en direct ou depuis sa file hors connexion).
 * eventId est généré par la tablette : un même pointage renvoyé plusieurs fois
 * (réseau coupé, réponse perdue) n'est appliqué qu'une fois et renvoie la même
 * réponse. result = réponse JSON mémorisée (ou { error }), null pendant le traitement.
 */
export const kioskEvents = mysqlTable("kioskEvents", {
  id: int("id").autoincrement().primaryKey(),
  eventId: varchar("eventId", { length: 64 }).notNull().unique(),
  residentId: int("residentId").notNull().references(() => residents.id, { onDelete: 'cascade' }),
  action: mysqlEnum("action", ["checkin", "checkout"]).notNull(),
  occurredAt: datetime("occurredAt").notNull(), // heure réelle de l'appui sur la tablette
  attendanceId: int("attendanceId").references(() => attendances.id, { onDelete: 'set null' }),
  result: text("result"),
  receivedAt: timestamp("receivedAt").defaultNow().notNull(),
}, (table) => ({
  residentIdIdx: index("kioskEvents_residentId_idx").on(table.residentId),
}));

export type KioskEvent = typeof kioskEvents.$inferSelect;
