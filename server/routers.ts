import { COOKIE_NAME, ONE_YEAR_MS } from "@shared/const";
import bcrypt from "bcryptjs";
import { getSessionCookieOptions } from "./_core/cookies";
import { signSession } from "./_core/session";
import { RESIDENT_COOKIE_NAME, residentSpaceUrl, signResidentSession, verifyResidentLink } from "./_core/residentSession";
import type { TrpcContext } from "./_core/context";
import { systemRouter } from "./_core/systemRouter";
import { publicProcedure, protectedProcedure, kioskProcedure, router } from "./_core/trpc";
import { emailRouter } from "./emailRouter";
import { z } from "zod";
import { TRPCError } from "@trpc/server";
import * as db from "./db";
import { validateToken, markTokenUsed } from "./actionTokenService";
import { withUndo, residentOfPackage, residentOfAttendance } from "./undoService";
import { addDaysToDateString, endOfParisDay, formatParisDate, formatParisTime, getParisDateString, parisDateTimeToDate, parisDaysBetween, startOfParisDay } from "./_core/timezone";
import * as emailService from "./emailService";
import { eq } from "drizzle-orm";
import { attendances } from "../drizzle/schema";

import { OUT_OF_PACKAGE_LIMIT_MINUTES } from "./limits";
import { isAttendanceLocked, isPackageLocked } from "@shared/packageLock";

// Helper pour calculer la date de fin selon le type de forfait
function calculateEndDate(startDate: Date, packageType: string): Date {
  const end = new Date(startDate);
  switch (packageType) {
    case "15h_8w":
    case "30h_8w":
      end.setDate(end.getDate() + 56); // 8 semaines
      break;
    case "30h_4w":
      end.setDate(end.getDate() + 28); // 4 semaines
      break;
    case "180h_6m":
      end.setMonth(end.getMonth() + 6); // 6 mois
      break;
  }
  return end;
}

// Helper pour obtenir les heures totales selon le type de forfait
function getTotalHours(packageType: string): number {
  switch (packageType) {
    case "15h_8w":
      return 15 * 60; // en minutes
    case "30h_8w":
    case "30h_4w":
      return 30 * 60; // en minutes
    case "180h_6m":
      return 180 * 60; // en minutes
    default:
      return 0;
  }
}

// Espace résident : le résident connecté (cookie de session résident) — l'identifiant
// envoyé par le navigateur est alors ignoré ; sinon un admin connecté (tablette de
// l'atelier, bouton « Mon espace ») peut ouvrir l'espace du résident choisi.
function residentIdForSpace(ctx: TrpcContext, requestedId?: number): number {
  if (ctx.residentId) return ctx.residentId;
  if (ctx.user && requestedId) return requestedId;
  throw new TRPCError({ code: "UNAUTHORIZED", message: "Connecte-toi à ton espace avec le lien reçu par e-mail." });
}

const LOGIN_LINK_INTERVAL_MS = 2 * 60 * 1000;
const loginLinkSentAt = new Map<string, number>();

// Pointage enregistré mais qui fait dépasser le forfait : avertissement renvoyé
// avec la réponse (l'enregistrement a bien eu lieu, ce n'est pas une erreur).
function overflowWarning(totalMinutes: number, excessMinutes: number): string {
  const fmt = (m: number) => `${Math.floor(m / 60) > 0 ? Math.floor(m / 60) + "h" : ""}${m % 60 > 0 ? (m % 60) + "min" : ""}` || "0h";
  return `Pointage enregistré, mais il dépasse le total du forfait (${fmt(totalMinutes)}). Dépassement : ${fmt(excessMinutes)}, comptabilisé en heures hors forfait.`;
}

// Forfaits terminés figés : seul le forfait en cours (à défaut le dernier forfait)
// reste modifiable — les plus anciens ont servi à calculer les suivants.
async function assertPackageNotLocked(pkg: { id: number; residentId: number; status: string }) {
  if (pkg.status === "pending") return;
  const all = await db.getPackagesByResidentId(pkg.residentId);
  const target = all.find((p) => p.id === pkg.id);
  if (target && isPackageLocked(target, all)) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Ce forfait est terminé et un forfait plus récent existe : ses heures et ses dates ne peuvent plus être modifiées.",
    });
  }
}

// Les pointages des forfaits terminés (et, si un forfait est en cours, les heures
// hors forfait qu'il a reprises) ont servi au calcul : on n'y touche plus.
async function assertAttendanceNotLocked(
  attendance: { residentId: number; packageId: number | null },
  action: "supprimé" | "modifié"
) {
  const all = await db.getPackagesByResidentId(attendance.residentId);
  if (isAttendanceLocked(attendance, all)) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `Ce pointage appartient à un forfait terminé : il ne peut pas être ${action}.`,
    });
  }
}

