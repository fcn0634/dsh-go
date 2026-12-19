// What a seat may bring with it when it joins a room by binding an existing session.
// A history note is written into the room log as a `say` with `carry` metadata; the whole
// imported text (the full transcript or the compressed view) stays in the room's folder on
// the host that read it, like attachments do, and is fetched with `room-carry`.
export const HISTORY_KINDS = ['messages', 'tools', 'reasoning'];
export const MAX_CARRY_BYTES = 16 * 1024 * 1024;
export const MAX_CARRY_SAY = 3_600;

export function cleanHistoryText(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n').trim();
}
const line = value => String(value ?? '').replace(/\s+/g, ' ').trim();
const str = value => (typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value));
const partText = (parts, wanted) => (Array.isArray(parts) ? parts : [])
  .filter(part => part && part.type === wanted && typeof (part.text ?? part.content) === 'string')
  .map(part => part.text ?? part.content)
  .join('\n');

function contentOf(event) {
  const data = event?.data ?? {}, message = data.message ?? event?.message ?? {}, value = data.content ?? event?.content ?? message.content ?? event?.blocks;
  return Array.isArray(value) ? value : [];
}
function textParts(parts) {
  if (!Array.isArray(parts)) return str(parts);
  return parts.filter(part => part && (part.type === 'text' || part.type === undefined) && typeof (part.text ?? part.content) === 'string')
    .map(part => part.text ?? part.content).join('\n');
}

/** The parts of a session's events worth carrying, in their own order, with both naming schemes. */
export function collectHistory(events) {
  const items = [], calls = new Map();
  for (const event of Array.isArray(events) ? events : []) {
    if (!event || typeof event !== 'object') continue;
    if (event.parentCallId !== undefined) continue;
    const type = String(event.type ?? '').replaceAll('.', '/');
    const data = event.data ?? {};
    if (type === 'user/message') {
      const content = contentOf(event);
      const text = cleanHistoryText(data.text ?? event.text ?? textParts(content));
      if (text) items.push({ kind: 'messages', role: 'user', text });
      continue;
    }
    if (type === 'assistant/message') {
      const content = contentOf(event);
      const blocks = content.length ? content : (Array.isArray(event.blocks) ? event.blocks : []);
      const thinking = partText(blocks, 'reasoning') || partText(blocks, 'thinking');
      const said = partText(blocks, 'text') || cleanHistoryText(data.text ?? event.text);
      if (cleanHistoryText(thinking)) items.push({ kind: 'reasoning', text: cleanHistoryText(thinking) });
      if (cleanHistoryText(said)) items.push({ kind: 'messages', role: 'assistant', text: cleanHistoryText(said) });
      continue;
    }
    if (type === 'tool/call') {
      const name = str(data.name ?? event.name ?? event.toolName) || 'tool';
      const input = cleanHistoryText(data.arguments ?? event.argsJson ?? event.arguments ?? event.input ?? '');
      const id = str(data.callId ?? event.callId ?? event.id ?? `call-${items.length}`);
      const item = { kind: 'tools', name, input, output: '', callId: id };
      items.push(item);
      calls.set(id, item);
      continue;
    }
    if (type === 'tool/result') {
      const message = data.message ?? event.message ?? {};
      const blocks = contentOf(event).length ? contentOf(event) : (Array.isArray(message.content) ? message.content : (Array.isArray(event.blocks) ? event.blocks : []));
      const text = cleanHistoryText(textParts(blocks) || event.text || event.output || message.text || '');
      const id = str(data.toolCallId ?? event.toolCallId ?? event.callId ?? message.toolCallId ?? message.source?.callId ?? '');
      const known = id && calls.get(id);
      if (known) known.output = text;
      else if (text) items.push({ kind: 'tools', name: str(data.name ?? event.name) || 'tool', input: '', output: text });
    }
  }
  return items;
}

export function countHistory(items, kinds = HISTORY_KINDS) {
  const counts = { messages: 0, tools: 0, reasoning: 0 };
  for (const item of items) if (kinds.includes(item.kind) && Object.hasOwn(counts, item.kind)) counts[item.kind] += 1;
  return counts;
}

export function selectedHistory(items, kinds = HISTORY_KINDS) {
  return items.filter(item => kinds.includes(item.kind));
}

