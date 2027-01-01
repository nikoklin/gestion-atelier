/**
 * API officielle TickTick (jeton personnel : TickTick web → Paramètres → Compte →
 * API Token, à mettre dans la variable TICKTICK_API_TOKEN).
 * Contrairement à l'ajout de tâche par e-mail, l'API permet de poser un rappel
 * (notification sur le téléphone) et de cocher la tâche plus tard.
 * Aucune fonction ne lève d'erreur : un échec est journalisé et renvoie null/false.
 */

const API_BASE = "https://api.ticktick.com/open/v1";
const REMINDER_DELAY_MS = 2 * 60 * 1000; // rappel 2 minutes après la création

export type TickTickTaskRef = string; // "projectId/taskId"

function token(): string | null {
  return process.env.TICKTICK_API_TOKEN?.trim() || null;
}

export function isTickTickApiConfigured(): boolean {
  return token() !== null;
}

// Format attendu par TickTick : yyyy-MM-dd'T'HH:mm:ssZ (ex. 2027-01-01T08:00:00+0000).
export function formatTickTickDate(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "+0000");
}

export function parseTaskRef(ref: string): { projectId: string; taskId: string } | null {
  const [projectId, taskId, ...rest] = ref.split("/");
  return projectId && taskId && rest.length === 0 ? { projectId, taskId } : null;
}

async function call(path: string, body?: unknown): Promise<Response> {
  return fetch(`${API_BASE}${path}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export async function createTickTickTask(
  task: { title: string; content: string },
  now: Date = new Date()
): Promise<TickTickTaskRef | null> {
  if (!token()) return null;
  try {
    const response = await call("/task", {
      title: task.title,
      content: task.content,
      projectId: process.env.TICKTICK_PROJECT_ID?.trim() || "inbox",
      dueDate: formatTickTickDate(new Date(now.getTime() + REMINDER_DELAY_MS)),
      timeZone: "Europe/Paris",
      isAllDay: false,
      reminders: ["TRIGGER:PT0S"],
    });
    if (!response.ok) {
      console.error(`[TickTick] Création de tâche refusée (${response.status}): ${await response.text().catch(() => "")}`);
      return null;
    }
    const created = (await response.json()) as { id?: string; projectId?: string };
    if (!created.id || !created.projectId) {
      console.error("[TickTick] Réponse de création sans identifiant");
      return null;
    }
    return `${created.projectId}/${created.id}`;
  } catch (error) {
    console.error("[TickTick] Création de tâche en échec:", error);
    return null;
  }
}

// Coche la tâche. Une tâche introuvable (supprimée à la main) compte comme faite.
export async function completeTickTickTask(ref: TickTickTaskRef): Promise<boolean> {
  const parsed = parseTaskRef(ref);
  if (!token() || !parsed) return false;
  try {
    const response = await call(`/project/${encodeURIComponent(parsed.projectId)}/task/${encodeURIComponent(parsed.taskId)}/complete`);
    if (response.ok || response.status === 404) return true;
    console.error(`[TickTick] Tâche non cochée (${response.status})`);
    return false;
  } catch (error) {
    console.error("[TickTick] Tâche non cochée:", error);
    return false;
  }
}

// Pour le voyant de la page Paramètres.
export async function checkTickTickConnection(): Promise<"absent" | "ok" | "refused"> {
  if (!token()) return "absent";
  try {
    const response = await call("/preference");
    return response.ok ? "ok" : "refused";
  } catch {
    return "refused";
  }
}
