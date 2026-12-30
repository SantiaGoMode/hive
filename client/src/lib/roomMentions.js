// Pure @mention autocomplete and parsing helpers shared by RoomPage and unit tests.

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

// Mirror server/lib/rooms.js parseMentionedMemberIds so the Room composer footer
// reflects live @mentions accurately before the user hits Enter.
export function parseMentionedMembers(text, members = []) {
  const raw = String(text || '');
  if (!raw.includes('@') || !members.length) return [];
  const lower = raw.toLowerCase();

  const firstNameCounts = new Map();
  for (const m of members) {
    const first = String(m.name || '').trim().toLowerCase().split(/\s+/)[0];
    if (first && first.length >= 2) {
      firstNameCounts.set(first, (firstNameCounts.get(first) || 0) + 1);
    }
  }

  const candidates = [];
  for (const m of members) {
    const fullName = String(m.name || '').trim().toLowerCase();
    if (!fullName) continue;
    if (fullName.length >= 2) candidates.push({ member: m, token: fullName, isFull: true });
    const firstName = fullName.split(/\s+/)[0];
    if (firstName && firstName !== fullName && firstName.length >= 2 && firstNameCounts.get(firstName) === 1) {
      candidates.push({ member: m, token: firstName, isFull: false });
    }
  }

  candidates.sort((a, b) => b.token.length - a.token.length || (a.isFull ? -1 : 1));

  const claimed = [];
  const matchedById = new Map();
  const overlapsClaimed = (start, end) => claimed.some(([s, e]) => start < e && end > s);

  for (const cand of candidates) {
    const needle = `@${cand.token}`;
    let idx = lower.indexOf(needle);
    while (idx !== -1) {
      const end = idx + needle.length;
      const beforeOk = idx === 0 || !/[a-z0-9_]/i.test(lower[idx - 1]);
      const afterChar = lower[end];
      const afterOk = !afterChar || !/[a-z0-9_-]/i.test(afterChar);
      if (beforeOk && afterOk && !overlapsClaimed(idx, end)) {
        claimed.push([idx, end]);
        const prev = matchedById.get(cand.member.id);
        if (!prev || idx < prev.index) matchedById.set(cand.member.id, { member: cand.member, index: idx });
      }
      idx = lower.indexOf(needle, idx + 1);
    }
  }

  return [...matchedById.values()]
    .sort((a, b) => a.index - b.index)
    .map(item => item.member);
}