/** Every chosen item, whole; one JSON object a line. */
export function fullHistoryText(items, kinds = HISTORY_KINDS) {
  return selectedHistory(items, kinds)
    .map(item => JSON.stringify(item.kind === 'messages' ? { kind: item.kind, role: item.role, text: item.text }
      : item.kind === 'tools' ? { kind: item.kind, name: item.name, input: item.input, output: item.output }
      : { kind: item.kind, text: item.text }))
    .join('\n') + '\n';
}

function excerpt(text, limit) {
  const flat = line(text);
  return flat.length > limit ? `${flat.slice(0, Math.max(0, limit - 1)).trimEnd()}…` : flat;
}
function renderLines(items, kinds, caps) {
  const out = [];
  for (const item of selectedHistory(items, kinds)) {
    if (item.kind === 'messages') out.push(`${item.role === 'user' ? 'User' : 'Assistant'}: ${excerpt(item.text, caps.messages)}`);
    else if (item.kind === 'reasoning') out.push(`Thinking: ${excerpt(item.text, caps.reasoning)}`);
    else {
      const input = excerpt(item.input, Math.floor(caps.tools / 2));
      const output = excerpt(item.output, Math.ceil(caps.tools / 2));
      out.push(`Tool ${item.name}: ${input}${output ? ` -> ${output}` : ''}`.trim());
    }
  }
  return out;
}

/**
 * A compressed view that keeps every chosen item: nothing older is dropped first. When even
 * very short excerpts go over the room message budget, the whole view stays in the carry file
 * and only the start of it is put in the room message.
 */
export function digestHistoryText(items, kinds = HISTORY_KINDS) {
  const counts = countHistory(items, kinds);
  const chosen = selectedHistory(items, kinds);
  if (chosen.length === 0) return { text: '', counts, inline: true };
  const header = `Earlier conversation (compressed): ${counts.messages} messages, ${counts.tools} tool records, ${counts.reasoning} reasoning blocks.`;
  const base = { messages: 220, tools: 110, reasoning: 120 };
  let scale = 1, lines = renderLines(items, kinds, base);
  const budget = MAX_CARRY_BYTES > MAX_CARRY_SAY ? MAX_CARRY_SAY - header.length - 2 : 1;
  while (lines.join('\n').length > budget && scale > 0.08) {
    scale *= 0.85;
    lines = renderLines(items, kinds, {
      messages: Math.max(16, Math.round(base.messages * scale)),
      tools: Math.max(16, Math.round(base.tools * scale)),
      reasoning: Math.max(16, Math.round(base.reasoning * scale)),
    });
  }
  const text = `${header}\n\n${lines.join('\n')}`;
  return { text, counts, inline: text.length <= MAX_CARRY_SAY };
}

/** The words that go into the room record, within one room message. The whole view is in the file. */
export function carrySay(mode, itemText, counts, inline = true) {
  if (mode === 'full') return `Earlier conversation attached in full: ${counts.messages} messages, ${counts.tools} tool records, ${counts.reasoning} reasoning blocks. Open the imported history for all of it.`;
  if (itemText.length <= MAX_CARRY_SAY) return itemText;
  const cut = itemText.slice(0, MAX_CARRY_SAY - 120).trimEnd();
  return `${cut}\n… (the rest of this compressed history is in the attached imported history${inline ? '' : '; it was too long to fit in one room message'})`;
}

export function historyKinds(raw) {
  if (!Array.isArray(raw)) return [...HISTORY_KINDS];
  const wanted = raw.filter(kind => HISTORY_KINDS.includes(kind));
  return wanted.length > 0 ? [...new Set(wanted)] : [...HISTORY_KINDS];
}

export function historyMode(raw) {
  return raw === 'off' || raw === 'full' ? raw : 'digest';
}

export function historyChoice(raw) {
  if (raw === false || raw === 'off' || raw?.mode === 'off') return { mode: 'off', kinds: [...HISTORY_KINDS] };
  if (raw === undefined || raw === null) return { mode: 'digest', kinds: [...HISTORY_KINDS] };
  return { mode: raw.mode === 'full' ? 'full' : 'digest', kinds: historyKinds(raw.kinds) };
}
