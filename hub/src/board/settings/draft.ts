import { line, type LineKey } from "../../text/catalog.ts";
import { esc, t, type Page } from "../html.ts";
import type { PresetDraft } from "./view.ts";

// A refused press on any of Settings' own forms comes back with what was typed still in its fields (BD46), or, after
// Show current values, with what was typed shown beside the current values (BD56). The forms are found in the drawn
// page by their action and the person or setup their hidden fields name, so every form keeps its typed values without
// each renderer carrying the draft.

/** Keep a refused form's controls, or show its typed values beside the current controls (BD46 BD56); `lost` holds the typed values whose form is gone. */
export function withPresetDraft(page: Page, html: string, draft?: PresetDraft, current = false): { html: string; lost: string } {
  if (!draft) return { html, lost: "" };
  const shown = new Set<string>();
  const unescape = (text: string) => text.replace(/&(amp|lt|gt|quot);/g, entity => ({ "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"' })[entity]!);
  const shownValue = (name: string, value: string, control = "") => {
    // A selection's submitted value can be an ID or an empty default. Show the label the control gives it.
    const options = [...control.matchAll(/<option\b[^>]*value="([^"]*)"[^>]*>([^<]*)<\/option>/g)];
    // A segment's radio is named by the words of its label.
    const radios = [...control.matchAll(/<label><input\b[^>]*value="([^"]*)"[^>]*>([^<]*)<\/label>/g)];
    const option = [...options, ...radios].find(m => m[1] === esc(value));
    if (option) return unescape(option[2]!);
    if (name === "person") return draft.fields[`person-label-${value}`] ?? line("settingsPreviousPerson");
    if (name === "preset" || name === "fallback") {
      if (!value) return line(name === "preset" && draft.action === "/presets/person" ? "personHousehold" : "noneSet");
      return draft.fields[`setup-label-${value}`] ?? line("settingsPreviousSetup");
    }
    return value;
  };
  const typedLine = (name: string, value: string, control: string) => `<p class="hint typed">${t(page, "settingsTyped", { value: shownValue(name, value, control) })}</p>`;
  const restored = html.replace(/<form\b[^>]*>[\s\S]*?<\/form>/g, form => {
    if (!form.includes(`action="${esc(draft.action)}"`)) return form;
    // Several people or presets may have the same kind of form.
    for (const key of ["person", "preset"]) {
      const target = form.match(new RegExp(`<input[^>]*type="hidden"[^>]*name="${key}"[^>]*value="([^"]*)"`));
      if (target && target[1] !== esc(draft.fields[key] ?? "")) return form;
    }
    // A segmented choice is radios in one group: restored as one control, its typed value checked.
    return form.replace(/<div class="seg"[^>]*>[\s\S]*?<\/div>|<input\b[^>]*>|<select\b[^>]*>[\s\S]*?<\/select>|<textarea\b[^>]*>[\s\S]*?<\/textarea>/g, control => {
      const name = control.match(/name="([^"]+)"/)?.[1];
      if (!name || name === "version" || !Object.hasOwn(draft.fields, name)) return control;
      // A choice made on an earlier page rides along hidden: the form still holds it, so nothing of it is lost.
      if (control.includes('type="hidden"')) { if (control.includes(`value="${esc(draft.fields[name]!)}"`)) shown.add(name); return control; }
      shown.add(name);
      const value = draft.fields[name]!;
      if (current) return control + typedLine(name, value, control);
      if (control.startsWith("<div")) {
        const checked = control.replace(/<input([^>]*)>/g, (_input, attrs: string) => {
          const match = attrs.match(/value="([^"]*)"/)?.[1] === esc(value);
          return `<input${attrs.replace(/ checked(?:="[^"]*")?/g, "")}${match ? " checked" : ""}>`;
        });
        return control.includes(`value="${esc(value)}"`) ? checked
          : checked.replace(/<\/div>$/, () => `<label><input type="radio" name="${esc(name)}" value="${esc(value)}" checked>${esc(value)}</label></div>`);
      }
      if (control.startsWith("<select")) {
        if (!control.includes(`value="${esc(value)}"`)) {
          const label = esc(shownValue(name, value));
          control = control.replace("</select>", () => `<option value="${esc(value)}">${label}</option></select>`);
        }
        return control.replace(/<option([^>]*)>/g, (_option, attrs: string) => {
          const match = attrs.match(/value="([^"]*)"/)?.[1] === esc(value);
          return `<option${attrs.replace(/ selected(?:="[^"]*")?/g, "")}${match ? " selected" : ""}>`;
        });
      }
      if (control.startsWith("<textarea")) return control.replace(/>[\s\S]*<\/textarea>$/, () => `>${esc(value)}</textarea>`);
      // A radio of a group is checked when its own value was sent.
      if (control.includes('type="radio"')) {
        const own = control.match(/value="([^"]*)"/)?.[1];
        return control.replace(/ checked(?:="[^"]*")?/g, "").replace(/>$/, own === esc(value.split("\n")[0] ?? "") ? " checked>" : ">");
      }
      // Boxes of one name post one value each, kept one per line: each box is ticked when its own value was sent.
      if (control.includes('type="checkbox"')) {
        const own = control.match(/value="([^"]*)"/)?.[1];
        const on = own === undefined ? value !== "" : value.split("\n").some((sent) => esc(sent) === own);
        return control.replace(/ checked(?:="[^"]*")?/g, "").replace(/>$/, on ? " checked>" : ">");
      }
      return control.replace(/ value="[^"]*"/g, "").replace(/>$/, () => ` value="${esc(value)}">`);
    });
  });
  // A deleted preset or person can remove the entire form. Keep every editable draft field visible anyway.
  const labels: Record<string, LineKey> = {
    preset: "personDefault", fallback: "personFallback", engine: "presetEngine", model: "presetModel", provider: "presetProvider", effort: "presetEffort",
    pays: "presetPays", key: "presetKey", description: "presetDescription", models: "presetModels", room: "presetRoom", name: "personNameLabel",
    images: "presetSeesImages", background: "planLineBackground", notice: "planLineNotice", hold: "planLineHold", machine: "personMachine",
  };
  const lost = Object.entries(draft.fields).filter(([name]) => Object.hasOwn(labels, name) && !shown.has(name))
    .map(([name, value]) => `<p>${t(page, labels[name]!)}: ${t(page, "settingsTyped", { value: shownValue(name, value) })}</p>`).join("");
  return { html: restored, lost };
}