export const appRouter = router({
  system: systemRouter,
  email: emailRouter,
  stats: router({
    getAttendanceStats: protectedProcedure.query(async () => {
      const attendances = await db.getAllAttendances();
      
      // Statistiques par résident
      const statsByResident = attendances.reduce((acc: any, att: any) => {
        const name = `${att.residentFirstName} ${att.residentLastName}`;
        if (!acc[name]) {
          acc[name] = { name, totalMinutes: 0, sessions: 0 };
        }
        if (att.durationMinutes) {
          acc[name].totalMinutes += att.durationMinutes;
          acc[name].sessions += 1;
        }
        return acc;
      }, {});

      // Statistiques par jour (7 derniers jours)
      const last7Days = [];
      const today = new Date();
      for (let i = 6; i >= 0; i--) {
        const date = new Date(today);
        date.setDate(date.getDate() - i);
        date.setHours(0, 0, 0, 0);
        const nextDate = new Date(date);
        nextDate.setDate(nextDate.getDate() + 1);
        
        const dayAttendances = attendances.filter((att: any) => {
          const checkIn = new Date(att.checkInTime);
          return checkIn >= date && checkIn < nextDate;
        });
        
        const totalMinutes = dayAttendances.reduce((sum: number, att: any) => 
          sum + (att.durationMinutes || 0), 0);
        
        last7Days.push({
          date: date.toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' }),
          hours: Math.round(totalMinutes / 60 * 10) / 10,
          sessions: dayAttendances.length
        });
      }

      return {
        byResident: Object.values(statsByResident)
          .sort((a: any, b: any) => b.totalMinutes - a.totalMinutes)
          .slice(0, 10),
        last7Days,
        totalSessions: attendances.length,
        totalHours: Math.round(attendances.reduce((sum: number, att: any) => 
          sum + (att.durationMinutes || 0), 0) / 60 * 10) / 10
      };
    }),

    getPackageStats: protectedProcedure
      .input(z.object({
        residentId: z.number().optional(),
        period: z.enum(["month", "quarter", "year", "all"]).default("all"),
      }))
      .query(async ({ input }) => {
        // Prix des forfaits (en euros)
        const PACKAGE_PRICES: Record<string, number> = {
          "15h_8w": 175,
          "30h_8w": 270,
          "30h_4w": 170,
          "180h_6m": 850,
        };

        // Récupérer tous les forfaits (avec infos résident)
        const allPackages = await db.getAllPackages();
        const allResidents = await db.getAllResidents();

        // Créer un map residentId -> nom
        const residentNames = new Map<number, string>();
        for (const r of allResidents) {
          residentNames.set(r.id, `${r.firstName} ${r.lastName}`);
        }

        // Filtrer par résident si demandé
        let filteredPackages = allPackages;
        if (input.residentId) {
          filteredPackages = allPackages.filter(p => p.residentId === input.residentId);
        }

        // Filtrer par période (basé sur createdAt)
        const now = new Date();
        if (input.period !== "all") {
          const cutoff = new Date(now);
          if (input.period === "month") cutoff.setMonth(cutoff.getMonth() - 1);
          else if (input.period === "quarter") cutoff.setMonth(cutoff.getMonth() - 3);
          else if (input.period === "year") cutoff.setFullYear(cutoff.getFullYear() - 1);
          filteredPackages = filteredPackages.filter(p => new Date(p.createdAt) >= cutoff);
        }

        // 1. Forfaits par catégorie
        const byCategory: Record<string, { count: number; revenue: number }> = {
          "15h_8w": { count: 0, revenue: 0 },
          "30h_8w": { count: 0, revenue: 0 },
          "30h_4w": { count: 0, revenue: 0 },
          "180h_6m": { count: 0, revenue: 0 },
        };
        for (const pkg of filteredPackages) {
          if (byCategory[pkg.packageType]) {
            byCategory[pkg.packageType].count++;
            byCategory[pkg.packageType].revenue += PACKAGE_PRICES[pkg.packageType] ?? 0;
          }
        }

        // 2. Forfaits par mois (pour graphique temporel)
        const byMonth: Record<string, { count: number; revenue: number }> = {};
        for (const pkg of filteredPackages) {
          const d = new Date(pkg.createdAt);
          const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
          if (!byMonth[key]) byMonth[key] = { count: 0, revenue: 0 };
          byMonth[key].count++;
          byMonth[key].revenue += PACKAGE_PRICES[pkg.packageType] ?? 0;
        }
        const byMonthSorted = Object.entries(byMonth)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([month, data]) => ({
            month,
            label: new Date(month + '-01').toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' }),
            ...data,
          }));

        // 3. Totaux globaux
        const totalPackages = filteredPackages.length;
        const totalRevenue = filteredPackages.reduce((sum, p) => sum + (PACKAGE_PRICES[p.packageType] ?? 0), 0);

        // 4. Forfaits expirés prématurément (heures épuisées avant la date de fin)
        // isActive=false ET usedHours >= totalHours ET endDate > now (date pas encore atteinte)
        const expiredEarly = filteredPackages.filter(p => {
          if (p.isActive) return false;
          const hoursExhausted = p.usedHours >= p.totalHours;
          const dateNotReached = new Date(p.endDate) > now;
          return hoursExhausted && dateNotReached;
        });

        // 5. Forfaits expirés par date (date atteinte avec heures non utilisées)
        // isActive=false ET endDate < now ET usedHours < totalHours
        const expiredByDate = filteredPackages.filter(p => {
          if (p.isActive) return false;
          const dateReached = new Date(p.endDate) <= now;
          const hasUnusedHours = p.usedHours < p.totalHours;
          return dateReached && hasUnusedHours;
        });

        const totalLostMinutes = expiredByDate.reduce((sum, p) => sum + (p.totalHours - p.usedHours), 0);

        // Regroupement par type de forfait : lesquels expirent le plus souvent
        // avec des heures perdues (et non un par un, pour repérer une tendance).
        const expiredByDateTypeStats: Record<string, { count: number; lostMinutes: number }> = {};
        for (const p of expiredByDate) {
          if (!expiredByDateTypeStats[p.packageType]) {
            expiredByDateTypeStats[p.packageType] = { count: 0, lostMinutes: 0 };
          }
          expiredByDateTypeStats[p.packageType].count++;
          expiredByDateTypeStats[p.packageType].lostMinutes += p.totalHours - p.usedHours;
        }
        const expiredByDateByType = Object.entries(expiredByDateTypeStats)
          .map(([packageType, data]) => ({
            packageType,
            count: data.count,
            lostHours: Math.round(data.lostMinutes / 60 * 10) / 10,
          }))
          .sort((a, b) => b.count - a.count || b.lostHours - a.lostHours);

        // 6. Stats par résident (pour tableau détaillé)
        const byResident: Record<number, {
          residentId: number;
          residentName: string;
          totalPackages: number;
          totalRevenue: number;
          expiredEarlyCount: number;
          expiredByDateCount: number;
          lostHours: number;
        }> = {};

        for (const pkg of filteredPackages) {
          if (!byResident[pkg.residentId]) {
            byResident[pkg.residentId] = {
              residentId: pkg.residentId,
              residentName: residentNames.get(pkg.residentId) ?? 'Inconnu',
              totalPackages: 0,
              totalRevenue: 0,
              expiredEarlyCount: 0,
              expiredByDateCount: 0,
              lostHours: 0,
            };
          }
          const r = byResident[pkg.residentId];
          r.totalPackages++;
          r.totalRevenue += PACKAGE_PRICES[pkg.packageType] ?? 0;

          // Expiré prématurément
          if (!pkg.isActive && pkg.usedHours >= pkg.totalHours && new Date(pkg.endDate) > now) {
            r.expiredEarlyCount++;
          }
          // Expiré par date avec heures perdues
          if (!pkg.isActive && new Date(pkg.endDate) <= now && pkg.usedHours < pkg.totalHours) {
            r.expiredByDateCount++;
            r.lostHours += Math.round((pkg.totalHours - pkg.usedHours) / 60 * 10) / 10;
          }
        }

        return {
          totalPackages,
          totalRevenue,
          byCategory: Object.entries(byCategory).map(([type, data]) => ({
            type,
            label: type === '15h_8w' ? '15h/8sem' : type === '30h_8w' ? '30h/8sem' : type === '30h_4w' ? '30h/4sem' : '180h/6mois',
            price: PACKAGE_PRICES[type] ?? 0,
            ...data,
          })),
          byMonth: byMonthSorted,
          expiredEarlyCount: expiredEarly.length,
          expiredByDateCount: expiredByDate.length,
          totalLostHours: Math.round(totalLostMinutes / 60 * 10) / 10,
          expiredByDateByType,
          byResident: Object.values(byResident).sort((a, b) => b.totalRevenue - a.totalRevenue),
        };
      }),
  }),
  auth: router({
    me: publicProcedure.query(opts => {
      if (!opts.ctx.user) return null;
      const { passwordHash: _hash, ...user } = opts.ctx.user;
      return user;
    }),
    login: publicProcedure
      .input(
        z.object({
          email: z.string().email(),
          password: z.string().min(1),
        })
      )
      .mutation(async ({ ctx, input }) => {
        const invalidCredentials = new TRPCError({
          code: "UNAUTHORIZED",
          message: "E-mail ou mot de passe incorrect",
        });

        const user = await db.getUserByEmail(input.email);
        if (!user || !user.passwordHash) {
          throw invalidCredentials;
        }

        const passwordOk = await bcrypt.compare(input.password, user.passwordHash);
        if (!passwordOk) {
          throw invalidCredentials;
        }

        const token = await signSession(
          { openId: user.openId, name: user.name ?? "" },
          { expiresInMs: ONE_YEAR_MS }
        );

        const cookieOptions = getSessionCookieOptions(ctx.req);
        ctx.res.cookie(COOKIE_NAME, token, { ...cookieOptions, maxAge: ONE_YEAR_MS });

        await db.upsertUser({ openId: user.openId, lastSignedIn: new Date() });

        return { success: true } as const;
      }),
    logout: publicProcedure.mutation(({ ctx }) => {
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });
      return {
        success: true,
      } as const;
    }),
  }),

  residentAuth: router({
    // Envoie le lien de connexion. Même réponse que l'adresse soit connue ou non
    // (on ne doit pas pouvoir deviner qui est inscrit), 1 envoi max par adresse
    // toutes les 2 minutes.
    requestLoginLink: publicProcedure
      .input(z.object({ email: z.string().trim().email() }))
      .mutation(async ({ input }) => {
        const key = input.email.toLowerCase();
        const now = Date.now();
        const last = loginLinkSentAt.get(key);
        if (!last || now - last >= LOGIN_LINK_INTERVAL_MS) {
          loginLinkSentAt.set(key, now);
          const resident = await db.getResidentByEmail(key);
          if (resident && resident.isActive && resident.email) {
            const { sendResidentLoginLinkEmail } = await import("./emailService");
            await sendResidentLoginLinkEmail(resident.email, resident.firstName, await residentSpaceUrl(resident.id))
              .catch((err) => console.error("[ResidentAuth] Échec d'envoi du lien de connexion:", err));
          }
        }
        return { success: true } as const;
      }),

    // Ouvre l'espace à partir du lien reçu par e-mail : l'appareil est reconnu 1 an.
    redeemLink: publicProcedure
      .input(z.object({ token: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        const residentId = await verifyResidentLink(input.token);
        const resident = residentId ? await db.getResidentById(residentId) : null;
        if (!resident || !resident.isActive) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Ce lien a expiré ou n'est plus valable." });
        }
        ctx.res.cookie(RESIDENT_COOKIE_NAME, await signResidentSession(resident.id), {
          ...getSessionCookieOptions(ctx.req),
          maxAge: ONE_YEAR_MS,
        });
        return { success: true } as const;
      }),

    logout: publicProcedure.mutation(({ ctx }) => {
      ctx.res.clearCookie(RESIDENT_COOKIE_NAME, { ...getSessionCookieOptions(ctx.req), maxAge: -1 });
      return { success: true } as const;
    }),

    // Liens de paiement d'un nouveau forfait pour « Mon espace » : liens personnels Wix
    // (créés ou réutilisés, comme dans les e-mails de rappel), sinon liens fixes des
    // Paramètres. Mutation : appelée au clic, elle peut créer des liens chez Wix.
    preparePaymentLinks: publicProcedure
      .input(z.object({ residentId: z.number().optional() }).optional())
      .mutation(async ({ ctx, input }) => {
        const residentId = residentIdForSpace(ctx, input?.residentId);
        const resident = await db.getResidentById(residentId);
        if (!resident) throw new TRPCError({ code: "NOT_FOUND", message: "Résident non trouvé" });

        const { getPaymentLinksForResident } = await import("./wixPaymentLinkService");
        const personal = await getPaymentLinksForResident(resident);
        if (personal && personal.length > 0) {
          const until = new Date(Math.min(...personal.map((l) => l.expiresAt.getTime())));
          return {
            links: personal.map((l) => ({ label: l.label, price: l.price as number | null, url: l.url })),
            validUntil: until.toISOString() as string | null,
          };
        }
        const settings = await db.getAtelierSettings();
        let fixed: { label: string; url: string }[] = [];
        try {
          fixed = settings?.paymentLinks ? (JSON.parse(settings.paymentLinks).links ?? []) : [];
        } catch { /* réglage illisible : aucun lien */ }
        return { links: fixed.map((l) => ({ label: l.label, price: null as number | null, url: l.url })), validUntil: null as string | null };
      }),

    getInfo: publicProcedure
      .input(z.object({ residentId: z.number().optional() }).optional())
      .query(async ({ ctx, input }) => {
        const residentId = residentIdForSpace(ctx, input?.residentId);
        const resident = await db.getResidentById(residentId);
        if (!resident) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Résident non trouvé" });
        }

        const activePackage = await db.getDisplayPackageForResident(residentId);
        // Afficher TOUS les pointages du résident (y compris ceux sans forfait,
        // ex: session enregistrée alors qu'aucun forfait n'était actif).
        const attendances = await db.getAttendancesByResidentId(residentId);

        // Forfait déjà payé qui démarrera à la fin du forfait en cours.
        const queuedPackages = (await db.getPackagesByResidentId(residentId))
          .filter((p) => p.status === 'pending' && p.autoStart)
          .sort((a, b) => a.id - b.id);
        const nextPackage = queuedPackages[0] ?? null;

        // Accès public (identifiant seul, sans session) : uniquement ce que l'espace
        // résident affiche — ni e-mail, ni téléphone, ni nom complet, ni champs
        // internes, pour qu'en essayant des identifiants on ne récupère pas la base.
        return {
          resident: {
            id: resident.id,
            firstName: resident.firstName,
            lastName: resident.lastName ? `${resident.lastName.trim().charAt(0)}.` : "",
          },
          activePackage: activePackage && {
            packageType: activePackage.packageType,
            totalHours: activePackage.totalHours,
            usedHours: activePackage.usedHours,
            startDate: activePackage.startDate,
            endDate: activePackage.endDate,
          },
          nextPackage: nextPackage && { packageType: nextPackage.packageType },
          // Heures hors forfait en attente (déduites du prochain forfait).
          outOfPackageMinutes: resident.outOfPackageMinutes ?? 0,
          attendances: attendances.map((a) => ({
            id: a.id,
            checkInTime: a.checkInTime,
            checkOutTime: a.checkOutTime,
            durationMinutes: a.durationMinutes,
            // Séance comptée hors forfait (aucun forfait valable ce jour-là).
            outOfPackage: a.packageId === null && a.attendanceType === "normal",
          })),
        };
      }),

    createManualSession: publicProcedure
      .input(z.object({
        residentId: z.number().optional(),
        checkInTime: z.string(),
        checkOutTime: z.string(),
      }))
      .mutation(async ({ ctx, input: rawInput }) => {
        const input = { ...rawInput, residentId: residentIdForSpace(ctx, rawInput.residentId) };
        const resident = await db.getResidentById(input.residentId);
        if (!resident || !resident.isActive) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Résident non trouvé ou inactif' });
        }

        // Blocage si le solde d'heures hors-forfait en attente a déjà atteint la limite
        if ((resident.outOfPackageMinutes ?? 0) >= OUT_OF_PACKAGE_LIMIT_MINUTES) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: "Le solde d'heures hors-forfait a atteint la limite de 5h. Il faut régulariser (nouveau forfait, ou « + Heures » sur le forfait) avant de pouvoir pointer à nouveau.",
          });
        }

        const checkInTime = new Date(input.checkInTime);
        const checkOutTime = new Date(input.checkOutTime);

        // Validation : heure de départ après heure d'arrivée
        if (checkOutTime <= checkInTime) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: "L'heure de départ doit être après l'heure d'arrivée.",
          });
        }

        // Validation : uniquement le jour même
        const today = new Date();
        const isToday = (d: Date) =>
          d.getFullYear() === today.getFullYear() &&
          d.getMonth() === today.getMonth() &&
          d.getDate() === today.getDate();
        if (!isToday(checkInTime) || !isToday(checkOutTime)) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'La session doit être enregistrée pour le jour même uniquement.',
          });
        }

        // S'il existe un pointage ouvert créé PAR ERREUR aujourd'hui (ex: résident
        // qui a oublié de pointer à l'arrivée et dont l'unique clic, en fin de
        // session, a été interprété comme une arrivée), on le remplace par la
        // session correcte saisie ici plutôt que de bloquer. Un pointage ouvert
        // plus ancien (jamais possible en pratique : la clôture automatique de
        // 22h le referme chaque soir) est laissé intact par précaution.
        const openAttendance = await db.getOpenAttendance(input.residentId);
        if (openAttendance) {
          if (!isToday(new Date(openAttendance.checkInTime))) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: 'Un pointage est déjà en cours depuis un autre jour. Contacte l\'atelier.',
            });
          }
          await db.deleteAttendance(openAttendance.id);
        }

        // Validation : pas de chevauchement avec un pointage déjà enregistré ce jour-là
        if (await db.hasOverlappingAttendance(input.residentId, checkInTime, checkOutTime)) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Cette plage horaire chevauche un pointage déjà enregistré.',
          });
        }

        // Récupérer le forfait actif — optionnel : un résident sans forfait
        // actif peut quand même enregistrer sa session, elle sera comptée
        // hors-forfait (comme un pointage normal sans forfait valable).
        const activePackage = await db.getActivePackageByResidentId(input.residentId);

        // Validation : pas avant le début du forfait (uniquement s'il y en a un)
        if (activePackage?.startDate) {
          const packageStartDate = new Date(activePackage.startDate);
          if (checkInTime < packageStartDate) {
            throw new TRPCError({
              code: 'BAD_REQUEST',
              message: `La session ne peut pas être avant le début du forfait (${packageStartDate.toLocaleDateString('fr-FR')}).`,
            });
          }
        }

        const durationMinutes = Math.floor((checkOutTime.getTime() - checkInTime.getTime()) / (1000 * 60));
        if (durationMinutes < 1) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'La durée de la session doit être d\'au moins 1 minute.',
          });
        }

        await db.createAttendance({
          residentId: input.residentId,
          packageId: activePackage?.id ?? null,
          checkInTime,
          checkOutTime,
          durationMinutes,
        });

        // Recalcul global pour garantir la cohérence de tous les forfaits du résident
        await db.fullRecalculateResident(input.residentId);

        return { success: true, durationMinutes };
      }),
  }),

  residents: router({
    list: protectedProcedure.query(async () => {
      const residents = await db.getAllResidents();
      const residentsWithLastReminder = await Promise.all(
        residents.map(async (resident) => {
          const lastReminder = await db.getLastReminderByResidentId(resident.id);
          return {
            ...resident,
            lastReminderDate: lastReminder?.sentAt || null,
          };
        })
      );
      return residentsWithLastReminder;
    }),

    listActive: protectedProcedure.query(async () => {
      return await db.getActiveResidents();
    }),

    getById: protectedProcedure
      .input(z.object({ id: z.number() }))
      .query(async ({ input }) => {
        const resident = await db.getResidentById(input.id);
        if (!resident) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Résident non trouvé" });
        }
        return resident;
      }),

    create: protectedProcedure
      .input(z.object({
        firstName: z.string().min(1).max(100),
        lastName: z.string().min(1).max(100),
        email: z.string().email().max(320).optional().or(z.literal('')),
        phone: z.string().max(20).optional(),
        shelfNumber: z.string().max(20).optional().or(z.literal('')),
        artistSignature: z.string().optional().nullable(),
      }))
      .mutation(async ({ input }) => {
        const newResidentId = await db.createResident({
          ...input,
          email: input.email || '',
          shelfNumber: input.shelfNumber || null,
          artistSignature: input.artistSignature || null,
          isActive: true,
        });
        // Envoyer le guide des bonnes pratiques si l'email est renseigné et l'option activée
        if (input.email) {
          const settings = await db.getAtelierSettings();
          if (settings?.guideEmailEnabled !== false) {
            const { sendGuideEmail } = await import('./emailService');
            sendGuideEmail(input.email, input.firstName, newResidentId).catch(err =>
              console.error('[Email] Failed to send guide email on create:', err)
            );
          }
        }
        return { success: true };
      }),

    update: protectedProcedure
      .input(z.object({
        id: z.number().positive(),
        firstName: z.string().min(1).max(100).optional(),
        lastName: z.string().min(1).max(100).optional(),
        email: z.string().email().max(320).optional(),
        phone: z.string().max(20).optional(),
        isActive: z.boolean().optional(),
        shelfNumber: z.string().max(20).optional().nullable(),
        artistSignature: z.string().optional().nullable(),
      }))
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updateResident(id, data);
        return { success: true };
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteResident(input.id);
        return { success: true };
      }),

    // Retirer à la main l'alerte « pointage oublié » (« ! » rouge), par exemple quand
    // l'heure de clôture automatique convient ou que le pointage appartient à un
    // forfait terminé et ne peut plus être corrigé.
    dismissMissedCheckout: protectedProcedure
      .input(z.object({ residentId: z.number() }))
      .mutation(async ({ input }) => {
        return withUndo(input.residentId, "retrait de l'alerte de pointage oublié", async () => {
          await db.updateResident(input.residentId, { hasMissedCheckout: false, missedCheckoutAttendanceId: null });
          return { success: true };
        });
      }),

    // Étagère vidée par l'atelier : elle redevient non occupée, le résident en est informé par
    // e-mail puis il est archivé (récupérable depuis la page des résidents archivés).
    releaseShelf: protectedProcedure
      .input(z.object({ residentId: z.number() }))
      .mutation(async ({ input }) => {
        const resident = await db.getResidentById(input.residentId);
        if (!resident) throw new TRPCError({ code: "NOT_FOUND", message: "Résident non trouvé" });
        const shelfNumber = (resident.shelfNumber ?? "").trim();
        await db.updateResident(input.residentId, { shelfNumber: null });
        const { closeShelfTask } = await import("./shelfService");
        await closeShelfTask(input.residentId);

        let emailSent = false;
        if (shelfNumber) {
          const { sendShelfReleasedEmail } = await import("./shelfService");
          emailSent = await sendShelfReleasedEmail(resident, shelfNumber).catch((err) => {
            console.error("[Shelf] Échec de l'e-mail au résident:", err);
            return false;
          });
        }
        await db.deleteResident(input.residentId);
        return { success: true, emailSent, archived: true };
      }),

    // Résidents déjà prévenus (forfait fini depuis 7 jours, non prolongé) qui gardent encore leur étagère.
    getShelvesToEmpty: protectedProcedure.query(async () => {
      return await db.findShelvesToEmpty();
    }),

    listArchived: protectedProcedure.query(async () => {
      return await db.getArchivedResidents();
    }),

    restore: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.restoreResident(input.id);
        return { success: true };
      }),

    getWithActivePackage: protectedProcedure.query(async () => {
      return await db.getActiveResidentsOverview();
    }),

  }),

  packages: router({
    getByResidentId: protectedProcedure
      .input(z.object({ residentId: z.number() }))
      .query(async ({ input }) => {
        const packages = await db.getPackagesByResidentId(input.residentId);
        const attendances = await db.getAttendancesByResidentId(input.residentId);
        const resident = await db.getResidentById(input.residentId);

        // Le badge reflète le solde encore dû (résident.outOfPackageMinutes),
        // pas le total brut historique.
        const outOfPackageAttendanceIds = db.computeOutOfPackageAttendanceIds(
          attendances,
          new Map([[input.residentId, resident?.outOfPackageMinutes ?? 0]])
        );

        // Enrichir les attendances avec isOutOfPackage
        // carriedOverPackageId : forfait qui a repris ce pointage hors forfait (affiché à sa couleur).
        const enrichedAttendances = attendances.map(att => ({
          ...att,
          isOutOfPackage: outOfPackageAttendanceIds.has(att.id),
          carriedOverPackageId: db.carriedOverPackageId(att, packages),
        }));

        // Les valeurs usedHours et totalHours en base sont maintenues à jour par fullRecalculateResident.
        // On les retourne telles quelles, comme le fait l'espace personnel du résident.
        // outOfPackageMinutes = heures hors forfait non encore déduites (pour le forfait le plus récent)
        const enrichedPackages = packages.map(pkg => {
          const isLatestPackage = packages[0]?.id === pkg.id;
          const outOfPackageMinutes = isLatestPackage ? (resident?.outOfPackageMinutes || 0) : 0;
          return { ...pkg, outOfPackageMinutes };
        });

        return { packages: enrichedPackages, attendances: enrichedAttendances };
      }),

    getActiveByResidentId: protectedProcedure
      .input(z.object({ residentId: z.number() }))
      .query(async ({ input }) => {
        return await db.getActivePackageByResidentId(input.residentId);
      }),

    getOutOfPackageHours: protectedProcedure
      .input(z.object({ residentId: z.number() }))
      .query(async ({ input }) => {
        return await db.getOutOfPackageHoursByResidentId(input.residentId);
      }),

    getAllOutOfPackageHours: protectedProcedure
      .query(async () => {
        const map = await db.getAllOutOfPackageHours();
        // Convertir Map en objet pour la sérialisation tRPC
        return Object.fromEntries(map);
      }),

    getRecentWixPaidPackages: protectedProcedure
      .query(async () => {
        const rows = await db.getRecentWixPaidPackages(20);
        return rows.map(r => ({
          id: r.id,
          residentId: r.residentId,
          residentName: `${r.residentFirstName} ${r.residentLastName}`,
          packageType: r.packageType,
          totalHours: r.totalHours,
          isActive: r.isActive,
          status: r.status,
          wixPaymentId: r.wixPaymentId,
          createdAt: r.createdAt,
        }));
      }),

    create: protectedProcedure
      .input(z.object({
        residentId: z.number(),
        packageType: z.enum(["15h_8w", "30h_8w", "30h_4w", "180h_6m"]).optional(),
        packageTypeId: z.number().int().optional(), // ID d'un type de forfait dynamique
        startDate: z.date().optional(),
      }))
      .mutation(async ({ input }) => {
        return withUndo(input.residentId, "création d'un forfait", async () => {
        // Résoudre le type de forfait : dynamique (packageTypeId) ou statique (packageType)
        let totalHours: number;
        let resolvedPackageType: string;
        let resolvedEndDate: Date;
        const startDate = input.startDate || new Date();

        if (input.packageTypeId) {
          // Type dynamique depuis la base de données
          const dynType = await db.getPackageTypeById(input.packageTypeId);
          if (!dynType) throw new TRPCError({ code: 'NOT_FOUND', message: 'Type de forfait introuvable.' });
          totalHours = dynType.totalMinutes;
          resolvedPackageType = `custom_${dynType.id}`;
          resolvedEndDate = new Date(startDate);
          resolvedEndDate.setDate(resolvedEndDate.getDate() + dynType.durationWeeks * 7);
        } else if (input.packageType) {
          // Type statique (rétro-compatibilité)
          totalHours = getTotalHours(input.packageType);
          resolvedPackageType = input.packageType;
          resolvedEndDate = calculateEndDate(startDate, input.packageType);
        } else {
          throw new TRPCError({ code: 'BAD_REQUEST', message: 'Veuillez spécifier un type de forfait.' });
        }

        // Un forfait est encore valable : le nouveau forfait est mis en file d'attente
        // et démarrera automatiquement à la fin du forfait en cours (ou du dernier
        // forfait déjà en file), comme un paiement d'avance (db.activateNextQueuedPackage).
        const activePackage = await db.getActivePackageByResidentId(input.residentId);
        if (activePackage && (activePackage.totalHours - activePackage.usedHours) > 0) {
          const alreadyQueued = (await db.getPackagesByResidentId(input.residentId))
            .filter((p) => p.status === 'pending' && p.autoStart);
          const expectedStart = new Date(Math.max(
            new Date(activePackage.endDate).getTime(),
            ...alreadyQueued.map((p) => new Date(p.endDate).getTime())
          ));
          const durationMs = resolvedEndDate.getTime() - startDate.getTime();
          const queuedPackageId = await db.createPackage({
            residentId: input.residentId,
            packageType: resolvedPackageType,
            totalHours,
            usedHours: 0,
            deductedMinutes: 0,
            startDate: expectedStart,
            endDate: new Date(expectedStart.getTime() + durationMs),
            isActive: false,
            status: 'pending',
            autoStart: true,
            reminderSent: false,
            expirationEmailSent: false,
          } as any);
          return { success: true, queued: true, packageId: queuedPackageId, expectedStart };
        }


        // Bloquer la création si un pointage est en cours
        const openAttendance = await db.getOpenAttendance(input.residentId);
        if (openAttendance) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'Un pointage est en cours. Veuillez terminer le pointage avant de créer un nouveau forfait.',
          });
        }

        const newPackageId = await db.createPackage({
          residentId: input.residentId,
          packageType: resolvedPackageType,
          totalHours,
          usedHours: 0,
          deductedMinutes: 0,
          // La date choisie arrive à minuit UTC (1h ou 2h à Paris) : le forfait court
          // du début de ce jour jusqu'à la fin du jour affiché comme date de fin.
          startDate: input.startDate ? startOfParisDay(startDate) : startDate,
          endDate: input.startDate ? endOfParisDay(resolvedEndDate) : resolvedEndDate,
          isActive: true,
          reminderSent: false,
          expirationEmailSent: false,
        });

        // Les heures hors forfait en attente sont toujours reportées sur le nouveau
        // forfait. On recalcule d'abord (les pointages compris dans les dates du
        // forfait lui sont rattachés, sans compter comme hors forfait), puis on
        // reporte seulement ce qui reste : pas de double compte.
        if (newPackageId) {
          await db.fullRecalculateResident(input.residentId);
          const carry = (await db.getResidentById(input.residentId))?.outOfPackageMinutes ?? 0;
          if (carry > 0) {
            await db.updatePackage(newPackageId, { deductedMinutes: carry });
            await db.fullRecalculateResident(input.residentId);
          }
          // Forfait renouvelé : il garde son étagère, l'éventuelle tâche « étagère à vider » est close.
          const { closeShelfTask } = await import("./shelfService");
          await closeShelfTask(input.residentId);
        }

        return { success: true, queued: false, packageId: newPackageId, expectedStart: null as Date | null };
      });
      }),

    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        isActive: z.boolean().optional(),
        reminderSent: z.boolean().optional(),
        expirationEmailSent: z.boolean().optional(),
      }))
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updatePackage(id, data);
        return { success: true };
      }),

    activatePending: protectedProcedure
      .input(z.object({ packageId: z.number() }))
      .mutation(async ({ input }) => {
        return withUndo(await residentOfPackage(input.packageId), "activation d'un forfait en attente", async () => {
        const pkg = await db.getPackageById(input.packageId);
        if (!pkg) throw new TRPCError({ code: 'NOT_FOUND', message: 'Forfait introuvable.' });
        // Un seul forfait valable à la fois : un forfait en attente ne peut être
        // activé à la main que si le forfait en cours est terminé.
        const current = await db.getActivePackageByResidentId(pkg.residentId);
        if (current && current.id !== pkg.id && current.totalHours - current.usedHours > 0) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: "Un forfait est encore en cours : ce forfait en attente démarrera automatiquement à la fin de celui-ci.",
          });
        }
        // Calculer la date de début et de fin à partir d'aujourd'hui
        const startDate = new Date();
        let endDate: Date | null = null;
        // Si le forfait a un packageType dynamique, récupérer la durée
        if (pkg.packageType && pkg.packageType.startsWith('custom_')) {
          const typeId = parseInt(pkg.packageType.replace('custom_', ''));
          const dynType = await db.getPackageTypeById(typeId);
          if (dynType) {
            endDate = new Date(startDate);
            endDate.setDate(endDate.getDate() + dynType.durationWeeks * 7);
          }
        }
        await db.updatePackage(input.packageId, {
          isActive: true,
          status: 'active',
          startDate,
          ...(endDate ? { endDate } : {}),
        } as any);
        await db.fullRecalculateResident(pkg.residentId);
        // Forfait renouvelé : il garde son étagère, l'éventuelle tâche « étagère à vider » est close.
        const { closeShelfTask } = await import("./shelfService");
        await closeShelfTask(pkg.residentId);
        // Envoyer un email de confirmation au résident
        try {
          const resident = await db.getResidentById(pkg.residentId);
          if (resident?.email) {
            const pkgType = pkg.packageType?.startsWith('custom_')
              ? await db.getPackageTypeById(parseInt(pkg.packageType.replace('custom_', '')))
              : null;
            const label = pkgType?.label || pkg.packageType || 'Forfait';
            await emailService.sendPackageActivatedEmail(
              resident.email,
              resident.firstName,
              label,
              startDate,
              endDate,
              resident.id,
              pkg.id
            );
          }
        } catch (e) { /* non bloquant */ }
        return { success: true };
      });
      }),

    listAll: protectedProcedure.query(async () => {
      return await db.getAllPackages();
    }),

    getExpiringPackages: protectedProcedure.query(async () => {
      const allPackages = await db.getAllPackages();
      const settings = await db.getAtelierSettings();
      const reminderDays = settings?.reminderDaysBeforeExpiry ?? 7;
      const now = new Date();
      const reminderWindowEnd = new Date(now.getTime() + reminderDays * 24 * 60 * 60 * 1000);

      // Grouper tous les forfaits par résident et ne garder que le dernier (id le plus élevé)
      const latestPackageByResident = new Map<number, typeof allPackages[0]>();

      for (const pkg of allPackages) {
        const existing = latestPackageByResident.get(pkg.residentId);
        if (!existing || pkg.id > existing.id) {
          latestPackageByResident.set(pkg.residentId, pkg);
        }
      }

      // Filtrer pour ne garder que les derniers forfaits expirant dans la fenêtre de rappel configurée, sans rappel envoyé
      const expiringPackages = Array.from(latestPackageByResident.values()).filter(pkg => {
        if (!pkg.endDate) return false; // Ignorer les forfaits en attente
        const endDate = new Date(pkg.endDate);
        return endDate >= now && endDate <= reminderWindowEnd && !pkg.reminderSent;
      });

      // Fetch resident info for each package and filter out packages with missing residents
      const packagesWithResidents = await Promise.all(
        expiringPackages.map(async (pkg) => {
          const resident = await db.getResidentById(pkg.residentId);
          if (!resident) return null; // Exclure les forfaits sans résident
          return {
            ...pkg,
            residentFirstName: resident.firstName,
            residentLastName: resident.lastName,
          };
        })
      );

      // Filter out null values (packages without residents)
      const validPackages = packagesWithResidents.filter((pkg): pkg is NonNullable<typeof pkg> => pkg !== null);

      // Trier par prénom par ordre alphabétique
      return validPackages.sort((a, b) => 
        (a.residentFirstName || '').localeCompare(b.residentFirstName || '', 'fr', { sensitivity: 'base' })
      );
    }),

    getExpiredPackages: protectedProcedure.query(async () => {
      const allPackages = await db.getAllPackages();
      const now = new Date();

      // Grouper tous les forfaits par résident et ne garder que le dernier (id le plus élevé)
      const latestPackageByResident = new Map<number, typeof allPackages[0]>();
      
      for (const pkg of allPackages) {
        const existing = latestPackageByResident.get(pkg.residentId);
        if (!existing || pkg.id > existing.id) {
          latestPackageByResident.set(pkg.residentId, pkg);
        }
      }

      // Filtrer pour ne garder que les derniers forfaits expirés sans e-mail
      const expiredPackages = Array.from(latestPackageByResident.values()).filter(pkg => {
        if (!pkg.endDate) return false; // Ignorer les forfaits en attente
        const endDate = new Date(pkg.endDate);
        const hasExpired = endDate < now || pkg.usedHours >= pkg.totalHours;
        return hasExpired && !pkg.expirationEmailSent;
      });

      // Fetch resident info for each package and filter out packages with missing residents
      const packagesWithResidents = await Promise.all(
        expiredPackages.map(async (pkg) => {
          const resident = await db.getResidentById(pkg.residentId);
          if (!resident) return null; // Exclure les forfaits sans résident
          return {
            ...pkg,
            residentFirstName: resident.firstName,
            residentLastName: resident.lastName,
          };
        })
      );

      // Filter out null values (packages without residents)
      const validPackages = packagesWithResidents.filter((pkg): pkg is NonNullable<typeof pkg> => pkg !== null);

      // Trier par prénom par ordre alphabétique
      return validPackages.sort((a, b) => 
        (a.residentFirstName || '').localeCompare(b.residentFirstName || '', 'fr', { sensitivity: 'base' })
      );
    }),

    addHours: protectedProcedure
      .input(z.object({
        packageId: z.number(),
        hours: z.number().min(0),
        minutes: z.number().min(0).max(59),
        note: z.string().optional(),
      }))
      .mutation(async ({ input }) => {
        return withUndo(await residentOfPackage(input.packageId), `ajout de ${input.hours}h${String(input.minutes).padStart(2, "0")}`, async () => {
        const pkg = await db.getPackageById(input.packageId);
        if (!pkg) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Forfait non trouvé" });
        }
        await assertPackageNotLocked(pkg);

        const additionalMinutes = input.hours * 60 + input.minutes;
        if (additionalMinutes <= 0) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Le nombre de minutes doit être supérieur à 0" });
        }

        // Le total du forfait reste fixe (celui de son type). Un ajout diminue
        // les heures utilisées d'autant (donc augmente les heures restantes) ;
        // fullRecalculateResident applique cet ajustement à chaque recalcul.
        const now = new Date();
        await db.createAttendance({
          residentId: pkg.residentId,
          packageId: input.packageId,
          checkInTime: now,
          checkOutTime: now,
          durationMinutes: additionalMinutes,
          attendanceType: 'adjustment_add',
          note: input.note || `Ajout de ${input.hours}h${input.minutes > 0 ? input.minutes + 'min' : ''} par l'atelier`,
        });

        // Recalculer les heures utilisées et hors forfait
        await db.recalculatePackageHours(input.packageId);

        return { success: true, addedMinutes: additionalMinutes };
      });
      }),

    extendDate: protectedProcedure
      .input(z.object({
        packageId: z.number(),
        days: z.number().min(1),
      }))
      .mutation(async ({ input }) => {
        return withUndo(await residentOfPackage(input.packageId), `prolongation de ${input.days} jour${input.days > 1 ? "s" : ""}`, async () => {
        const pkg = await db.getPackageById(input.packageId);
        if (!pkg) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Forfait non trouvé" });
        }
        await assertPackageNotLocked(pkg);
        if (!pkg.endDate) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Impossible de modifier la date d'un forfait en attente" });
        }

        const currentEndDate = new Date(pkg.endDate);
        const newEndDate = new Date(currentEndDate);
        newEndDate.setDate(newEndDate.getDate() + input.days);

        await db.updatePackage(input.packageId, {
          endDate: newEndDate,
        });

        // Resynchroniser isActive après changement de date
        await db.fullRecalculateResident(pkg.residentId);

        return { success: true, newEndDate };
      });
      }),

    subtractHours: protectedProcedure
      .input(z.object({
        packageId: z.number(),
        hours: z.number().min(0),
        minutes: z.number().min(0).max(59),
        note: z.string().optional(),
      }))
      .mutation(async ({ input }) => {
        return withUndo(await residentOfPackage(input.packageId), `retrait de ${input.hours}h${String(input.minutes).padStart(2, "0")}`, async () => {
        const pkg = await db.getPackageById(input.packageId);
        if (!pkg) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Forfait non trouvé" });
        }
        await assertPackageNotLocked(pkg);

        const subtractMinutes = input.hours * 60 + input.minutes;
        if (subtractMinutes <= 0) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Le nombre de minutes doit être supérieur à 0" });
        }

        const remainingMinutes = pkg.totalHours - pkg.usedHours;
        if (subtractMinutes > remainingMinutes) {
          const remH = Math.floor(Math.max(0, remainingMinutes) / 60);
          const remM = Math.max(0, remainingMinutes) % 60;
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `Impossible de retirer plus que les heures restantes (${remH}h${remM.toString().padStart(2, "0")}).`,
          });
        }

        // Le total du forfait reste fixe (celui de son type). Un retrait
        // augmente les heures utilisées d'autant (donc diminue les heures
        // restantes) ; fullRecalculateResident applique cet ajustement à
        // chaque recalcul.

        // Créer un pointage d'ajustement visible dans l'historique
        const now = new Date();
        await db.createAttendance({
          residentId: pkg.residentId,
          packageId: input.packageId,
          checkInTime: now,
          checkOutTime: now,
          durationMinutes: subtractMinutes,
          attendanceType: 'adjustment_subtract',
          note: input.note || `Retrait de ${input.hours}h${input.minutes > 0 ? input.minutes + 'min' : ''} par l'atelier`,
        });

        // Recalculer les heures utilisées et hors forfait
        await db.recalculatePackageHours(input.packageId);

        return { success: true, subtractedMinutes: subtractMinutes };
      });
      }),

    subtractDays: protectedProcedure
      .input(z.object({
        packageId: z.number(),
        days: z.number().min(1),
      }))
      .mutation(async ({ input }) => {
        return withUndo(await residentOfPackage(input.packageId), `retrait de ${input.days} jour${input.days > 1 ? "s" : ""}`, async () => {
        const pkg = await db.getPackageById(input.packageId);
        if (!pkg) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Forfait non trouvé" });
        }
        await assertPackageNotLocked(pkg);
        if (!pkg.endDate || !pkg.startDate) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Impossible de modifier la date d'un forfait en attente" });
        }

        const currentEndDate = new Date(pkg.endDate);
        const newEndDate = new Date(currentEndDate);
        newEndDate.setDate(newEndDate.getDate() - input.days);

        // Ne pas permettre une date d'expiration dans le passé avant la date de début
        const startDate = new Date(pkg.startDate);
        if (newEndDate < startDate) {
          throw new TRPCError({ 
            code: "BAD_REQUEST", 
            message: "La date d'expiration ne peut pas être antérieure à la date de début" 
          });
        }

        await db.updatePackage(input.packageId, {
          endDate: newEndDate,
        });

        // Resynchroniser isActive après changement de date
        await db.fullRecalculateResident(pkg.residentId);

        return { success: true, newEndDate };
      });
      }),

    updateStartDate: protectedProcedure
      .input(z.object({
        packageId: z.number(),
        startDate: z.date(),
      }))
      .mutation(async ({ input }) => {
        return withUndo(await residentOfPackage(input.packageId), "changement de la date de début", async () => {
        const pkg = await db.getPackageById(input.packageId);
        if (!pkg) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Forfait non trouvé" });
        }
        await assertPackageNotLocked(pkg);
        // La date de fin suit la date de début : la durée du forfait en jours (jours
        // ajoutés ou retirés à la main compris) est conservée. Début à 00:00 et fin
        // à 23:59 à Paris (la date choisie arrive à minuit UTC).
        const startDate = startOfParisDay(input.startDate);
        const durationDays = parisDaysBetween(pkg.startDate, pkg.endDate);
        const endDate = endOfParisDay(
          parisDateTimeToDate(addDaysToDateString(getParisDateString(startDate), durationDays), 12, 0)
        );

        await db.updatePackage(input.packageId, { startDate, endDate });

        // Réattribue les pointages selon la nouvelle plage de validité du forfait.
        await db.fullRecalculateResident(pkg.residentId);

        return { success: true };
      });
      }),

    delete: protectedProcedure
      .input(z.object({
        id: z.number(),
      }))
      .mutation(async ({ input }) => {
        return withUndo(await residentOfPackage(input.id), "suppression d'un forfait", async () => {
        const pkg = await db.getPackageById(input.id);
        if (!pkg) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Forfait non trouvé" });
        }

        const residentId = pkg.residentId;

        // Remettre les pointages normaux à packageId = null (orphelins), supprimer les ajustements
        await db.deleteAttendancesByPackageId(input.id);

        // Supprimer le forfait
        await db.deletePackage(input.id);

        // Recalcul complet du résident (moteur unique « par date ») : réattribue
        // les pointages devenus orphelins au forfait valable à leur date et
        // recalcule le cumul hors-forfait en attente.
        await db.fullRecalculateResident(residentId);

        return { success: true };
      });
      }),

  }),

  attendances: router({
    // Version avec logs de débogage - 2026-01-27 17:28
    getByResidentId: protectedProcedure
      .input(z.object({ residentId: z.number() }))
      .query(async ({ input }) => {
        return await db.getAttendancesByResidentId(input.residentId);
      }),

    listAll: protectedProcedure.query(async () => {
      const allAttendances = await db.getAllAttendances();
      // Le badge reflète le solde encore dû par résident, pas le total brut
      // historique (voir packages.getByResidentId).
      const pendingByResident = await db.getAllOutOfPackageHours();
      const outOfPackageIds = db.computeOutOfPackageAttendanceIds(allAttendances, pendingByResident);
      return allAttendances.map(att => ({ ...att, isOutOfPackage: outOfPackageIds.has(att.id) }));
    }),

    // Tablette de pointage (connectée en admin) : un pointage avec son heure réelle
    // et son identifiant (voir server/kioskEvents.ts).
    recordKioskEvent: kioskProcedure
      .input(z.object({
        eventId: z.string().min(8).max(64),
        residentId: z.number().int(),
        action: z.enum(["checkin", "checkout"]),
        occurredAt: z.string().datetime({ offset: true }),
      }))
      .mutation(async ({ input }) => {
        const { recordKioskEvent, KioskEventRejected, KioskEventInProgress } = await import("./kioskEvents");
        try {
          return await recordKioskEvent({ ...input, occurredAt: new Date(input.occurredAt) });
        } catch (err) {
          if (err instanceof KioskEventRejected) throw new TRPCError({ code: err.code, message: err.message });
          // La tablette garde le pointage et le renverra : TIMEOUT = « réessayer plus tard ».
          if (err instanceof KioskEventInProgress) throw new TRPCError({ code: "TIMEOUT", message: err.message });
          console.error(`[Pointage] Erreur inattendue (pointage ${input.eventId}, résident ${input.residentId}, ${input.action}) :`, err);
          throw err;
        }
      }),

    kioskState: kioskProcedure.query(async () => {
      const { getKioskState } = await import("./kioskEvents");
      return await getKioskState();
    }),

    update: protectedProcedure
      .input(z.object({
        id: z.number(),
        checkInTime: z.string(),
        checkOutTime: z.string().nullable(),
      }))
      .mutation(async ({ input }) => {
        return withUndo(await residentOfAttendance(input.id), "modification d'un pointage", async () => {
        const attendance = await db.getAttendanceById(input.id);
        if (!attendance) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Pointage non trouvé" });
        }
        await assertAttendanceNotLocked(attendance, "modifié");

        const checkInTime = new Date(input.checkInTime);
        const checkOutTime = input.checkOutTime ? new Date(input.checkOutTime) : null;
        
        // Validation : l'heure de départ doit être postérieure à l'heure d'arrivée
        if (checkOutTime && checkOutTime <= checkInTime) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "L'heure de départ doit être postérieure à l'heure d'arrivée"
          });
        }

        // Validation : pas de chevauchement avec un autre pointage du même résident
        if (checkOutTime && await db.hasOverlappingAttendance(attendance.residentId, checkInTime, checkOutTime, input.id)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Cette plage horaire chevauche un autre pointage déjà enregistré.",
          });
        }

        let durationMinutes = attendance.durationMinutes;
        if (checkOutTime) {
          durationMinutes = Math.floor((checkOutTime.getTime() - checkInTime.getTime()) / (1000 * 60));
        }

        await db.updateAttendance(input.id, {
          checkInTime,
          checkOutTime,
          durationMinutes,
        });

        // Si une heure de sortie vient d'être ajoutée, réinitialiser le flag hasMissedCheckout
        // si ce pointage est celui qui avait déclenché l'alerte
        if (checkOutTime) {
          const resident = await db.getResidentById(attendance.residentId);
          if (resident && resident.hasMissedCheckout && resident.missedCheckoutAttendanceId === input.id) {
            await db.updateResident(attendance.residentId, {
              hasMissedCheckout: false,
              missedCheckoutAttendanceId: null,
            });
          }
        }

        // Recalcul complet depuis la base
        if (attendance.packageId) {
          const recalc = await db.recalculatePackageHours(attendance.packageId);
          // Avertissement si le total dépasse le forfait
          if (recalc.outOfPackageMinutes > 0) {
            const pkg = await db.getPackageById(attendance.packageId);
            return { success: true, warning: overflowWarning(pkg?.totalHours ?? 0, recalc.outOfPackageMinutes) };
          }
        } else {
          // Pointage orphelin : recalculer les heures hors forfait
          await db.recalculateOutOfPackageHours(attendance.residentId);
          // Et aussi recalculer le forfait actif pour rattacher les orphelins si possible
          const activePackage = await db.getActivePackageByResidentId(attendance.residentId);
          if (activePackage) {
            await db.recalculatePackageHours(activePackage.id);
          }
        }

        return { success: true };
      });
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        return withUndo(await residentOfAttendance(input.id), "suppression d'un pointage", async () => {
        const attendance = await db.getAttendanceById(input.id);
        if (!attendance) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Pointage non trouvé" });
        }

        const residentId = attendance.residentId;
        const packageId = attendance.packageId;

        await assertAttendanceNotLocked(attendance, "supprimé");

        // totalHours du forfait reste fixe (voir packages.addHours/subtractHours) :
        // supprimer un pointage d'ajustement n'a rien à corriger dessus, le
        // recalcul ci-dessous relit les ajustements restants pour usedHours.
        await db.deleteAttendance(input.id);
        
        // Recalcul complet depuis la base après suppression
        if (packageId) {
          await db.recalculatePackageHours(packageId);
        } else {
          // Pointage orphelin supprimé : recalculer les heures hors forfait
          await db.recalculateOutOfPackageHours(residentId);
          // Et recalculer le forfait actif pour ré-absorber les orphelins restants
          const activePackage = await db.getActivePackageByResidentId(residentId);
          if (activePackage) {
            await db.recalculatePackageHours(activePackage.id);
          }
        }
        
        return { success: true };
      });
      }),

    deleteAllByResident: protectedProcedure
      .input(z.object({ residentId: z.number() }))
      .mutation(async ({ input }) => {
        return withUndo(input.residentId, "effacement de tous les pointages", async () => {
        const resident = await db.getResidentById(input.residentId);
        if (!resident) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Résident non trouvé" });
        }

        // Même règle que la suppression d'un pointage : rien qui appartienne à un forfait terminé.
        const pkgs = await db.getPackagesByResidentId(input.residentId);
        const all = await db.getAttendancesByResidentId(input.residentId);
        if (all.some((a) => isAttendanceLocked(a, pkgs))) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "Des pointages appartiennent à des forfaits terminés : ils ne peuvent pas être supprimés.",
          });
        }

        await db.deleteAllAttendancesByResidentId(input.residentId);

        // Plus aucun pointage : réinitialiser l'alerte de pointage oublié.
        await db.updateResident(input.residentId, {
          hasMissedCheckout: false,
          missedCheckoutAttendanceId: null,
        });

        // Recalcul complet : remet usedHours/isActive à jour pour tous les forfaits.
        await db.fullRecalculateResident(input.residentId);

        return { success: true };
      });
      }),

    create: protectedProcedure
      .input(z.object({
        residentId: z.number(),
        checkInTime: z.string(),
        checkOutTime: z.string().nullable(),
      }))
      .mutation(async ({ input }) => {
        return withUndo(input.residentId, "ajout d'un pointage", async () => {
        const resident = await db.getResidentById(input.residentId);
        if (!resident) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Résident non trouvé" });
        }

        const checkInTime = new Date(input.checkInTime);
        const checkOutTime = input.checkOutTime ? new Date(input.checkOutTime) : null;
        
        // Validation : l'heure de départ doit être postérieure à l'heure d'arrivée
        if (checkOutTime && checkOutTime <= checkInTime) {
          throw new TRPCError({ 
            code: "BAD_REQUEST", 
            message: "L'heure de départ doit être postérieure à l'heure d'arrivée" 
          });
        }
        
        // Récupérer le forfait actif pour validation
        const activePackage = await db.getActivePackageByResidentId(input.residentId);
        
        // Validation : le pointage ne peut pas être avant le début du forfait actif
        if (activePackage && activePackage.startDate) {
          const packageStartDate = new Date(activePackage.startDate);
          if (checkInTime < packageStartDate) {
            throw new TRPCError({ 
              code: "BAD_REQUEST", 
              message: `Le pointage ne peut pas être avant le début du forfait (${packageStartDate.toLocaleDateString('fr-FR')})` 
            });
          }
        }
        
        let durationMinutes = null;
        if (checkOutTime) {
          durationMinutes = Math.floor((checkOutTime.getTime() - checkInTime.getTime()) / (1000 * 60));
        }
        
        // Créer le pointage
        const attendanceData: any = {
          residentId: input.residentId,
          checkInTime,
          checkOutTime,
          durationMinutes,
        };
        
        // Ajouter packageId seulement s'il existe
        if (activePackage) {
          attendanceData.packageId = activePackage.id;
        }
        
        const attendanceId = await db.createAttendance(attendanceData);

        // Recalcul complet depuis la base
        if (activePackage && durationMinutes) {
          const recalc = await db.recalculatePackageHours(activePackage.id);
          // Avertissement si le total dépasse le forfait
          if (recalc.outOfPackageMinutes > 0) {
            return { success: true, attendanceId, warning: overflowWarning(activePackage.totalHours, recalc.outOfPackageMinutes) };
          }
        } else if (!activePackage) {
          // Pas de forfait actif, recalcul hors forfait uniquement
          await db.recalculateOutOfPackageHours(input.residentId);
        }

        return { success: true, attendanceId };
      });
      }),
  }),

  emailLogs: router({
    getByResidentId: protectedProcedure
      .input(z.object({ residentId: z.number() }))
      .query(async ({ input }) => {
        return await db.getEmailLogsByResidentId(input.residentId);
      }),
  }),
  emailTemplates: router({
    getAll: protectedProcedure
      .query(async () => {
        return await db.getAllEmailTemplates();
      }),
    upsert: protectedProcedure
      .input(z.object({
        templateType: z.enum(["reminder", "expiration", "session_summary"]),
        subject: z.string(),
        body: z.string(),
      }))
      .mutation(async ({ input }) => {
        await db.upsertEmailTemplate(input);
        return { success: true };
      }),
  }),

  notes: router({
    getByResidentId: protectedProcedure
      .input(z.object({ residentId: z.number() }))
      .query(async ({ input }) => {
        return await db.getNotesByResidentId(input.residentId);
      }),

    create: protectedProcedure
      .input(z.object({
        residentId: z.number().positive(),
        content: z.string().min(1).max(5000),
        createdBy: z.string().min(1).max(255),
      }))
      .mutation(async ({ input }) => {
        await db.createNote(input);
        return { success: true };
      }),

    update: protectedProcedure
      .input(z.object({
        id: z.number().positive(),
        content: z.string().min(1).max(5000),
      }))
      .mutation(async ({ input }) => {
        await db.updateNote(input.id, input.content);
        return { success: true };
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number() }))
      .mutation(async ({ input }) => {
        await db.deleteNote(input.id);
        return { success: true };
      }),
  }),

  undo: router({
    // Dernière action annulable sur la page de gestion des forfaits du résident.
    getLast: protectedProcedure
      .input(z.object({ residentId: z.number() }))
      .query(async ({ input }) => {
        const { getLastUndoAction } = await import("./undoService");
        return await getLastUndoAction(input.residentId);
      }),

    undoLast: protectedProcedure
      .input(z.object({ residentId: z.number() }))
      .mutation(async ({ input }) => {
        const { undoLastAction, UndoConflictError } = await import("./undoService");
        try {
          return await undoLastAction(input.residentId);
        } catch (err) {
          if (err instanceof UndoConflictError) {
            throw new TRPCError({ code: "CONFLICT", message: err.message });
          }
          throw err;
        }
      }),
  }),

  atelierSettings: router({
    // Compte de la tablette (pointage et « Mon espace » seulement).
    getTabletAccount: protectedProcedure.query(async () => {
      const tablet = await db.getTabletUser();
      return tablet ? { email: tablet.email, lastSignedIn: tablet.lastSignedIn } : null;
    }),
    setTabletAccount: protectedProcedure
      .input(z.object({ email: z.string().email().max(320), password: z.string().min(8).max(200) }))
      .mutation(async ({ input }) => {
        const email = input.email.trim().toLowerCase();
        const sameEmail = await db.getUserByEmail(email);
        const tablet = await db.getTabletUser();
        if (sameEmail && sameEmail.id !== tablet?.id) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Cette adresse est déjà celle d'un autre compte : choisis une adresse réservée à la tablette." });
        }
        await db.saveTabletUser(email, await bcrypt.hash(input.password, 10));
        return { success: true };
      }),

    // Connexion Wix pour les liens de paiement automatiques (lecture seule).
    getPaymentLinksStatus: protectedProcedure.query(async () => {
      const { checkWixPaymentLinksConnection } = await import("./wixPaymentLinkService");
      return await checkWixPaymentLinksConnection();
    }),

    // Connexion à l'API TickTick (jeton TICKTICK_API_TOKEN) : absent / ok / refused.
    ticktickStatus: protectedProcedure.query(async () => {
      const { checkTickTickConnection } = await import("./ticktickApi");
      return { status: await checkTickTickConnection() };
    }),

    // Lance le contrôle d'incohérences à la demande (sans envoyer d'e-mail) pour vérifier sans attendre la nuit.
    runIntegrityCheck: protectedProcedure.mutation(async () => {
      const { runIntegrityCheck } = await import("./integrityCheck");
      return { anomalies: await runIntegrityCheck(), checkedAt: new Date() };
    }),

    get: protectedProcedure
      .query(async () => {
        const settings = await db.getAtelierSettings();
        return settings ?? { id: 0, totalShelves: 0, reminderDaysBeforeExpiry: 7, guideEmailEnabled: true, paymentLinks: null as string | null, wixAutoActivatePackage: true, reminderSendHour: 9, missedCheckoutCutoffHour: 22, autoPaymentLinksEnabled: true, paymentLinkValidityDays: 15, paymentLinkPackageTypeIds: null as string | null, ticktickEmail: null as string | null, updatedAt: new Date() };
      }),

    // Retourne les numéros d'étagères disponibles (non occupées par un résident actif)
    getAvailableShelves: protectedProcedure
      .input(z.object({ excludeResidentId: z.number().int().optional() }))
      .query(async ({ input }) => {
        const settings = await db.getAtelierSettings();
        const total = settings?.totalShelves ?? 0;
        if (total === 0) return { total: 0, available: [], occupied: [] };

        // Récupérer tous les résidents actifs avec un numéro d'étagère
        const allResidents = await db.getAllResidents();
        const occupiedShelves = new Set<number>();
        allResidents
          .filter(r => r.isActive && r.shelfNumber && r.id !== (input.excludeResidentId ?? -1))
          .forEach(r => {
            const n = parseInt(r.shelfNumber as string, 10);
            if (!isNaN(n) && n >= 1 && n <= total) occupiedShelves.add(n);
          });

        const available: number[] = [];
        for (let i = 1; i <= total; i++) {
          if (!occupiedShelves.has(i)) available.push(i);
        }

        return {
          total,
          available,
          occupied: Array.from(occupiedShelves).sort((a, b) => a - b),
        };
      }),

    update: protectedProcedure
      .input(z.object({
        totalShelves: z.number().int().min(0).max(500).optional(),
        reminderDaysBeforeExpiry: z.number().int().min(1).max(30).optional(),
        guideEmailEnabled: z.boolean().optional(),
        paymentLinks: z.string().nullable().optional(), // JSON string
        wixAutoActivatePackage: z.boolean().optional(),
        reminderSendHour: z.number().int().min(0).max(23).optional(),
        missedCheckoutCutoffHour: z.number().int().min(0).max(23).optional(),
        autoPaymentLinksEnabled: z.boolean().optional(),
        paymentLinkValidityDays: z.number().int().min(1).max(90).optional(),
        paymentLinkPackageTypeIds: z.array(z.number().int()).nullable().optional(), // null = tous les forfaits en vente
        ticktickEmail: z.string().trim().email().max(320).nullable().optional(), // null = pas de copie vers TickTick
      }))
      .mutation(async ({ input }) => {
        const { paymentLinkPackageTypeIds, ...rest } = input;
        await db.updateAtelierSettings({
          ...rest,
          ...(paymentLinkPackageTypeIds !== undefined
            ? { paymentLinkPackageTypeIds: paymentLinkPackageTypeIds === null ? null : JSON.stringify(paymentLinkPackageTypeIds) }
            : {}),
        });
        return { success: true };
      }),
  }),
   export: router({
    generateExcel: protectedProcedure
      .mutation(async ({ ctx }) => {
        const { generateExcelExport } = await import("./exportService");
        const buffer = await generateExcelExport();
        
        // Convertir le buffer en base64 pour le transférer via tRPC
        const base64 = buffer.toString("base64");
        
        return {
          success: true,
          data: base64,
          filename: `export_${getParisDateString(new Date())}.xlsx`,
        };
      }),
  }),

  actionTokens: router({
    validateFixCheckout: publicProcedure
      .input(z.object({ token: z.string() }))
      .query(async ({ input }) => {
        const tokenData = await validateToken(input.token);
        if (!tokenData || tokenData.actionType !== 'fix_checkout' || !tokenData.attendanceId) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Lien invalide ou expiré' });
        }
        const database = await db.getDb();
        if (!database) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR' });
        const attendance = await database.select().from(attendances).where(eq(attendances.id, tokenData.attendanceId)).limit(1);
        if (!attendance.length) throw new TRPCError({ code: 'NOT_FOUND', message: 'Pointage introuvable' });
        const resident = await db.getResidentById(tokenData.residentId);
        return {
          residentFirstName: resident?.firstName || '',
          checkInTime: attendance[0].checkInTime,
          currentCheckOutTime: attendance[0].checkOutTime,
          // Affichage en heure de Paris, indépendant du fuseau du navigateur.
          checkInDateDisplay: formatParisDate(attendance[0].checkInTime),
          checkInTimeDisplay: formatParisTime(attendance[0].checkInTime),
          currentCheckOutTimeDisplay: attendance[0].checkOutTime
            ? formatParisTime(attendance[0].checkOutTime)
            : null,
        };
      }),
    applyFixCheckout: publicProcedure
      .input(z.object({
        token: z.string(),
        // Heure seule (HH:mm) : la date reste celle de l'arrivée.
        time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Heure invalide"),
      }))
      .mutation(async ({ input }) => {
        const tokenData = await validateToken(input.token);
        if (!tokenData || tokenData.actionType !== 'fix_checkout' || !tokenData.attendanceId) {
          throw new TRPCError({ code: 'NOT_FOUND', message: 'Lien invalide ou expiré' });
        }
        const database = await db.getDb();
        if (!database) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR' });
        const attendance = await database.select().from(attendances).where(eq(attendances.id, tokenData.attendanceId)).limit(1);
        if (!attendance.length) throw new TRPCError({ code: 'NOT_FOUND', message: 'Pointage introuvable' });
        const checkInTime = new Date(attendance[0].checkInTime);
        const [hour, minute] = input.time.split(':').map(Number);
        const checkOutTime = parisDateTimeToDate(getParisDateString(checkInTime), hour, minute);
        if (checkOutTime <= checkInTime) {
          throw new TRPCError({ code: 'BAD_REQUEST', message: "L'heure de sortie doit être après l'heure d'arrivée" });
        }
        const durationMinutes = Math.floor((checkOutTime.getTime() - checkInTime.getTime()) / (1000 * 60));
        await database.update(attendances).set({ checkOutTime, durationMinutes }).where(eq(attendances.id, tokenData.attendanceId));
        await markTokenUsed(tokenData.id);
        // Recalculer le forfait
        await db.fullRecalculateResident(tokenData.residentId);
        // Réinitialiser le flag hasMissedCheckout
        const resident = await db.getResidentById(tokenData.residentId);
        if (resident?.hasMissedCheckout && resident.missedCheckoutAttendanceId === tokenData.attendanceId) {
          const resDb = await db.getDb();
          const { residents: residentsTable } = await import('../drizzle/schema');
          if (resDb) await resDb.update(residentsTable).set({ hasMissedCheckout: false, missedCheckoutAttendanceId: null }).where(eq(residentsTable.id, tokenData.residentId));
        }
        return { success: true };
      }),
  }),

  packageTypes: router({
    getAll: protectedProcedure.query(async () => {
      return await db.getAllPackageTypes();
    }),

    getActive: publicProcedure.query(async () => {
      return await db.getActivePackageTypes();
    }),

    create: protectedProcedure
      .input(z.object({
        label: z.string().min(1).max(100),
        totalMinutes: z.number().int().min(60), // minimum 1h
        durationWeeks: z.number().int().min(1),
        price: z.number().int().min(0),
        isActive: z.boolean().default(true),
        sortOrder: z.number().int().default(0),
      }))
      .mutation(async ({ input }) => {
        const id = await db.createPackageType(input);
        return { success: true, id };
      }),

    update: protectedProcedure
      .input(z.object({
        id: z.number().int(),
        label: z.string().min(1).max(100).optional(),
        totalMinutes: z.number().int().min(60).optional(),
        durationWeeks: z.number().int().min(1).optional(),
        price: z.number().int().min(0).optional(),
        isActive: z.boolean().optional(),
        sortOrder: z.number().int().optional(),
      }))
      .mutation(async ({ input }) => {
        const { id, ...data } = input;
        await db.updatePackageType(id, data);
        return { success: true };
      }),

    delete: protectedProcedure
      .input(z.object({ id: z.number().int() }))
      .mutation(async ({ input }) => {
        await db.deletePackageType(input.id);
        return { success: true };
      }),
  }),
});
export type AppRouter = typeof appRouter;
