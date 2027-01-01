/**
 * API TickTick : appels simulés (fetch remplacé), rien n'est envoyé.
 */
import "dotenv/config";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createTickTickTask, completeTickTickTask, formatTickTickDate, parseTaskRef, checkTickTickConnection } from "./ticktickApi";
import { sendAtelierAlert } from "./emailService";

const originalToken = process.env.TICKTICK_API_TOKEN;
const originalProject = process.env.TICKTICK_PROJECT_ID;
let calls: { url: string; init: RequestInit }[] = [];

function stubFetch(handler: (url: string) => Response) {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return handler(url);
  }));
}

beforeEach(() => {
  process.env.TICKTICK_API_TOKEN = "jeton-de-test";
  delete process.env.TICKTICK_PROJECT_ID;
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (originalToken === undefined) delete process.env.TICKTICK_API_TOKEN;
  else process.env.TICKTICK_API_TOKEN = originalToken;
  if (originalProject === undefined) delete process.env.TICKTICK_PROJECT_ID;
  else process.env.TICKTICK_PROJECT_ID = originalProject;
});

describe("API TickTick", () => {
  it("format de date attendu par TickTick", () => {
    expect(formatTickTickDate(new Date("2027-01-01T08:00:00.123Z"))).toBe("2027-01-01T08:00:00+0000");
    expect(parseTaskRef("inbox1/abc")).toEqual({ projectId: "inbox1", taskId: "abc" });
    expect(parseTaskRef("abc")).toBeNull();
  });

  it("crée la tâche avec une échéance et un rappel, et renvoie sa référence", async () => {
    stubFetch(() => Response.json({ id: "t1", projectId: "inbox99" }));
    const ref = await createTickTickTask({ title: "Étagère n°2 à vider", content: "texte" }, new Date("2027-01-01T08:00:00Z"));
    expect(ref).toBe("inbox99/t1");
    expect(calls[0].url).toBe("https://api.ticktick.com/open/v1/task");
    expect((calls[0].init.headers as any).Authorization).toBe("Bearer jeton-de-test");
    const body = JSON.parse(calls[0].init.body as string);
    expect(body).toMatchObject({
      title: "Étagère n°2 à vider", content: "texte", projectId: "inbox",
      dueDate: "2027-01-01T08:02:00+0000", timeZone: "Europe/Paris", isAllDay: false, reminders: ["TRIGGER:PT0S"],
    });
  });

  it("refus ou panne : null, sans erreur", async () => {
    stubFetch(() => new Response("{}", { status: 401 }));
    expect(await createTickTickTask({ title: "x", content: "" })).toBeNull();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("réseau"); }));
    expect(await createTickTickTask({ title: "x", content: "" })).toBeNull();
  });

  it("sans jeton : rien n'est appelé", async () => {
    delete process.env.TICKTICK_API_TOKEN;
    stubFetch(() => Response.json({}));
    expect(await createTickTickTask({ title: "x", content: "" })).toBeNull();
    expect(await completeTickTickTask("p/t")).toBe(false);
    expect(await checkTickTickConnection()).toBe("absent");
    expect(calls).toHaveLength(0);
  });

  it("coche la tâche ; une tâche déjà supprimée compte comme faite", async () => {
    stubFetch(() => new Response(null, { status: 200 }));
    expect(await completeTickTickTask("inbox99/t1")).toBe(true);
    expect(calls[0].url).toBe("https://api.ticktick.com/open/v1/project/inbox99/task/t1/complete");
    stubFetch(() => new Response(null, { status: 404 }));
    expect(await completeTickTickTask("inbox99/t1")).toBe(true);
    stubFetch(() => new Response(null, { status: 500 }));
    expect(await completeTickTickTask("inbox99/t1")).toBe(false);
  });

  it("alerte atelier : tâche par l'API, pas de copie par e-mail vers TickTick", async () => {
    stubFetch((url) => (url.includes("ticktick") ? Response.json({ id: "t2", projectId: "inbox99" }) : Response.json({ messageId: "m" }, { status: 201 })));
    const result = await sendAtelierAlert("Sujet test", "<!-- Corps --><p>Bonjour</p><!-- Pied de page -->");
    expect(result.ticktickTaskRef).toBe("inbox99/t2");
    const brevo = calls.filter((c) => c.url.includes("brevo"));
    expect(brevo.every((c) => !JSON.parse(c.init.body as string).textContent)).toBe(true); // aucun e-mail texte (copie TickTick)
  });

  it("alerte atelier : si l'API échoue, repli sur l'adresse e-mail TickTick (si réglée)", async () => {
    stubFetch((url) => (url.includes("ticktick") ? new Response("{}", { status: 500 }) : Response.json({ messageId: "m" }, { status: 201 })));
    const result = await sendAtelierAlert("Sujet test", "<!-- Corps --><p>Bonjour</p><!-- Pied de page -->");
    expect(result.ticktickTaskRef).toBeNull();
    const db = await import("./db");
    const settings = await db.getAtelierSettings();
    const textCopies = calls.filter((c) => c.url.includes("brevo") && JSON.parse(c.init.body as string).textContent);
    expect(textCopies).toHaveLength(settings?.ticktickEmail ? 1 : 0);
  });
});
