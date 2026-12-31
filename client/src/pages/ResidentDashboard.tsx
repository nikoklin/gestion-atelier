import { useEffect, useState, useRef } from "react";
import { useLocation } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Clock, Package, Calendar, PlusCircle, ArrowLeft, CreditCard } from "lucide-react";
import { APP_TITLE, APP_LOGO } from "@/const";
import { toast } from "sonner";
import { usePackageLabel } from "@/hooks/usePackageLabel";
import { FROM_KIOSK_KEY } from "@/lib/kioskQueue";

const KIOSK_IDLE_MS = 5000;

export default function ResidentDashboard() {
  const [, setLocation] = useLocation();
  const { getPackageLabel } = usePackageLabel();
  const [sessionDialogOpen, setSessionDialogOpen] = useState(false);
  const [sessionCheckInH, setSessionCheckInH] = useState("");
  const [sessionCheckInM, setSessionCheckInM] = useState("00");
  const [sessionCheckOutH, setSessionCheckOutH] = useState("");
  const [sessionCheckOutM, setSessionCheckOutM] = useState("00");
  const [sessionError, setSessionError] = useState("");

  // Le serveur identifie le résident par sa session (lien reçu par e-mail). L'identifiant
  // mémorisé ne sert qu'à la tablette de l'atelier (connectée en admin, bouton « Mon espace »).
  const [residentId] = useState<number>(() => {
    try { return parseInt(localStorage.getItem("residentId") || "0"); } catch { return 0; }
  });

  // Anciens liens « ?id= » des e-mails déjà envoyés : l'identifiant n'ouvre plus rien seul.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).get("id")) {
      window.history.replaceState({}, '', '/resident/dashboard');
    }
  }, []);
  
  const utils = trpc.useUtils();

  // Ouvert depuis la tablette de pointage : bouton de retour, et retour automatique
  // après 5 s sans action (en pause pendant la saisie d'une séance oubliée).
  const [fromKiosk] = useState(() => {
    try { return sessionStorage.getItem(FROM_KIOSK_KEY) === "1"; } catch { return false; }
  });
  const backToKiosk = () => {
    try { sessionStorage.removeItem(FROM_KIOSK_KEY); } catch { /* navigation privée */ }
    setLocation("/checkin");
  };
  useEffect(() => {
    if (!fromKiosk || sessionDialogOpen) return;
    let timer = setTimeout(backToKiosk, KIOSK_IDLE_MS);
    const restart = () => {
      clearTimeout(timer);
      timer = setTimeout(backToKiosk, KIOSK_IDLE_MS);
    };
    const events = ["pointerdown", "keydown", "touchstart", "wheel", "scroll"] as const;
    events.forEach((e) => window.addEventListener(e, restart, { passive: true, capture: true }));
    return () => {
      clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, restart, { capture: true }));
    };
  }, [fromKiosk, sessionDialogOpen]);

  const createSessionMutation = trpc.residentAuth.createManualSession.useMutation({
    onSuccess: (result) => {
      const h = Math.floor(result.durationMinutes / 60);
      const m = result.durationMinutes % 60;
      toast.success(`Session enregistrée : ${h > 0 ? h + 'h' : ''}${m > 0 ? m + 'min' : ''}`);
      setSessionDialogOpen(false);
      setSessionCheckInH("");
      setSessionCheckInM("00");
      setSessionCheckOutH("");
      setSessionCheckOutM("00");
      setSessionError("");
      utils.residentAuth.getInfo.invalidate();
    },
    onError: (err) => {
      setSessionError(err.message);
    },
  });

  const HOURS = Array.from({ length: 14 }, (_, i) => String(i + 8).padStart(2, '0')); // 08 à 21
  const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0')); // par tranches de 5 min

  const handleCreateSession = () => {
    setSessionError("");
    if (!sessionCheckInH || !sessionCheckOutH) {
      setSessionError("Veuillez sélectionner l'heure d'arrivée et l'heure de départ.");
      return;
    }
    const checkInVal = `${sessionCheckInH}:${sessionCheckInM}`;
    const checkOutVal = `${sessionCheckOutH}:${sessionCheckOutM}`;
    if (checkInVal >= checkOutVal) {
      setSessionError("L'heure de départ doit être après l'heure d'arrivée.");
      return;
    }
    // Utiliser la date locale (pas UTC) pour éviter le décalage de fuseau horaire
    const now = new Date();
    const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    // Construire des objets Date locaux et les envoyer en ISO avec offset
    const checkInDate = new Date(`${localDate}T${checkInVal}:00`);
    const checkOutDate = new Date(`${localDate}T${checkOutVal}:00`);
    createSessionMutation.mutate({
      ...(residentId > 0 ? { residentId } : {}),
      checkInTime: checkInDate.toISOString(),
      checkOutTime: checkOutDate.toISOString(),
    });
  };

  const preparePaymentLinksMutation = trpc.residentAuth.preparePaymentLinks.useMutation({
    onError: (err) => toast.error(err.message),
  });
  const paymentLinks = preparePaymentLinksMutation.data;

  const { data, isLoading, error } = trpc.residentAuth.getInfo.useQuery(
    residentId > 0 ? { residentId } : undefined,
    { retry: false }
  );

  // Pas de session (ni tablette connectée) : page de demande du lien.
  useEffect(() => {
    if (error?.data?.code === "UNAUTHORIZED") setLocation("/resident/login");
  }, [error]);

  const logoutMutation = trpc.residentAuth.logout.useMutation({
    onSettled: () => {
      try { localStorage.removeItem("residentId"); } catch { /* navigation privée */ }
      utils.residentAuth.getInfo.reset();
      setLocation("/resident/login");
    },
  });

  const formatDate = (date: Date | string) => {
    return new Date(date).toLocaleDateString("fr-FR", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
  };

  const formatDuration = (minutes: number | null) => {
    if (!minutes) return "-";
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;
    return `${hours}h${mins.toString().padStart(2, "0")}`;
  };

  const getRemainingHours = (pkg: any) => {
    const remaining = pkg.totalHours - pkg.usedHours;
    // Plafonner à 0 : on n'affiche jamais de valeur négative
    const clamped = Math.max(0, remaining);
    return {
      text: clamped === 0 ? "0h00" : formatDuration(clamped),
      isNegative: remaining < 0
    };
  };

  const getTotalTime = () => {
    if (!data?.attendances) return "0h00";
    const total = data.attendances.reduce((sum, a) => sum + (a.durationMinutes || 0), 0);
    return formatDuration(total);
  };

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p>Chargement...</p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <p>Erreur de chargement</p>
      </div>
    );
  }

  const { resident, activePackage, nextPackage, attendances, outOfPackageMinutes } = data;
  // Le forfait affiché peut être le dernier, déjà terminé (date de fin passée ou heures épuisées).
  const packageEndedByDate = !!activePackage?.endDate && new Date(activePackage.endDate) < new Date();
  const packageExhausted = !!activePackage && activePackage.totalHours - activePackage.usedHours <= 0;
  const packageFinished = !!activePackage && (packageEndedByDate || packageExhausted);

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-indigo-100">
      {/* Header */}
      <div className="bg-white shadow">
        <div className="container mx-auto px-4 py-4 flex items-center justify-between">
          <div className="flex items-center gap-3">
            {fromKiosk && (
              <Button variant="outline" size="lg" onClick={backToKiosk} className="shrink-0">
                <ArrowLeft className="mr-1 h-5 w-5" />
                Retour au pointage
              </Button>
            )}
            {APP_LOGO && <img src={APP_LOGO} alt={APP_TITLE} className="h-10" />}
            <div>
              <h1 className="text-xl font-bold">
                {resident.firstName} {resident.lastName}
              </h1>
              {/* Pas sur la tablette : la déconnexion mènerait à la page de demande de lien,
                  sans retour possible au pointage. */}
              {!fromKiosk && (
                <button
                  type="button"
                  className="text-sm text-muted-foreground underline-offset-2 hover:underline"
                  onClick={() => logoutMutation.mutate()}
                  disabled={logoutMutation.isPending}
                >
                  Se déconnecter
                </button>
              )}
            </div>
          </div>
            <Dialog open={sessionDialogOpen} onOpenChange={(open) => { setSessionDialogOpen(open); if (!open) { setSessionError(""); setSessionCheckInH(""); setSessionCheckInM("00"); setSessionCheckOutH(""); setSessionCheckOutM("00"); } }}>
            <DialogTrigger asChild>
              <Button className="flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white font-semibold shadow-md">
                <PlusCircle className="h-4 w-4 shrink-0" />
                <span>J'ai oublié de pointer&nbsp;!</span>
              </Button>
            </DialogTrigger>
            <DialogContent className="sm:max-w-sm">
              <DialogHeader>
                <DialogTitle>Enregistrer une session</DialogTitle>
                <DialogDescription>
                  Saisis tes heures d'arrivée et de départ pour aujourd'hui. Si un
                  pointage a été créé par erreur (ex : tu as pointé une seule fois
                  en partant), il sera automatiquement remplacé par ces horaires.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 py-2">
                <div className="space-y-1">
                  <Label>Heure d'arrivée</Label>
                  <div className="flex gap-2">
                    <select
                      className="flex-1 border rounded-md px-3 py-2 text-sm bg-background"
                      value={sessionCheckInH}
                      onChange={(e) => setSessionCheckInH(e.target.value)}
                    >
                      <option value="">Heure</option>
                      {HOURS.map(h => <option key={h} value={h}>{h}h</option>)}
                    </select>
                    <select
                      className="w-24 border rounded-md px-3 py-2 text-sm bg-background"
                      value={sessionCheckInM}
                      onChange={(e) => setSessionCheckInM(e.target.value)}
                    >
                      {MINUTES.map(m => <option key={m} value={m}>{m}</option>)}
                    </select>
                  </div>
                </div>
                <div className="space-y-1">
                  <Label>Heure de départ</Label>
                  <div className="flex gap-2">
                    <select
                      className="flex-1 border rounded-md px-3 py-2 text-sm bg-background"
                      value={sessionCheckOutH}
                      onChange={(e) => setSessionCheckOutH(e.target.value)}
                    >
                      <option value="">Heure</option>
                      {HOURS.map(h => <option key={h} value={h}>{h}h</option>)}
                    </select>
                    <select
                      className="w-24 border rounded-md px-3 py-2 text-sm bg-background"
                      value={sessionCheckOutM}
                      onChange={(e) => setSessionCheckOutM(e.target.value)}
                    >
                      {MINUTES.map(m => <option key={m} value={m}>{m}</option>)}
                    </select>
                  </div>
                </div>
                {sessionError && (
                  <p className="text-sm text-red-600">{sessionError}</p>
                )}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setSessionDialogOpen(false)}>Annuler</Button>
                <Button
                  onClick={handleCreateSession}
                  disabled={createSessionMutation.isPending}
                >
                  {createSessionMutation.isPending ? "Enregistrement..." : "Enregistrer"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      {/* Content */}
      <div className="container mx-auto px-4 py-8 space-y-6">
        {/* Forfait actif */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Package className="h-5 w-5" />
              {packageFinished ? "Mon dernier forfait" : "Mon Forfait Actif"}
              {packageFinished && (
                <span className="inline-flex items-center rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700 ring-1 ring-inset ring-red-600/20">
                  Terminé
                </span>
              )}
            </CardTitle>
          </CardHeader>
          <CardContent>
            {activePackage ? (
              <div className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div>
                    <p className="text-sm text-muted-foreground">Type de forfait</p>
                    <p className="text-lg font-semibold">{getPackageLabel(activePackage.packageType)}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Heures restantes</p>
                    {packageEndedByDate && !packageExhausted ? (
                      <p className="text-lg font-semibold text-muted-foreground">Forfait terminé</p>
                    ) : (
                      <p className={`text-lg font-semibold ${
                        getRemainingHours(activePackage).isNegative || packageExhausted
                          ? 'text-red-600'
                          : 'text-green-600'
                      }`}>
                        {getRemainingHours(activePackage).text}
                      </p>
                    )}
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Date d'expiration</p>
                    <p className="text-lg font-semibold">{activePackage.endDate ? formatDate(activePackage.endDate) : <span className="text-muted-foreground italic">En attente</span>}</p>
                  </div>
                </div>
                {outOfPackageMinutes > 0 && (
                  <div className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800 ring-1 ring-inset ring-red-600/20">
                    <strong>{formatDuration(outOfPackageMinutes)} hors forfait</strong> (séances faites sans forfait valable).
                    Elles seront déduites de ton prochain forfait.
                  </div>
                )}
                {nextPackage && (
                  <div className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-800 ring-1 ring-inset ring-amber-600/20">
                    Forfait suivant déjà payé : <strong>{getPackageLabel(nextPackage.packageType)}</strong>.
                    Il démarrera automatiquement à la fin de ton forfait actuel.
                  </div>
                )}
                <div className="pt-4 border-t">
                  <div className="flex items-center gap-2 text-sm text-muted-foreground">
                    <Calendar className="h-4 w-4" />
                    <span>
                      {activePackage.startDate && activePackage.endDate ? (
                        `Forfait valable du ${formatDate(activePackage.startDate)} au ${formatDate(activePackage.endDate)}`
                      ) : (
                        <span className="italic">Forfait en attente d'activation</span>
                      )}
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="text-center py-8 text-muted-foreground">
                <Package className="h-12 w-12 mx-auto mb-4 opacity-50" />
                <p>Aucun forfait actif</p>
                <p className="text-sm mt-2">Tu peux régler un nouveau forfait ci-dessous.</p>
                {outOfPackageMinutes > 0 && (
                  <p className="text-sm mt-3 font-semibold text-red-700">
                    {formatDuration(outOfPackageMinutes)} hors forfait, qui seront déduites de ton prochain forfait.
                  </p>
                )}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Régler un nouveau forfait en ligne (liens de paiement Wix) */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <CreditCard className="h-5 w-5" />
              Régler un nouveau forfait
            </CardTitle>
            <CardDescription>
              Paiement en ligne sécurisé. Si ton forfait actuel n'est pas terminé, le nouveau
              démarrera automatiquement à sa fin ; les heures hors forfait éventuelles y seront reportées.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!paymentLinks ? (
              <Button
                onClick={() => preparePaymentLinksMutation.mutate(residentId > 0 ? { residentId } : undefined)}
                disabled={preparePaymentLinksMutation.isPending}
              >
                {preparePaymentLinksMutation.isPending ? "Préparation…" : "Voir les forfaits disponibles"}
              </Button>
            ) : paymentLinks.links.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Le paiement en ligne n'est pas disponible pour le moment : adresse-toi à l'atelier.
              </p>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2">
                  {paymentLinks.links.map((link) => (
                    <Button key={link.url} asChild variant="outline" className="justify-between sm:justify-center">
                      <a href={link.url} target="_blank" rel="noopener noreferrer">
                        <span>Forfait {link.label}</span>
                        {link.price !== null && <span className="ml-3 font-semibold">{link.price} €</span>}
                      </a>
                    </Button>
                  ))}
                </div>
                <p className="text-xs text-muted-foreground">
                  Le forfait apparaît ici dès que le paiement est confirmé.
                  {paymentLinks.validUntil && ` Liens personnels valables jusqu'au ${formatDate(paymentLinks.validUntil)}.`}
                </p>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Historique des pointages */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Clock className="h-5 w-5" />
              Mes pointages
            </CardTitle>
            <CardDescription>
              {attendances?.length || 0} pointage(s) • Temps total : {getTotalTime()}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {!attendances || attendances.length === 0 ? (
              <div className="text-center py-8 text-muted-foreground">
                <Clock className="h-12 w-12 mx-auto mb-4 opacity-50" />
                <p>Aucun pointage enregistré</p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Date</TableHead>
                      <TableHead>Arrivée</TableHead>
                      <TableHead>Départ</TableHead>
                      <TableHead>Durée</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {attendances.map((attendance) => {
                      const checkInDate = new Date(attendance.checkInTime);
                      const isToday = checkInDate.toDateString() === new Date().toDateString();
                      
                      return (
                        <TableRow key={attendance.id} className={isToday ? "bg-blue-50/50" : ""}>
                          <TableCell className="font-medium">
                            {formatDate(attendance.checkInTime)}
                            {isToday && (
                              <span className="ml-2 text-xs text-blue-600 font-semibold">Aujourd'hui</span>
                            )}
                          </TableCell>
                          <TableCell>
                            {new Date(attendance.checkInTime).toLocaleTimeString('fr-FR', { 
                              hour: '2-digit', 
                              minute: '2-digit' 
                            })}
                          </TableCell>
                          <TableCell>
                            {attendance.checkOutTime ? (
                              new Date(attendance.checkOutTime).toLocaleTimeString('fr-FR', { 
                                hour: '2-digit', 
                                minute: '2-digit' 
                              })
                            ) : (
                              <span className="inline-flex items-center rounded-full bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700 ring-1 ring-inset ring-blue-600/20">
                                En cours
                              </span>
                            )}
                          </TableCell>
                          <TableCell>
                            {attendance.durationMinutes ? (
                              <span className={`font-medium ${attendance.outOfPackage ? "text-red-600" : ""}`}>
                                {formatDuration(attendance.durationMinutes)}
                                {attendance.outOfPackage && <span className="ml-1 text-xs font-normal">(hors forfait)</span>}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">-</span>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
