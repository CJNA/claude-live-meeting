import { loadSettings, type Settings } from "./lib/types";

const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: keyof Settings) => el<HTMLInputElement>(id);

async function init() {
  const s = await loadSettings();
  input("apiKey").value = s.apiKey;
  input("names").value = s.names.join(", ");
  el<HTMLTextAreaElement>("context").value = s.context;
  el<HTMLSelectElement>("model").value = s.model;
  input("coachEverySec").value = String(s.coachEverySec);
  input("sound").checked = s.sound;
  input("autoCaptions").checked = s.autoCaptions;
  input("hideMeetCaptions").checked = s.hideMeetCaptions;
}

el("save").addEventListener("click", async () => {
  const next: Settings = {
    apiKey: input("apiKey").value.trim(),
    names: input("names").value.split(",").map((n) => n.trim()).filter(Boolean),
    context: el<HTMLTextAreaElement>("context").value,
    model: el<HTMLSelectElement>("model").value,
    coachEverySec: Math.max(0, Number(input("coachEverySec").value) || 0),
    sound: input("sound").checked,
    autoCaptions: input("autoCaptions").checked,
    hideMeetCaptions: input("hideMeetCaptions").checked,
  };
  await chrome.storage.local.set(next);
  el("saved").textContent = "Saved";
  setTimeout(() => (el("saved").textContent = ""), 1500);
});

init();
