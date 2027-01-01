import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Mail, Clock, Download, Layers, Package, Plus, Pencil, Trash2, Check, X, Link as LinkIcon, ShieldCheck, Send } from "lucide-react";
import { useLocation } from "wouter";
import { Input } from "@/components/ui/input";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { trpc } from "@/lib/trpc";
import { toast } from "sonner";
import { useState, useEffect } from "react";
import { Table } from "@/components/ui/table";

export default function Settings() {
  const [isExporting, setIsExporting] = useState(false);
  const [totalShelvesInput, setTotalShelvesInput] = useState("");
  const [reminderDaysInput, setReminderDaysInput] = useState("7");
  const [guideEmailEnabled, setGuideEmailEnabled] = useState(true);
  const [wixAutoActivatePackage, setWixAutoActivatePackage] = useState(true);
  const [reminderSendHourInput, setReminderSendHourInput] = useState("9");
  const [missedCheckoutCutoffHourInput, setMissedCheckoutCutoffHourInput] = useState("22");
  const [autoPaymentLinksEnabled, setAutoPaymentLinksEnabled] = useState(true);
  const [paymentLinkValidityInput, setPaymentLinkValidityInput] = useState("15");

  // Liens de paiement
  type PaymentLink = { label: string; url: string };
  const [paymentLinks, setPaymentLinks] = useState<PaymentLink[]>([]);
  const [newLinkLabel, setNewLinkLabel] = useState("");
  const [newLinkUrl, setNewLinkUrl] = useState("");
  const [editingLinkIdx, setEditingLinkIdx] = useState<number | null>(null);
  const [editLinkLabel, setEditLinkLabel] = useState("");
  const [editLinkUrl, setEditLinkUrl] = useState("");

  const { data: atelierSettings } = trpc.atelierSettings.get.useQuery();

  useEffect(() => {
    if (atelierSettings) {
      setTotalShelvesInput(String(atelierSettings.totalShelves));
      setReminderDaysInput(String(atelierSettings.reminderDaysBeforeExpiry ?? 7));
      setGuideEmailEnabled(atelierSettings.guideEmailEnabled ?? true);
      setWixAutoActivatePackage(atelierSettings.wixAutoActivatePackage ?? true);
      setReminderSendHourInput(String(atelierSettings.reminderSendHour ?? 9));
      setMissedCheckoutCutoffHourInput(String(atelierSettings.missedCheckoutCutoffHour ?? 22));
      setAutoPaymentLinksEnabled(atelierSettings.autoPaymentLinksEnabled ?? true);
      setPaymentLinkValidityInput(String(atelierSettings.paymentLinkValidityDays ?? 15));
      // Charger les liens de paiement
      if (atelierSettings.paymentLinks) {
        try {
          const parsed = JSON.parse(atelierSettings.paymentLinks) as { links: PaymentLink[] };
          setPaymentLinks(parsed.links ?? []);
        } catch { setPaymentLinks([]); }
      } else {
        setPaymentLinks([]);
      }
    }
  }, [atelierSettings]);

  const utils = trpc.useUtils();
  const updateAtelierSettingsMutation = trpc.atelierSettings.update.useMutation({
    onSuccess: () => {
      toast.success("Paramètres sauvegardés");
      utils.atelierSettings.get.invalidate();
    },
    onError: (error) => {
      toast.error("Erreur", { description: error.message });
    },
  });

  const handleSaveShelves = () => {
    const n = parseInt(totalShelvesInput, 10);
    if (isNaN(n) || n < 0) {
      toast.error("Valeur invalide", { description: "Veuillez entrer un nombre entier positif." });
      return;
    }
    updateAtelierSettingsMutation.mutate({ totalShelves: n });
  };

  const handleSaveReminderDays = () => {
    const n = parseInt(reminderDaysInput, 10);
    if (isNaN(n) || n < 1 || n > 30) {
      toast.error("Valeur invalide", { description: "Entrez un nombre entre 1 et 30." });
      return;
    }
    updateAtelierSettingsMutation.mutate({ reminderDaysBeforeExpiry: n });
  };

  const handleSaveReminderSendHour = () => {
    const n = parseInt(reminderSendHourInput, 10);
    if (isNaN(n) || n < 0 || n > 23) {
      toast.error("Valeur invalide", { description: "Entrez une heure entre 0 et 23." });
      return;
    }
    updateAtelierSettingsMutation.mutate({ reminderSendHour: n });
  };

  const handleSaveMissedCheckoutCutoffHour = () => {
    const n = parseInt(missedCheckoutCutoffHourInput, 10);
    if (isNaN(n) || n < 0 || n > 23) {
      toast.error("Valeur invalide", { description: "Entrez une heure entre 0 et 23." });
      return;
    }
    updateAtelierSettingsMutation.mutate({ missedCheckoutCutoffHour: n });
  };

  const handleToggleGuideEmail = (enabled: boolean) => {
    setGuideEmailEnabled(enabled);
    updateAtelierSettingsMutation.mutate({ guideEmailEnabled: enabled });
  };

  const handleToggleWixAutoActivate = (enabled: boolean) => {
    setWixAutoActivatePackage(enabled);
    updateAtelierSettingsMutation.mutate({ wixAutoActivatePackage: enabled });
  };
  
  // Liens de paiement automatiques (Wix)
  const { data: wixStatus, isLoading: wixStatusLoading } = trpc.atelierSettings.getPaymentLinksStatus.useQuery(undefined, {
    staleTime: 5 * 60 * 1000,
  });

  const handleToggleAutoPaymentLinks = (enabled: boolean) => {
    setAutoPaymentLinksEnabled(enabled);
    updateAtelierSettingsMutation.mutate({ autoPaymentLinksEnabled: enabled });
  };

  const handleSavePaymentLinkValidity = () => {
    const n = parseInt(paymentLinkValidityInput, 10);
    if (isNaN(n) || n < 1 || n > 90) {
      toast.error("Valeur invalide", { description: "Entrez un nombre de jours entre 1 et 90." });
      return;
    }
    updateAtelierSettingsMutation.mutate({ paymentLinkValidityDays: n });
  };

  // Sélection enregistrée : null = tous les forfaits en vente (les nouveaux sont inclus d'office)
  const selectedPaymentLinkTypeIds: number[] | null = (() => {
    const raw = atelierSettings?.paymentLinkPackageTypeIds;
    if (!raw) return null;
    try {
      const ids = JSON.parse(raw);
      return Array.isArray(ids) ? ids : null;
    } catch {
      return null;
    }
  })();

  const handleTogglePaymentLinkType = (typeId: number, checked: boolean, eligibleIds: number[]) => {
    const current = selectedPaymentLinkTypeIds ?? eligibleIds;
    const next = checked ? Array.from(new Set([...current, typeId])) : current.filter((id) => id !== typeId);
    const nextEligible = next.filter((id) => eligibleIds.includes(id));
    if (nextEligible.length === 0) {
      toast.error("Gardez au moins un forfait", { description: "Pour ne plus envoyer de liens personnels, désactivez plutôt les liens automatiques." });
      return;
    }
    const allSelected = eligibleIds.every((id) => nextEligible.includes(id));
    updateAtelierSettingsMutation.mutate({ paymentLinkPackageTypeIds: allSelected ? null : nextEligible });
  };

  // Contrôle d'incohérences à la demande (il tourne aussi chaque nuit à 00h05)
  const [, setLocation] = useLocation();
  const integrityMutation = trpc.atelierSettings.runIntegrityCheck.useMutation({
    onError: (error) => toast.error("Erreur : " + error.message),
  });

  const exportMutation = trpc.export.generateExcel.useMutation({
    onSuccess: (data) => {
      // Convertir le base64 en blob et télécharger
      const byteCharacters = atob(data.data);
      const byteNumbers = new Array(byteCharacters.length);
      for (let i = 0; i < byteCharacters.length; i++) {
        byteNumbers[i] = byteCharacters.charCodeAt(i);
      }
      const byteArray = new Uint8Array(byteNumbers);
      const blob = new Blob([byteArray], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      
      // Créer un lien de téléchargement
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = data.filename;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
      
      toast.success("Export réussi", {
        description: `Le fichier ${data.filename} a été téléchargé`,
      });
      setIsExporting(false);
    },
    onError: (error) => {
      toast.error("Erreur lors de l'export", {
        description: error.message,
      });
      setIsExporting(false);
    },
  });
  
  const handleExport = () => {
    setIsExporting(true);
    exportMutation.mutate();
  };
  
  // ── Types de forfaits ─────────────────────────────────────────────────────
  const { data: packageTypesList, refetch: refetchPackageTypes } = trpc.packageTypes.getAll.useQuery();
  const [pkgDialog, setPkgDialog] = useState<{ open: boolean; mode: 'create' | 'edit'; item?: any }>({
    open: false, mode: 'create'
  });
  const [pkgForm, setPkgForm] = useState({ label: '', hours: '', durationWeeks: '', price: '', isActive: true, sortOrder: '0' });

  const createPkgTypeMutation = trpc.packageTypes.create.useMutation({
    onSuccess: () => { toast.success('Type de forfait créé'); refetchPackageTypes(); setPkgDialog({ open: false, mode: 'create' }); },
    onError: (e) => toast.error('Erreur', { description: e.message }),
  });
  const updatePkgTypeMutation = trpc.packageTypes.update.useMutation({
    onSuccess: () => { toast.success('Type de forfait mis à jour'); refetchPackageTypes(); setPkgDialog({ open: false, mode: 'create' }); },
    onError: (e) => toast.error('Erreur', { description: e.message }),
  });
  const deletePkgTypeMutation = trpc.packageTypes.delete.useMutation({
    onSuccess: () => { toast.success('Type de forfait supprimé'); refetchPackageTypes(); },
    onError: (e) => toast.error('Erreur', { description: e.message }),
  });

  const openCreatePkg = () => {
    setPkgForm({ label: '', hours: '', durationWeeks: '', price: '', isActive: true, sortOrder: '0' });
    setPkgDialog({ open: true, mode: 'create' });
  };
  const openEditPkg = (item: any) => {
    setPkgForm({
      label: item.label,
      hours: String(Math.round(item.totalMinutes / 60)),
      durationWeeks: String(item.durationWeeks),
      price: String(item.price),
      isActive: item.isActive,
      sortOrder: String(item.sortOrder),
    });
    setPkgDialog({ open: true, mode: 'edit', item });
  };
  const handleSavePkg = () => {
    const hours = parseFloat(pkgForm.hours);
    const durationWeeks = parseInt(pkgForm.durationWeeks, 10);
    const price = parseInt(pkgForm.price, 10);
    const sortOrder = parseInt(pkgForm.sortOrder, 10);
    if (!pkgForm.label.trim() || isNaN(hours) || hours <= 0 || isNaN(durationWeeks) || durationWeeks < 1 || isNaN(price) || price < 0) {
      toast.error('Formulaire invalide', { description: 'Veuillez remplir tous les champs correctement.' });
      return;
    }
    const totalMinutes = Math.round(hours * 60);
    if (pkgDialog.mode === 'create') {
      createPkgTypeMutation.mutate({ label: pkgForm.label.trim(), totalMinutes, durationWeeks, price, isActive: pkgForm.isActive, sortOrder: isNaN(sortOrder) ? 0 : sortOrder });
    } else {
      updatePkgTypeMutation.mutate({ id: pkgDialog.item.id, label: pkgForm.label.trim(), totalMinutes, durationWeeks, price, isActive: pkgForm.isActive, sortOrder: isNaN(sortOrder) ? 0 : sortOrder });
    }
  };

  return (
    <div className="container mx-auto py-4 md:py-8 max-w-4xl">
      <div className="mb-4 md:mb-8">
        <h1 className="text-2xl md:text-3xl font-bold">Paramètres</h1>
        <p className="text-muted-foreground mt-2">
          Configuration du système d'envoi d'e-mails automatiques
        </p>
      </div>

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Download className="h-5 w-5" />
            Sauvegarde des Données
          </CardTitle>
          <CardDescription>
            Exportez ou recevez par e-mail l'historique complet de vos données
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="space-y-6">
            {/* Export Excel */}
            <div>
              <h4 className="font-semibold mb-2">Export Excel (téléchargement)</h4>
              <p className="text-sm text-muted-foreground mb-3">
                Téléchargez un fichier Excel contenant l'historique des pointages et forfaits.
              </p>
              <Button 
                onClick={handleExport}
                disabled={isExporting}
                variant="outline"
                className="flex items-center gap-2"
              >
                <Download className="h-4 w-4" />
                {isExporting ? "Export en cours..." : "Télécharger l'export Excel"}
              </Button>
            </div>

          </div>
        </CardContent>
      </Card>

      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Layers className="h-5 w-5" />
            Étagères de l'Atelier
          </CardTitle>
          <p className="text-sm text-muted-foreground">
            Indiquez le nombre total d'étagères disponibles pour les résidents. Cette information est utilisée sur le tableau de bord pour afficher les étagères libres.
          </p>
        </CardHeader>
        <CardContent>
          <div className="flex items-center gap-3 max-w-xs">
            <Input
              type="number"
              min={0}
              max={500}
              value={totalShelvesInput}
              onChange={(e) => setTotalShelvesInput(e.target.value)}
              placeholder="Ex : 20"
              className="w-32"
            />
            <span className="text-sm text-muted-foreground">étagères au total</span>
            <Button onClick={handleSaveShelves} disabled={updateAtelierSettingsMutation.isPending} size="sm">
              {updateAtelierSettingsMutation.isPending ? "Sauvegarde..." : "Sauvegarder"}
            </Button>
          </div>
          {atelierSettings && (
            <p className="text-xs text-muted-foreground mt-2">
              Valeur actuelle : <strong>{atelierSettings.totalShelves}</strong> étagère{atelierSettings.totalShelves > 1 ? "s" : ""}
            </p>
          )}
        </CardContent>
      </Card>

      {/* ── Types de forfaits ── */}
      <Card className="mb-6">
        <CardHeader>
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Package className="h-5 w-5" />
                Types de Forfaits
              </CardTitle>
              <CardDescription className="mt-1">
                Créez et gérez les types de forfaits proposés aux résidents (durée, heures, prix)
              </CardDescription>
            </div>
            <Button size="sm" onClick={openCreatePkg} className="flex items-center gap-2">
              <Plus className="h-4 w-4" />
              Nouveau type
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {!packageTypesList || packageTypesList.length === 0 ? (
            <div className="text-center py-8 text-muted-foreground">
              <Package className="h-10 w-10 mx-auto mb-3 opacity-30" />
              <p className="text-sm">Aucun type de forfait configuré.</p>
              <p className="text-xs mt-1">Cliquez sur "Nouveau type" pour en créer un.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <thead>
                  <tr className="border-b">
                    <th className="text-left py-2 pr-4 font-medium text-muted-foreground">Libellé</th>
                    <th className="text-right py-2 pr-4 font-medium text-muted-foreground">Heures</th>
                    <th className="text-right py-2 pr-4 font-medium text-muted-foreground">Durée</th>
                    <th className="text-right py-2 pr-4 font-medium text-muted-foreground">Prix</th>
                    <th className="text-center py-2 pr-4 font-medium text-muted-foreground">Actif</th>
                    <th className="text-right py-2 font-medium text-muted-foreground">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {packageTypesList.map((pt: any) => (
                    <tr key={pt.id} className="border-b last:border-0 hover:bg-muted/30">
                      <td className="py-3 pr-4 font-medium">{pt.label}</td>
                      <td className="py-3 pr-4 text-right tabular-nums">{Math.round(pt.totalMinutes / 60)}h</td>
                      <td className="py-3 pr-4 text-right tabular-nums">{pt.durationWeeks} sem.</td>
                      <td className="py-3 pr-4 text-right tabular-nums font-semibold">{pt.price} €</td>
                      <td className="py-3 pr-4 text-center">
                        {pt.isActive ? (
                          <Badge variant="outline" className="text-green-700 border-green-300 bg-green-50 text-xs">Actif</Badge>
                        ) : (
                          <Badge variant="outline" className="text-gray-500 border-gray-300 bg-gray-50 text-xs">Inactif</Badge>
                        )}
                      </td>
                      <td className="py-3 text-right">
                        <div className="flex items-center justify-end gap-1">
                          <Button variant="ghost" size="icon" className="h-8 w-8" onClick={() => openEditPkg(pt)}>
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-red-500 hover:text-red-700 hover:bg-red-50"
                            onClick={() => {
                              if (confirm(`Supprimer le type "${pt.label}" ?`)) {
                                deletePkgTypeMutation.mutate({ id: pt.id });
                              }
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Dialog création / édition */}
      <Dialog open={pkgDialog.open} onOpenChange={(o) => setPkgDialog(prev => ({ ...prev, open: o }))}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{pkgDialog.mode === 'create' ? 'Nouveau type de forfait' : 'Modifier le type de forfait'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-2">
            <div className="space-y-1">
              <Label>Libellé <span className="text-red-500">*</span></Label>
              <Input placeholder="Ex : 15h / 8 semaines" value={pkgForm.label} onChange={e => setPkgForm(p => ({ ...p, label: e.target.value }))} />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1">
                <Label>Nombre d'heures <span className="text-red-500">*</span></Label>
                <Input type="number" min={1} step={0.5} placeholder="Ex : 15" value={pkgForm.hours} onChange={e => setPkgForm(p => ({ ...p, hours: e.target.value }))} />
              </div>
              <div className="space-y-1">
                <Label>Durée (semaines) <span className="text-red-500">*</span></Label>
                <Input type="number" min={1} placeholder="Ex : 8" value={pkgForm.durationWeeks} onChange={e => setPkgForm(p => ({ ...p, durationWeeks: e.target.value }))} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1">
                <Label>Prix (€) <span className="text-red-500">*</span></Label>
                <Input type="number" min={0} placeholder="Ex : 175" value={pkgForm.price} onChange={e => setPkgForm(p => ({ ...p, price: e.target.value }))} />
              </div>
              <div className="space-y-1">
                <Label>Ordre d'affichage</Label>
                <Input type="number" min={0} placeholder="0" value={pkgForm.sortOrder} onChange={e => setPkgForm(p => ({ ...p, sortOrder: e.target.value }))} />
              </div>
            </div>
            <div className="flex items-center gap-3">
              <Switch checked={pkgForm.isActive} onCheckedChange={v => setPkgForm(p => ({ ...p, isActive: v }))} id="pkg-active" />
              <Label htmlFor="pkg-active">Visible lors de la création d'un forfait</Label>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPkgDialog(prev => ({ ...prev, open: false }))}>
              <X className="h-4 w-4 mr-1" /> Annuler
            </Button>
            <Button onClick={handleSavePkg} disabled={createPkgTypeMutation.isPending || updatePkgTypeMutation.isPending}>
              <Check className="h-4 w-4 mr-1" />
              {pkgDialog.mode === 'create' ? 'Créer' : 'Enregistrer'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── Liens de paiement automatiques (Wix) ── */}
      <Card className="mb-6">
        <CardHeader>
          <div className="flex items-start justify-between flex-wrap gap-2">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Send className="h-5 w-5" />
                Liens de paiement automatiques
              </CardTitle>
              <CardDescription className="mt-1">
                Au rappel avant la fin du forfait, l'application crée chez Wix des liens de paiement personnels
                (un par forfait proposé, utilisables une seule fois). L'e-mail « forfait terminé » réutilise les mêmes liens.
                Au paiement, le forfait est créé pour le bon résident, même s'il paie avec une autre adresse e-mail.
              </CardDescription>
            </div>
            {wixStatusLoading ? (
              <Badge variant="outline">Vérification…</Badge>
            ) : wixStatus?.ok ? (
              <Badge className="bg-green-600 hover:bg-green-600">Wix connecté</Badge>
            ) : (
              <Badge variant="destructive">{wixStatus?.configured ? "Wix inaccessible" : "Wix non configuré"}</Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-6">
          {wixStatus && !wixStatus.ok && (
            <Alert variant="destructive">
              <AlertDescription>
                {wixStatus.message} En attendant, les e-mails utilisent les liens de secours ci-dessous.
              </AlertDescription>
            </Alert>
          )}

          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-medium">Créer des liens personnels</p>
              <p className="text-sm text-muted-foreground">
                {autoPaymentLinksEnabled
                  ? "Activé : les e-mails contiennent des liens personnels."
                  : "Désactivé : les e-mails contiennent les liens de secours ci-dessous."}
              </p>
            </div>
            <Switch checked={autoPaymentLinksEnabled} onCheckedChange={handleToggleAutoPaymentLinks} />
          </div>

          <div className={autoPaymentLinksEnabled ? "space-y-6" : "space-y-6 opacity-50 pointer-events-none"}>
            <div className="space-y-2">
              <Label htmlFor="payment-link-validity">Durée de validité des liens (jours)</Label>
              <div className="flex items-center gap-2">
                <Input
                  id="payment-link-validity"
                  type="number"
                  min={1}
                  max={90}
                  value={paymentLinkValidityInput}
                  onChange={(e) => setPaymentLinkValidityInput(e.target.value)}
                  className="w-24"
                />
                <Button onClick={handleSavePaymentLinkValidity} disabled={updateAtelierSettingsMutation.isPending}>
                  Enregistrer
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                S'applique aux prochains liens créés. Les liens déjà envoyés gardent leur date d'expiration.
              </p>
            </div>

            <div className="space-y-2">
              <p className="text-sm font-medium">Forfaits proposés dans les e-mails</p>
              {(() => {
                const eligible = (packageTypesList ?? []).filter((t: any) => t.isActive && t.price > 0);
                if (eligible.length === 0) {
                  return <p className="text-sm text-muted-foreground italic">Aucun forfait en vente avec un prix.</p>;
                }
                const eligibleIds = eligible.map((t: any) => t.id as number);
                return (
                  <div className="space-y-2">
                    {eligible.map((t: any) => {
                      const checked = !selectedPaymentLinkTypeIds || selectedPaymentLinkTypeIds.includes(t.id);
                      return (
                        <label key={t.id} className="flex items-center gap-3 text-sm cursor-pointer">
                          <Checkbox
                            checked={checked}
                            disabled={updateAtelierSettingsMutation.isPending}
                            onCheckedChange={(v) => handleTogglePaymentLinkType(t.id, v === true, eligibleIds)}
                          />
                          <span>{t.label}</span>
                          <span className="text-muted-foreground">{t.price} €</span>
                        </label>
                      );
                    })}
                    <p className="text-xs text-muted-foreground">
                      {selectedPaymentLinkTypeIds
                        ? "Seuls les forfaits cochés sont proposés."
                        : "Tous les forfaits en vente sont proposés (les nouveaux forfaits seront ajoutés automatiquement)."}
                    </p>
                  </div>
                );
              })()}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* ── Liens de paiement de secours ── */}
      <Card className="mb-6">
        <CardHeader>
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div>
              <CardTitle className="flex items-center gap-2">
                <LinkIcon className="h-5 w-5" />
                Liens de paiement de secours
              </CardTitle>
              <CardDescription className="mt-1">
                Liens fixes, identiques pour tout le monde. Utilisés seulement si les liens automatiques sont désactivés
                ou si Wix ne répond pas.
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Liste des liens existants */}
          {paymentLinks.length === 0 ? (
            <p className="text-sm text-muted-foreground italic">Aucun lien de paiement configuré. Les e-mails n'afficheront pas de liens de paiement.</p>
          ) : (
            <div className="space-y-2">
              {paymentLinks.map((link, idx) => (
                <div key={idx} className="flex items-center gap-2 p-2 rounded-md border bg-muted/20">
                  {editingLinkIdx === idx ? (
                    <>
                      <Input
                        value={editLinkLabel}
                        onChange={e => setEditLinkLabel(e.target.value)}
                        placeholder="Libellé"
                        className="flex-1 h-8 text-sm"
                      />
                      <Input
                        value={editLinkUrl}
                        onChange={e => setEditLinkUrl(e.target.value)}
                        placeholder="https://..."
                        className="flex-[2] h-8 text-sm"
                      />
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8 text-green-600 hover:text-green-800"
                        onClick={() => {
                          if (!editLinkLabel.trim() || !editLinkUrl.trim()) return;
                          const updated = paymentLinks.map((l, i) => i === idx ? { label: editLinkLabel.trim(), url: editLinkUrl.trim() } : l);
                          setPaymentLinks(updated);
                          updateAtelierSettingsMutation.mutate({ paymentLinks: JSON.stringify({ links: updated }) });
                          setEditingLinkIdx(null);
                        }}
                      >
                        <Check className="h-4 w-4" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8"
                        onClick={() => setEditingLinkIdx(null)}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </>
                  ) : (
                    <>
                      <span className="flex-1 text-sm font-medium truncate">{link.label}</span>
                      <a href={link.url} target="_blank" rel="noopener noreferrer" className="flex-[2] text-xs text-blue-600 hover:underline truncate">{link.url}</a>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8"
                        onClick={() => { setEditingLinkIdx(idx); setEditLinkLabel(link.label); setEditLinkUrl(link.url); }}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-8 w-8 text-red-500 hover:text-red-700 hover:bg-red-50"
                        onClick={() => {
                          if (confirm(`Supprimer le lien "${link.label}" ?`)) {
                            const updated = paymentLinks.filter((_, i) => i !== idx);
                            setPaymentLinks(updated);
                            updateAtelierSettingsMutation.mutate({ paymentLinks: JSON.stringify({ links: updated }) });
                          }
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Formulaire d'ajout */}
          <div className="border-t pt-4">
            <p className="text-sm font-medium mb-2">Ajouter un lien</p>
            <div className="flex items-center gap-2 flex-wrap">
              <Input
                value={newLinkLabel}
                onChange={e => setNewLinkLabel(e.target.value)}
                placeholder="Libellé (ex : Libre accès 15h / 8 sem.)"
                className="flex-1 min-w-[180px]"
              />
              <Input
                value={newLinkUrl}
                onChange={e => setNewLinkUrl(e.target.value)}
                placeholder="URL de paiement (https://...)"
                className="flex-[2] min-w-[220px]"
              />
              <Button
                size="sm"
                onClick={() => {
                  if (!newLinkLabel.trim() || !newLinkUrl.trim()) {
                    toast.error("Remplissez le libellé et l'URL");
                    return;
                  }
                  const updated = [...paymentLinks, { label: newLinkLabel.trim(), url: newLinkUrl.trim() }];
                  setPaymentLinks(updated);
                  updateAtelierSettingsMutation.mutate({ paymentLinks: JSON.stringify({ links: updated }) });
                  setNewLinkLabel("");
                  setNewLinkUrl("");
                }}
                disabled={updateAtelierSettingsMutation.isPending}
                className="flex items-center gap-1"
              >
                <Plus className="h-4 w-4" />
                Ajouter
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* ── Compte de la tablette ── */}
      <TabletAccountCard />

      {/* ── Alertes de l'atelier en tâches TickTick ── */}
      <TickTickCard />

      {/* ── Forfait automatique sur paiement Wix ── */}
      <Card className="mb-6">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Package className="h-5 w-5" />
            Forfait Automatique sur Paiement Wix
          </CardTitle>
          <CardDescription className="mt-1">
            Quand un lien de paiement Wix est payé, un forfait correspondant est créé pour le résident.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <Label className="font-semibold">Activer le forfait immédiatement</Label>
              <p className="text-sm text-muted-foreground">
                {wixAutoActivatePackage
                  ? "Le forfait est actif dès réception du paiement, sans validation de ta part."
                  : "Le forfait est créé « En attente » — tu dois cliquer sur « Activer » (page du résident) pour qu'il devienne actif."}
              </p>
            </div>
            <Switch
              checked={wixAutoActivatePackage}
              onCheckedChange={handleToggleWixAutoActivate}
              disabled={updateAtelierSettingsMutation.isPending}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Clock className="h-5 w-5" />
            Paramètres des E-mails Automatiques
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          {/* Délai de rappel */}
          <div className="space-y-2">
            <Label className="font-semibold">Rappel avant expiration du forfait</Label>
            <p className="text-sm text-muted-foreground">Nombre de jours avant l'expiration pour envoyer le rappel automatique</p>
            <div className="flex items-center gap-2 max-w-xs">
              <Input
                type="number"
                min={1}
                max={30}
                value={reminderDaysInput}
                onChange={(e) => setReminderDaysInput(e.target.value)}
                className="w-24"
              />
              <span className="text-sm text-muted-foreground">jour(s)</span>
              <Button size="sm" onClick={handleSaveReminderDays} disabled={updateAtelierSettingsMutation.isPending}>
                Enregistrer
              </Button>
            </div>
          </div>

          {/* Heure d'envoi des rappels */}
          <div className="space-y-2">
            <Label className="font-semibold">Heure d'envoi des rappels automatiques</Label>
            <p className="text-sm text-muted-foreground">Heure (0-23, heure de Paris) à laquelle les rappels d'expiration sont envoyés chaque jour</p>
            <div className="flex items-center gap-2 max-w-xs">
              <Input
                type="number"
                min={0}
                max={23}
                value={reminderSendHourInput}
                onChange={(e) => setReminderSendHourInput(e.target.value)}
                className="w-24"
              />
              <span className="text-sm text-muted-foreground">h</span>
              <Button size="sm" onClick={handleSaveReminderSendHour} disabled={updateAtelierSettingsMutation.isPending}>
                Enregistrer
              </Button>
            </div>
          </div>

          {/* Heure de clôture des pointages oubliés */}
          <div className="space-y-2">
            <Label className="font-semibold">Heure limite pour les pointages oubliés</Label>
            <p className="text-sm text-muted-foreground">Heure (0-23, heure de Paris) à laquelle les pointages non clôturés sont fermés automatiquement chaque soir</p>
            <div className="flex items-center gap-2 max-w-xs">
              <Input
                type="number"
                min={0}
                max={23}
                value={missedCheckoutCutoffHourInput}
                onChange={(e) => setMissedCheckoutCutoffHourInput(e.target.value)}
                className="w-24"
              />
              <span className="text-sm text-muted-foreground">h</span>
              <Button size="sm" onClick={handleSaveMissedCheckoutCutoffHour} disabled={updateAtelierSettingsMutation.isPending}>
                Enregistrer
              </Button>
            </div>
          </div>

          {/* Guide des bonnes pratiques */}
          <div className="flex items-center justify-between">
            <div className="space-y-1">
              <Label className="font-semibold">Guide des bonnes pratiques à l'inscription</Label>
              <p className="text-sm text-muted-foreground">Envoyer automatiquement le guide PDF lors de la création d'un résident</p>
            </div>
            <Switch
              checked={guideEmailEnabled}
              onCheckedChange={handleToggleGuideEmail}
              disabled={updateAtelierSettingsMutation.isPending}
            />
          </div>

          <div className="border-l-4 border-blue-500 pl-4">
            <h4 className="font-semibold mb-1 text-sm">Planification</h4>
            <p className="text-sm text-muted-foreground">
              Les e-mails de rappel sont envoyés automatiquement <strong>tous les jours à {reminderSendHourInput}h00</strong>,
              et les pointages oubliés sont clôturés automatiquement <strong>tous les soirs à {missedCheckoutCutoffHourInput}h00</strong>.
              Testez l'envoi manuel depuis la page <strong>"Configuration E-mails"</strong>.
            </p>
          </div>
        </CardContent>
      </Card>

      <Card className="mt-6">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5" />
            Contrôle des incohérences
          </CardTitle>
          <CardDescription>
            Chaque nuit à 00h05, l'application recalcule les heures puis vérifie que les données sont cohérentes
            (pointages jamais clôturés, heures qui ne collent pas, forfaits qui se chevauchent, e-mails en échec…).
            Tu reçois un e-mail seulement s'il y a quelque chose à vérifier.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Button
            variant="outline"
            onClick={() => integrityMutation.mutate()}
            disabled={integrityMutation.isPending}
          >
            {integrityMutation.isPending ? "Contrôle en cours…" : "Lancer le contrôle maintenant"}
          </Button>

          {integrityMutation.data && (
            integrityMutation.data.anomalies.length === 0 ? (
              <Alert>
                <AlertDescription>Aucune incohérence détectée. Tout est en ordre.</AlertDescription>
              </Alert>
            ) : (
              <div className="space-y-2">
                <p className="text-sm font-medium">
                  {integrityMutation.data.anomalies.length} point{integrityMutation.data.anomalies.length > 1 ? "s" : ""} à vérifier :
                </p>
                <ul className="space-y-2">
                  {integrityMutation.data.anomalies.map((a, i) => (
                    <li
                      key={i}
                      className={`rounded-md border p-3 text-sm ${a.severity === "error" ? "border-red-300 bg-red-50" : "border-amber-300 bg-amber-50"}`}
                    >
                      <span className="font-semibold">
                        {a.severity === "error" ? "À corriger" : "À traiter"}
                        {a.residentName ? ` · ${a.residentName}` : ""}
                      </span>
                      <br />
                      {a.message}
                      {a.residentId && (
                        <>
                          {" "}
                          <button className="underline" onClick={() => setLocation(`/residents/${a.residentId}`)}>
                            Ouvrir la fiche
                          </button>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            )
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// Compte de la tablette : accès au seul pointage et à « Mon espace » des résidents.
function TabletAccountCard() {
  const utils = trpc.useUtils();
  const { data: tablet } = trpc.atelierSettings.getTabletAccount.useQuery();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  useEffect(() => {
    if (tablet?.email) setEmail(tablet.email);
  }, [tablet?.email]);
  const save = trpc.atelierSettings.setTabletAccount.useMutation({
    onSuccess: () => {
      toast.success(tablet ? "Compte de la tablette mis à jour" : "Compte de la tablette créé");
      setPassword("");
      utils.atelierSettings.getTabletAccount.invalidate();
    },
    onError: (err) => toast.error(err.message),
  });
  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5" />
          Compte de la Tablette
        </CardTitle>
        <CardDescription className="mt-1">
          Un compte qui n'ouvre que la page de pointage et « Mon espace » des résidents : la gestion
          (fiches, forfaits, e-mails, paramètres) reste inaccessible depuis la tablette.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          {tablet
            ? <>Compte créé : <strong>{tablet.email}</strong>. Tu peux changer l'adresse ou le mot de passe ci-dessous.</>
            : "Aucun compte tablette pour l'instant : la tablette utilise un compte administrateur."}
        </p>
        <div className="grid gap-3 sm:grid-cols-2 max-w-xl">
          <div className="space-y-1">
            <Label htmlFor="tablet-email">Adresse e-mail (réservée à la tablette)</Label>
            <Input id="tablet-email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="tablet-password">{tablet ? "Nouveau mot de passe" : "Mot de passe"} (8 caractères min.)</Label>
            <Input id="tablet-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
        </div>
        <Button
          onClick={() => save.mutate({ email: email.trim(), password })}
          disabled={save.isPending || !email.trim() || password.length < 8}
        >
          {tablet ? "Mettre à jour" : "Créer le compte tablette"}
        </Button>
        <p className="text-xs text-muted-foreground">
          Ensuite, sur la tablette : se déconnecter, puis se reconnecter avec ce compte. Elle arrive directement sur le pointage.
        </p>
      </CardContent>
    </Card>
  );
}

// Copie des alertes de l'atelier vers TickTick (adresse « ajouter des tâches par e-mail »).
function TickTickCard() {
  const utils = trpc.useUtils();
  const { data: settings } = trpc.atelierSettings.get.useQuery();
  const [address, setAddress] = useState("");
  useEffect(() => {
    setAddress(settings?.ticktickEmail ?? "");
  }, [settings?.ticktickEmail]);
  const save = trpc.atelierSettings.update.useMutation({
    onSuccess: () => {
      toast.success(address.trim() ? "Les alertes seront aussi envoyées à TickTick" : "Copie vers TickTick désactivée");
      utils.atelierSettings.get.invalidate();
    },
    onError: (err) => toast.error(err.message),
  });
  const current = settings?.ticktickEmail ?? "";
  const { data: api } = trpc.atelierSettings.ticktickStatus.useQuery();
  return (
    <Card className="mb-6">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Check className="h-5 w-5" />
          Alertes dans TickTick
        </CardTitle>
        <CardDescription className="mt-1">
          Les alertes de l'atelier (étagère à vider, contrôle quotidien, paiement d'un résident archivé)
          deviennent aussi des tâches TickTick : le sujet de l'alerte est le titre de la tâche, son contenu
          (avec le lien vers la fiche) la description. Tu continues de recevoir les e-mails.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {api?.status === "ok" ? (
          <p className="text-sm rounded-md border border-green-200 bg-green-50 text-green-800 p-3">
            Connecté à TickTick par l'API : les tâches arrivent avec un rappel (notification sur le téléphone),
            et la tâche « étagère à vider » est cochée toute seule quand tu cliques « Étagère vidée »
            (ou quand le résident renouvelle son forfait).
          </p>
        ) : api?.status === "refused" ? (
          <p className="text-sm rounded-md border border-red-200 bg-red-50 text-red-800 p-3">
            Le jeton TickTick (variable TICKTICK_API_TOKEN sur Railway) est refusé : recrée-le dans TickTick
            (Paramètres → Compte → API Token) et remplace-le sur Railway. En attendant, l'adresse e-mail ci-dessous sert de secours.
          </p>
        ) : api ? (
          <p className="text-sm rounded-md border bg-muted/50 text-muted-foreground p-3">
            Pas de jeton TickTick (variable TICKTICK_API_TOKEN sur Railway) : les tâches passent par l'adresse e-mail
            ci-dessous, sans rappel, et ne sont pas cochées automatiquement.
          </p>
        ) : null}
        <div className="space-y-1 max-w-md">
          <Label htmlFor="ticktick-email">Adresse TickTick « ajouter des tâches par e-mail » (secours)</Label>
          <Input id="ticktick-email" type="email" autoComplete="off" placeholder="laisser vide pour désactiver"
            value={address} onChange={(e) => setAddress(e.target.value)} />
        </div>
        <p className="text-xs text-muted-foreground">
          Où la trouver : TickTick sur le web → ton avatar → Paramètres → Intégrations et import → « Ajouter des tâches par e-mail ».
        </p>
        <Button
          onClick={() => save.mutate({ ticktickEmail: address.trim() || null })}
          disabled={save.isPending || address.trim() === current}
        >
          Enregistrer
        </Button>
      </CardContent>
    </Card>
  );
}
