const db = require('../db');

// Both the HTTP editor and the admin tool store skill assignments by name.
// Commit the catalog change and both rosters together.
const updateSkill = db.transaction((existing, { name, description, instructions, templates = existing.templates }) => {
  db.prepare('UPDATE skills SET name=?, description=?, instructions=?, templates=?, updated_at=unixepoch() WHERE id=?')
    .run(name, description, instructions, templates, existing.id);
  if (name === existing.name) return;

  for (const table of ['agents', 'staff_profiles']) {
    const update = db.prepare(`UPDATE ${table} SET skills=?, updated_at=unixepoch() WHERE id=?`);
    for (const row of db.prepare(`SELECT id, skills FROM ${table} WHERE skills != '[]'`).all()) {
      let skills;
      try { skills = JSON.parse(row.skills); } catch { continue; }
      if (!Array.isArray(skills) || !skills.includes(existing.name)) continue;
      // A deleted skill can leave its name in the roster. Avoid duplicates
      // when that name is used again.
      const next = new Set(skills.map(skill => skill === existing.name ? name : skill));
      update.run(JSON.stringify([...next]), row.id);
    }
  }
});

module.exports = { updateSkill };
