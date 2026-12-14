import { on } from "node:events";
import { emitKeypressEvents } from "node:readline";
import { stripVTControlCharacters } from "node:util";
import { TurnweaveError } from "../util.mjs";

const cancelled = Symbol("cancelled");

// Project names, adapter labels and optional prompt previews are untrusted text.
function line(text, width) {
  const clean = stripVTControlCharacters(String(text).slice(0, 2048))
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ");
  const chars = Array.from(clean);
  return chars.length > width ? chars.slice(0, width - 1).join("") + "…" : clean;
}

function draw(output, screen, index, preview) {
  const { step, title, subtitle, items, empty } = screen;
  const width = Math.max(10, (output.columns || 80) - 1);
  const height = Math.max(1, (output.rows || 24) - 8);
  const first = Math.max(0, Math.min(index - Math.floor(height / 2), items.length - height));
  const color = (code, s) => process.env.NO_COLOR !== undefined ? s : `\x1b[${code}m${s}\x1b[0m`;
  const rows = [
    color("1;36", line(`Turnweave   ${step}/3   ${title}`, width)),
    color("2", line(subtitle, width)), "",
  ];
  if (!items.length) rows.push(line(empty, width));
  for (let i = first; i < Math.min(first + height, items.length); i++) {
    const item = items[i];
    const number = String(i + 1).padStart(String(items.length).length);
    const row = line(`${i === index ? "›" : " "} ${number}. ${item.label}`, width);
    rows.push(i === index ? color("1;36", row) : item.disabled ? color("2", row) : row);
  }
  const current = items[index];
  rows.push("", line(current?.detail ?? "", width), line(preview ?? current?.hint ?? "", width));
  const help = screen.filtering ? ["↑↓ move", "Enter select", "Esc clear", "Ctrl+C quit"] : [
    items.length ? `↑↓ move   Enter ${step === 3 ? "open" : "select"}` : "",
    screen.search && items.length ? "/ filter" : "", screen.preview && items.length ? "p preview" : "",
    screen.refresh ? "r reload" : "", step > 1 ? "Esc back" : "", "q quit",
  ].filter(Boolean);
  rows.push(color("2", line(help.join("   "), width)));
  output.write("\x1b[H\x1b[J" + rows.join("\r\n"));
  return height;
}

export const REFRESH = Symbol("refresh");

async function pick(output, keys, screen) {
  const all = screen.items.map((item, i) => i);
  let visible = all;
  let index = screen.index ?? 0;
  let preview = null;
  let query = null;
  let notice = null;
  for (;;) {
    const items = visible === all ? screen.items : visible.map(i => screen.items[i]);
    const current = visible[index];
    const view = query === null ? screen : {
      ...screen, items, subtitle: `Filter  /${query}▏    ${items.length} of ${all.length}`,
      empty: "No matching session. Press Esc to clear the filter.", filtering: true,
    };
    const height = draw(output, view, index, notice ?? preview);
    const { done, value } = await keys.next();
    if (done) throw cancelled;
    const [char, key] = value;
    if (!key) continue;
    notice = null;
    if (key.ctrl && ["c", "d"].includes(key.name)) throw cancelled;
    if (query !== null) {
      const was = query;
      if (key.name === "escape") query = null;
      else if (key.name === "backspace") query = Array.from(query).slice(0, -1).join("");
      else if (key.ctrl && key.name === "u") query = "";
      else if (char && !key.ctrl && !key.meta && !/[\p{Cc}\p{Cf}]/u.test(char)) {
        query = (query + char).slice(0, 96);
      }
      if (query !== was) {
        visible = query ? all.filter(i => screen.items[i].search.includes(query.toLowerCase())) : all;
        index = Math.max(0, visible.indexOf(current));
        preview = null;
        continue;
      }
    } else {
      if (key.name === "q") throw cancelled;
      if (["escape", "backspace", "left"].includes(key.name)) return null;
      if (screen.search && char === "/") { query = ""; preview = null; continue; }
      if (screen.refresh && key.name === "r") return REFRESH;
    }
    const count = visible.length;
    if (!count) continue;
    const old = index;
    switch (key.name) {
      case "up": case "k": index = (index + count - 1) % count; break;
      case "down": case "j": index = (index + 1) % count; break;
      case "home": index = 0; break;
      case "end": index = count - 1; break;
      case "pageup": index = Math.max(0, index - height); break;
      case "pagedown": index = Math.min(count - 1, index + height); break;
      case "p":
        if (screen.preview) {
          if (preview === null) draw(output, view, index, "Reading local preview…");
          preview = preview === null ? screen.preview(current) : null;
        }
        break;
      case "t": screen.toggle?.(current); break;
      case "enter": case "return":
        if (!items[index].disabled) return current;
        notice = "Unavailable. Select another agent or press Esc.";
        break;
      default:
        if (/^[1-9]$/.test(key.name) && Number(key.name) <= count) index = Number(key.name) - 1;
    }
    if (old !== index) preview = null;
  }
}

// Keep a single stream of keypresses across all three screens. Release the
// terminal before spawning any agent, including on errors and cancellation.
export async function withPicker(interact, { input = process.stdin, output = process.stdout } = {}) {
  if (!input.isTTY || !output.isTTY || !input.setRawMode) {
    throw new TurnweaveError("turnweave session needs an interactive terminal. Use turnweave sessions <agent> --json in scripts.");
  }
  const raw = !!input.isRaw;
  const flowing = input.readableFlowing === true;
  emitKeypressEvents(input);
  const keys = on(input, "keypress");
  const stop = () => input.emit("keypress", "", { name: "c", ctrl: true });
  const resize = () => input.emit("keypress", "", { name: "resize" });
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  try {
    for (const signal of signals) process.once(signal, stop);
    input.once("end", stop).once("close", stop);
    output.on("resize", resize);
    input.setRawMode(true);
    input.resume();
    output.write("\x1b[?1049h\x1b[?25l\x1b[?7l");
    return await interact(screen => pick(output, keys, screen));
  } catch (error) {
    if (error !== cancelled) throw error;
    return null;
  } finally {
    for (const signal of signals) process.off(signal, stop);
    input.off("end", stop).off("close", stop);
    output.off("resize", resize);
    await keys.return();
    if (!flowing) input.pause();
    if (!input.destroyed) input.setRawMode(raw);
    output.write("\x1b[0m\x1b[?7h\x1b[?25h\x1b[?1049l");
  }
}
