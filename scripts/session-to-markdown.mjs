// Turns a Claude Code session file (.jsonl) into a readable Markdown transcript:
// the user's own messages and Claude's replies, without tool calls, tool output or system notes.
import fs from 'node:fs';
import readline from 'node:readline';

const [src, out] = process.argv.slice(2);
const rl = readline.createInterface({ input: fs.createReadStream(src, 'utf8'), crlfDelay: Infinity });
const parts = ['# Family Tree Conversation Transcript\n\n> User messages and Claude replies, without tool calls or technical output. Generated automatically from the session file.\n'];
let last = '';
let users = 0;
let replies = 0;
const clean = (t) => t
  .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
  .replace(/<ide_selection>[\s\S]*?<\/ide_selection>/g, '')
  .replace(/<ide_opened_file>[\s\S]*?<\/ide_opened_file>/g, '')
  .replace(/<pasted_content[^>]*>/g, '\n> (pasted text)\n').replace(/<\/pasted_content[^>]*>/g, '')
  .trim();
const day = (ts) => (ts ? ts.slice(0, 16).replace('T', ' ') : '');

for await (const line of rl) {
  if (!line.trim()) continue;
  let m;
  try { m = JSON.parse(line); } catch { continue; }
  if (m.isSidechain || m.isMeta || !m.message) continue;
  const content = m.message.content;
  if (m.type === 'user') {
    if (m.origin?.kind && m.origin.kind !== 'human') continue;
    const texts = typeof content === 'string' ? [content] : (content ?? []).filter((b) => b.type === 'text').map((b) => b.text);
    const text = clean(texts.join('\n'));
    if (!text || /^<(command|local-command|task-notification)/.test(text) || text.includes('This session is being continued from a previous conversation')) continue;
    parts.push(`\n---\n\n## User · ${day(m.timestamp)}\n\n${text}\n`);
    last = 'user';
    users++;
  } else if (m.type === 'assistant') {
    const texts = (Array.isArray(content) ? content : []).filter((b) => b.type === 'text').map((b) => clean(b.text)).filter(Boolean);
    if (!texts.length) continue;
    if (last !== 'assistant') { parts.push('\n### Claude\n'); replies++; }
    parts.push(`\n${texts.join('\n\n')}\n`);
    last = 'assistant';
  }
}
fs.writeFileSync(out, parts.join(''), 'utf8');
console.log(`${users} messages, ${replies} replies -> ${out}`);
