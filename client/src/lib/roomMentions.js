// Pure @mention autocomplete helpers shared by RoomPage and unit tests.

// Detect an active @mention token immediately before the caret.
export function detectMentionQuery(text, cursorPos) {
  const before = String(text || '').slice(0, cursorPos ?? String(text || '').length);
  const match = before.match(/(^|\s)@([^\s@\n]{0,30})$/);
  if (!match) return null;
  const query = match[2];
  const start = before.length - query.length - 1; // index of '@'
  return { start, end: before.length, query };
}

export function buildMentionTag(member, allMembers = []) {
  const fullName = String(member?.name || '').trim();
  const firstName = fullName.split(/\s+/)[0] || fullName;
  const sameFirst = allMembers.filter(
    m => String(m.name || '').trim().split(/\s+/)[0]?.toLowerCase() === firstName.toLowerCase(),
  );
  return sameFirst.length > 1 ? `@${fullName}` : `@${firstName}`;
}

export function insertMentionText(text, mentionMatch, tag) {
  const raw = String(text || '');
  const prefix = raw.slice(0, mentionMatch.start);
  const suffix = raw.slice(mentionMatch.end);
  const inserted = `${tag} `;
  return {
    nextText: `${prefix}${inserted}${suffix}`,
    nextCursor: prefix.length + inserted.length,
  };
}
