const initSqlJs = require('sql.js');
const fs = require('fs');
const path = require('path');

let SQL = null;
let db = null;
let dbFilePath = null;

// The single-value attribute dimensions that the user can pick per media.
// "type" is no longer here — it is detected automatically on import (image/gif/video).
// "work" and "author" have been removed.
const ATTR_DIMENSIONS = ['subject', 'style'];
const ATTR_DEFAULT_NAME = '未分类';
// Every ordered group carries this tag automatically; splitting removes it.
const GROUP_TAG_NAME = '有序组';

let attrDefaults = {};

const SCHEMA = `
CREATE TABLE IF NOT EXISTS media (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  original_name TEXT NOT NULL,
  original_path TEXT,
  encrypted_path TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('image','gif','video','group')),
  phash TEXT NOT NULL,
  width INTEGER,
  height INTEGER,
  duration REAL,
  file_size INTEGER NOT NULL,
  imported_at INTEGER NOT NULL,
  -- Children of an ordered group point at it via group_id; group_pos is their order
  group_id INTEGER,
  group_pos INTEGER
);

CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  parent_id INTEGER,
  -- Same name is allowed under different parents, but not twice under one parent
  UNIQUE (name, parent_id)
);

-- Single-valued attributes: subject / style
CREATE TABLE IF NOT EXISTS attr_values (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dimension TEXT NOT NULL,
  name TEXT NOT NULL,
  UNIQUE (dimension, name)
);

CREATE TABLE IF NOT EXISTS media_tags (
  media_id INTEGER NOT NULL,
  tag_id INTEGER NOT NULL,
  PRIMARY KEY (media_id, tag_id),
  FOREIGN KEY (media_id) REFERENCES media(id) ON DELETE CASCADE,
  FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_media_type ON media(type);
CREATE INDEX IF NOT EXISTS idx_media_imported ON media(imported_at DESC);
CREATE INDEX IF NOT EXISTS idx_media_tags_media ON media_tags(media_id);
CREATE INDEX IF NOT EXISTS idx_media_tags_tag ON media_tags(tag_id);
`;

async function initDatabase(filePath) {
  if (SQL === null) {
    // Locate the WASM file shipped with sql.js
    const wasmPath = path.join(path.dirname(require.resolve('sql.js')), 'sql-wasm.wasm');
    SQL = await initSqlJs({
      locateFile: () => wasmPath,
    });
  }

  dbFilePath = filePath;
  if (fs.existsSync(filePath)) {
    const data = fs.readFileSync(filePath);
    db = new SQL.Database(data);
  } else {
    db = new SQL.Database();
  }
  db.run(SCHEMA);

  // Migration: older libraries lack original_path and the attribute columns
  const columns = [];
  const infoStmt = db.prepare('PRAGMA table_info(media)');
  while (infoStmt.step()) columns.push(infoStmt.getAsObject().name);
  infoStmt.free();
  if (!columns.includes('original_path')) {
    db.run('ALTER TABLE media ADD COLUMN original_path TEXT');
  }
  for (const dim of ATTR_DIMENSIONS) {
    const col = `attr_${dim}_id`;
    if (!columns.includes(col)) {
      db.run(`ALTER TABLE media ADD COLUMN ${col} INTEGER`);
    }
  }

  // Recovery: a prior migration may have left _media_old behind (crash mid-run).
  // If the live 'media' table is missing but _media_old is there, resume.
  const recovCheck = db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('media','_media_old') ORDER BY name"
  );
  const recovTables = [];
  while (recovCheck.step()) recovTables.push(recovCheck.getAsObject().name);
  recovCheck.free();
  if (recovTables.includes('_media_old') && !recovTables.includes('media')) {
    db.run('ALTER TABLE _media_old RENAME TO media');
  }

  // Migration: media.type must also accept 'group', and groups need two extra
  // columns (group_id on children, group_pos for their order). sql.js doesn't
  // support ALTER COLUMN / DROP CONSTRAINT, so rebuild via copy-to-temp.
  // CRITICALLY we copy the OLD column list explicitly: SELECT * would assign
  // values positionally and mismatch a new table declared in a different order.
  const mediaCheckStmt = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='media'");
  let mediaSql = null;
  if (mediaCheckStmt.step()) mediaSql = mediaCheckStmt.getAsObject().sql;
  mediaCheckStmt.free();
  if (mediaSql && !mediaSql.includes("'group'")) {
    // Read the EXACT column order of the live table
    const colInfo = db.prepare('PRAGMA table_info(media)');
    const oldCols = [];
    while (colInfo.step()) oldCols.push(colInfo.getAsObject().name);
    colInfo.free();
    const colList = oldCols.join(', ');

    db.run('BEGIN TRANSACTION');
    db.run('ALTER TABLE media RENAME TO _media_old');
    // Superset of every column any previous version may have created
    db.run(`CREATE TABLE media (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      original_name TEXT NOT NULL,
      encrypted_path TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('image','gif','video','group')),
      phash TEXT NOT NULL,
      width INTEGER,
      height INTEGER,
      duration REAL,
      file_size INTEGER NOT NULL,
      imported_at INTEGER NOT NULL,
      original_path TEXT,
      attr_type_id INTEGER,
      attr_work_id INTEGER,
      attr_author_id INTEGER,
      attr_subject_id INTEGER,
      attr_style_id INTEGER,
      group_id INTEGER,
      group_pos INTEGER
    )`);
    db.run(`INSERT INTO media (${colList}) SELECT ${colList} FROM _media_old`);
    db.run('DROP TABLE _media_old');
    db.run('COMMIT');
  }

  // Databases created before grouping existed still lack these columns
  const groupCols = [];
  const groupInfo = db.prepare('PRAGMA table_info(media)');
  while (groupInfo.step()) groupCols.push(groupInfo.getAsObject().name);
  groupInfo.free();
  if (!groupCols.includes('group_id')) db.run('ALTER TABLE media ADD COLUMN group_id INTEGER');
  if (!groupCols.includes('group_pos')) db.run('ALTER TABLE media ADD COLUMN group_pos INTEGER');
  db.run('CREATE INDEX IF NOT EXISTS idx_media_group ON media(group_id)');

  // Migration: older tag tables lack the parent_id column used for hierarchy
  const tagColumns = [];
  const tagInfo = db.prepare('PRAGMA table_info(tags)');
  while (tagInfo.step()) tagColumns.push(tagInfo.getAsObject().name);
  tagInfo.free();
  if (!tagColumns.includes('parent_id')) {
    db.run('ALTER TABLE tags ADD COLUMN parent_id INTEGER');
  }

  // Migration: the original schema declared name as globally UNIQUE, which
  // prevented the same child tag name from existing under two different
  // parents. Rebuild the table with UNIQUE(name, parent_id).
  const tagSqlStmt = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='tags'");
  let tagSql = null;
  if (tagSqlStmt.step()) tagSql = tagSqlStmt.getAsObject().sql;
  tagSqlStmt.free();
  if (tagSql && tagSql.includes('name TEXT UNIQUE')) {
    db.run('BEGIN TRANSACTION');
    db.run(`CREATE TABLE tags_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      parent_id INTEGER,
      UNIQUE (name, parent_id)
    )`);
    db.run('INSERT INTO tags_new (id, name, parent_id) SELECT id, name, parent_id FROM tags');
    db.run('DROP TABLE tags');
    db.run('ALTER TABLE tags_new RENAME TO tags');
    db.run('COMMIT');
  }

  // Migration: GIF used to be stored as type='image' with mime 'image/gif'.
  // Promote them to type='gif' now that GIF is a first-class type.
  db.run("UPDATE media SET type = 'gif' WHERE mime_type = 'image/gif' AND type = 'image'");

  // Migration: drop old attribute dimensions (type/work/author). sql.js cannot
  // ALTER TABLE DROP COLUMN, so we null the references and delete the values.
  // 新库根本没有这些列，必须先检测再 UPDATE，否则会报「no such column」。
  db.run("DELETE FROM attr_values WHERE dimension IN ('type','work','author')");
  if (columns.includes('attr_type_id')) {
    db.run('UPDATE media SET attr_type_id = NULL WHERE attr_type_id IS NOT NULL');
  }
  if (columns.includes('attr_work_id')) {
    db.run('UPDATE media SET attr_work_id = NULL WHERE attr_work_id IS NOT NULL');
  }
  if (columns.includes('attr_author_id')) {
    db.run('UPDATE media SET attr_author_id = NULL WHERE attr_author_id IS NOT NULL');
  }

  saveDb();
  ensureAttrDefaults();
  return db;
}

function saveDb() {
  if (!db || !dbFilePath) return;
  const data = db.export();
  fs.writeFileSync(dbFilePath, Buffer.from(data));
}

function getDb() {
  if (!db) throw new Error('Database not initialized');
  return db;
}

// ---- Media operations ----

function insertMedia(media) {
  const attrs = media.attrs || {};
  const stmt = db.prepare(
    `INSERT INTO media (original_name, original_path, encrypted_path, mime_type, type, phash, width, height, duration, file_size, imported_at,
                        attr_subject_id, attr_style_id)
     VALUES (@original_name, @original_path, @encrypted_path, @mime_type, @type, @phash, @width, @height, @duration, @file_size, @imported_at,
             @attr_subject_id, @attr_style_id)`
  );
  stmt.run({
    '@original_name': media.original_name,
    '@original_path': media.original_path ?? null,
    '@encrypted_path': media.encrypted_path,
    '@mime_type': media.mime_type,
    '@type': media.type,
    '@phash': media.phash,
    '@width': media.width ?? null,
    '@height': media.height ?? null,
    '@duration': media.duration ?? null,
    '@file_size': media.file_size,
    '@imported_at': media.imported_at,
    '@attr_subject_id': attrs.subject ?? attrDefaults.subject ?? null,
    '@attr_style_id': attrs.style ?? attrDefaults.style ?? null,
  });
  stmt.free();
  const idStmt = db.prepare('SELECT last_insert_rowid() AS id');
  idStmt.step();
  const row = idStmt.getAsObject();
  idStmt.free();
  saveDb();
  return row.id;
}

function getAllMedia() {
  const stmt = db.prepare('SELECT * FROM media ORDER BY imported_at DESC');
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function getMediaById(id) {
  const stmt = db.prepare('SELECT * FROM media WHERE id = ?');
  stmt.bind([id]);
  let row = null;
  if (stmt.step()) row = stmt.getAsObject();
  stmt.free();
  return row;
}

function updateEncryptedPath(id, newPath) {
  db.run('UPDATE media SET encrypted_path = ? WHERE id = ?', [newPath, id]);
  saveDb();
}

// Update the stored metadata after a video has been re-encoded.
function updateMediaFile(id, { encrypted_path: encPath, file_size: fileSize, mime_type: mimeType }) {
  db.run(
    'UPDATE media SET encrypted_path = ?, file_size = ?, mime_type = ? WHERE id = ?',
    [encPath, fileSize, mimeType, id]
  );
  saveDb();
}

// ---- Ordered groups ----
// A group is a media row with type='group'; its children point back through
// group_id and are ordered by group_pos. Children are hidden from the library
// while grouped, and inherit the group's tags when the group is split.

function getGroupItems(groupId) {
  const stmt = db.prepare(
    'SELECT * FROM media WHERE group_id = ? ORDER BY group_pos ASC, id ASC'
  );
  stmt.bind([Number(groupId)]);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

// Insert the group row, bind the children in order and move the tags over.
function insertOrderedGroup(children, tagIds) {
  const totalSize = children.reduce((sum, m) => sum + (m.file_size || 0), 0);
  const stmt = db.prepare(
    `INSERT INTO media (original_name, original_path, encrypted_path, mime_type, type, phash, width, height, duration, file_size, imported_at,
                        attr_subject_id, attr_style_id)
     VALUES (@original_name, @original_path, @encrypted_path, @mime_type, @type, @phash, @width, @height, @duration, @file_size, @imported_at,
             @attr_subject_id, @attr_style_id)`
  );
  stmt.run({
    '@original_name': `组 · ${children.length} 项`,
    '@original_path': null,
    '@encrypted_path': '',
    '@mime_type': 'application/x-group',
    '@type': 'group',
    '@phash': '',
    '@width': null,
    '@height': null,
    '@duration': null,
    '@file_size': totalSize,
    '@imported_at': Date.now(),
    // A group inherits its attributes from its first child
    '@attr_subject_id': children[0].attr_subject_id ?? null,
    '@attr_style_id': children[0].attr_style_id ?? null,
  });
  stmt.free();
  const idStmt = db.prepare('SELECT last_insert_rowid() AS id');
  idStmt.step();
  const groupId = idStmt.getAsObject().id;
  idStmt.free();

  children.forEach((m, index) => {
    db.run('UPDATE media SET group_id = ?, group_pos = ? WHERE id = ?', [groupId, index, m.id]);
  });

  // The group carries the given tags plus the group marker. Children stop
  // owning tags while grouped so tag counts stay accurate.
  const allTagIds = new Set(tagIds);
  allTagIds.add(createTag(GROUP_TAG_NAME));
  for (const tagId of allTagIds) {
    db.run('INSERT OR IGNORE INTO media_tags (media_id, tag_id) VALUES (?, ?)', [groupId, tagId]);
  }
  for (const m of children) {
    db.run('DELETE FROM media_tags WHERE media_id = ?', [m.id]);
  }
  return groupId;
}

// Build a group from the given media ids, preserving their given order.
// Returns the new group row, or null if fewer than two eligible items.
function createGroup(ids) {
  const list = (ids || [])
    .map((id) => getMediaById(id))
    .filter((m) => m && m.type !== 'group' && !m.group_id);
  if (list.length < 2) return null;

  const tagIds = new Set();
  for (const m of list) {
    for (const t of getTagsForMedia(m.id)) tagIds.add(t.id);
  }
  const groupId = insertOrderedGroup(list, tagIds);
  saveDb();
  return getMediaById(groupId);
}

// Merge the selection into order: one group + media appends the media to that
// group; two or more groups collapse into a new group. Selection order is
// preserved, as is every group's inner order.
function mergeGroups(ids) {
  const units = (ids || []).map((id) => getMediaById(id)).filter(Boolean);
  const groups = units.filter((u) => u.type === 'group');
  if (groups.length === 0) return null;

  // One group: append the selected plain media, keep the group row (and its
  // id/tags/position in the library) untouched.
  if (groups.length === 1) {
    const group = groups[0];
    const existing = getGroupItems(group.id);
    const seen = new Set(existing.map((m) => m.id));
    const added = [];
    for (const unit of units) {
      if (unit.type !== 'group' && !unit.group_id && !seen.has(unit.id)) {
        seen.add(unit.id);
        added.push(unit);
      }
    }
    if (added.length === 0) return null;

    let pos = existing.length;
    for (const m of added) {
      db.run('UPDATE media SET group_id = ?, group_pos = ? WHERE id = ?', [group.id, pos, m.id]);
      pos += 1;
    }
    // The added media bring their tags into the group, then stop owning them
    for (const m of added) {
      for (const t of getTagsForMedia(m.id)) {
        db.run('INSERT OR IGNORE INTO media_tags (media_id, tag_id) VALUES (?, ?)', [group.id, t.id]);
      }
      db.run('DELETE FROM media_tags WHERE media_id = ?', [m.id]);
    }
    const totalSize = existing.concat(added).reduce((sum, m) => sum + (m.file_size || 0), 0);
    db.run('UPDATE media SET file_size = ?, original_name = ? WHERE id = ?', [
      totalSize,
      `组 · ${existing.length + added.length} 项`,
      group.id,
    ]);
    saveDb();
    return getMediaById(group.id);
  }

  const children = [];
  const tagIds = new Set();
  for (const unit of units) {
    if (unit.type === 'group') {
      for (const child of getGroupItems(unit.id)) children.push(child);
      for (const t of getTagsForMedia(unit.id)) tagIds.add(t.id);
    } else if (!unit.group_id) {
      children.push(unit);
      for (const t of getTagsForMedia(unit.id)) tagIds.add(t.id);
    }
  }
  if (children.length < 2) return null;

  const groupId = insertOrderedGroup(children, tagIds);
  // The old group rows are no longer needed; their children now point at the
  // merged group, so deleting the rows directly must not release anyone.
  for (const g of groups) {
    db.run('DELETE FROM media_tags WHERE media_id = ?', [g.id]);
    db.run('DELETE FROM media WHERE id = ?', [g.id]);
  }
  saveDb();
  return getMediaById(groupId);
}

// Dissolve a group: children are released in order, each receiving all of the
// group's tags except the "有序组" marker. Returns the released ids.
function splitGroup(groupId) {
  const group = getMediaById(groupId);
  if (!group || group.type !== 'group') return null;
  const children = getGroupItems(groupId);
  const groupTagId = createTag(GROUP_TAG_NAME);
  const tagIds = getTagsForMedia(groupId)
    .map((t) => t.id)
    .filter((id) => id !== groupTagId);

  for (const child of children) {
    for (const tagId of tagIds) {
      db.run('INSERT OR IGNORE INTO media_tags (media_id, tag_id) VALUES (?, ?)', [child.id, tagId]);
    }
    if (groupTagId) {
      db.run('DELETE FROM media_tags WHERE media_id = ? AND tag_id = ?', [child.id, groupTagId]);
    }
    db.run('UPDATE media SET group_id = NULL, group_pos = NULL WHERE id = ?', [child.id]);
  }
  db.run('DELETE FROM media_tags WHERE media_id = ?', [groupId]);
  db.run('DELETE FROM media WHERE id = ?', [groupId]);
  saveDb();
  return children.map((c) => c.id);
}

// Persist a new order for a group's children (ids in display order).
function setGroupOrder(groupId, orderedIds) {
  const gid = Number(groupId);
  const ids = (orderedIds || []).map(Number);
  if (!gid || ids.length === 0) return false;
  ids.forEach((id, index) => {
    db.run('UPDATE media SET group_pos = ? WHERE id = ? AND group_id = ?', [index, id, gid]);
  });
  saveDb();
  return true;
}

function deleteMedia(ids) {
  if (!Array.isArray(ids) || ids.length === 0) return;
  const placeholders = ids.map(() => '?').join(',');
  // Deleting a group must not orphan (and thus permanently hide) its children
  db.run(`UPDATE media SET group_id = NULL, group_pos = NULL WHERE group_id IN (${placeholders})`, ids);
  db.run(`DELETE FROM media WHERE id IN (${placeholders})`, ids);
  db.run(`DELETE FROM media_tags WHERE media_id IN (${placeholders})`, ids);
  saveDb();
}

// ---- Attribute operations ----

function findAttrValue(dimension, name) {
  const stmt = db.prepare('SELECT id FROM attr_values WHERE dimension = ? AND name = ?');
  stmt.bind([dimension, name]);
  let id = null;
  if (stmt.step()) id = stmt.getAsObject().id;
  stmt.free();
  return id;
}

function createAttrValue(dimension, name) {
  if (!ATTR_DIMENSIONS.includes(dimension)) return null;
  const trimmed = (name || '').trim();
  if (!trimmed) return null;
  const existing = findAttrValue(dimension, trimmed);
  if (existing) return existing;
  db.run('INSERT INTO attr_values (dimension, name) VALUES (?, ?)', [dimension, trimmed]);
  const stmt = db.prepare('SELECT last_insert_rowid() AS id');
  stmt.step();
  const id = stmt.getAsObject().id;
  stmt.free();
  saveDb();
  return id;
}

// Make sure every dimension has its default value, and backfill legacy rows.
function ensureAttrDefaults() {
  const defaults = {};
  for (const dim of ATTR_DIMENSIONS) {
    defaults[dim] = createAttrValue(dim, ATTR_DEFAULT_NAME);
    db.run(`UPDATE media SET attr_${dim}_id = ? WHERE attr_${dim}_id IS NULL`, [defaults[dim]]);
  }
  attrDefaults = defaults;
  saveDb();
  return defaults;
}

function getAttrDefaults() {
  return attrDefaults;
}

// Update one or more attribute dimensions for a set of media rows.
function updateMediaAttrs(mediaIds, attrs) {
  if (!Array.isArray(mediaIds) || mediaIds.length === 0) return false;
  const dims = ATTR_DIMENSIONS.filter(
    (d) => attrs && attrs[d] !== undefined && attrs[d] !== null
  );
  if (dims.length === 0) return false;
  const placeholders = mediaIds.map(() => '?').join(',');
  for (const dim of dims) {
    db.run(`UPDATE media SET attr_${dim}_id = ? WHERE id IN (${placeholders})`, [
      attrs[dim],
      ...mediaIds,
    ]);
  }
  saveDb();
  return true;
}

function renameAttrValue(id, newName) {
  const name = (newName || '').trim();
  if (!name) return false;
  db.run('UPDATE attr_values SET name = ? WHERE id = ?', [name, id]);
  saveDb();
  return true;
}

function deleteAttrValue(id) {
  const numId = Number(id);
  const stmt = db.prepare('SELECT dimension FROM attr_values WHERE id = ?');
  stmt.bind([numId]);
  if (!stmt.step()) { stmt.free(); return false; }
  const dim = stmt.getAsObject().dimension;
  stmt.free();

  const defId = attrDefaults[dim];
  if (numId === defId) return false; // the default value cannot be removed

  // Reassign any media using this value to the default, then drop the value
  db.run(`UPDATE media SET attr_${dim}_id = ? WHERE attr_${dim}_id = ?`, [defId, numId]);
  db.run('DELETE FROM attr_values WHERE id = ?', [numId]);
  saveDb();
  return true;
}

function listAttrValues() {
  const result = {};
  for (const dim of ATTR_DIMENSIONS) {
    const stmt = db.prepare(`
      SELECT v.id, v.name, COUNT(m.id) AS count
      FROM attr_values v
      LEFT JOIN media m ON m.attr_${dim}_id = v.id AND m.group_id IS NULL
      WHERE v.dimension = ?
      GROUP BY v.id, v.name
      ORDER BY v.name ASC
    `);
    stmt.bind([dim]);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    result[dim] = rows;
  }
  return result;
}

// ---- Tag operations ----

function listTags() {
  const stmt = db.prepare(`
    SELECT t.id, t.name, t.parent_id, COUNT(mt.media_id) AS count
    FROM tags t LEFT JOIN media_tags mt ON t.id = mt.tag_id
    GROUP BY t.id, t.name, t.parent_id
    ORDER BY t.name ASC
  `);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function createTag(name, parentId = null) {
  name = (name || '').trim();
  if (!name) return null;
  const pid = parentId === null || parentId === undefined || parentId === '' ? null : Number(parentId);
  // Uniqueness is per (name, parent), so the same child name can exist under
  // different parents but never twice under the same one.
  const existing = pid === null
    ? db.prepare('SELECT id FROM tags WHERE name = ? AND parent_id IS NULL')
    : db.prepare('SELECT id FROM tags WHERE name = ? AND parent_id = ?');
  existing.bind(pid === null ? [name] : [name, pid]);
  if (existing.step()) {
    const r = existing.getAsObject();
    existing.free();
    return r.id;
  }
  existing.free();
  db.run('INSERT INTO tags (name, parent_id) VALUES (?, ?)', [name, pid]);
  const idStmt = db.prepare('SELECT last_insert_rowid() AS id');
  idStmt.step();
  const row = idStmt.getAsObject();
  idStmt.free();
  saveDb();
  return row.id;
}

function renameTag(id, name) {
  name = (name || '').trim();
  if (!name) return false;
  try {
    db.run('UPDATE tags SET name = ? WHERE id = ?', [name, id]);
    saveDb();
    return true;
  } catch {
    // Renaming into a name that already exists under the same parent
    return false;
  }
}

function deleteTag(id) {
  // Promote children to this tag's parent so the hierarchy is preserved
  const stmt = db.prepare('SELECT parent_id FROM tags WHERE id = ?');
  stmt.bind([id]);
  let parent = null;
  if (stmt.step()) parent = stmt.getAsObject().parent_id;
  stmt.free();
  db.run('UPDATE tags SET parent_id = ? WHERE parent_id = ?', [parent || null, id]);
  db.run('DELETE FROM tags WHERE id = ?', [id]);
  db.run('DELETE FROM media_tags WHERE tag_id = ?', [id]);
  saveDb();
}

// Return all ancestor tag ids (parent, grandparent, ...) of a tag.
function getAncestorIds(tagId) {
  const ancestors = [];
  const seen = new Set([tagId]);
  let current = tagId;
  while (current) {
    const stmt = db.prepare('SELECT parent_id FROM tags WHERE id = ?');
    stmt.bind([current]);
    let parent = null;
    if (stmt.step()) parent = stmt.getAsObject().parent_id;
    stmt.free();
    if (!parent || seen.has(parent)) break;
    seen.add(parent);
    ancestors.push(parent);
    current = parent;
  }
  return ancestors;
}

function getTagsForMedia(mediaId) {
  const stmt = db.prepare(`
    SELECT t.id, t.name FROM tags t
    JOIN media_tags mt ON t.id = mt.tag_id
    WHERE mt.media_id = ?
    ORDER BY t.name ASC
  `);
  stmt.bind([mediaId]);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

// tagRefs may contain a numeric tag id (preferred, disambiguates same-named
// tags under different parents) or a tag name (created on the fly).
function addTagsToMedia(mediaIds, tagRefs) {
  const tagIds = [];
  for (const ref of tagRefs) {
    let id = null;
    if (typeof ref === 'number') {
      const stmt = db.prepare('SELECT id FROM tags WHERE id = ?');
      stmt.bind([ref]);
      if (stmt.step()) id = stmt.getAsObject().id;
      stmt.free();
    } else {
      id = createTag(ref);
    }
    if (id !== null && id !== undefined) tagIds.push(id);
  }
  // Selecting a child tag also applies every ancestor tag
  const allIds = new Set(tagIds);
  for (const id of tagIds) {
    for (const ancestor of getAncestorIds(id)) allIds.add(ancestor);
  }
  for (const mediaId of mediaIds) {
    for (const tagId of allIds) {
      db.run(
        'INSERT OR IGNORE INTO media_tags (media_id, tag_id) VALUES (?, ?)',
        [mediaId, tagId]
      );
    }
  }
  saveDb();
}

function removeTagFromMedia(mediaIds, tagId) {
  const placeholders = mediaIds.map(() => '?').join(',');
  db.run(
    `DELETE FROM media_tags WHERE tag_id = ? AND media_id IN (${placeholders})`,
    [tagId, ...mediaIds]
  );
  saveDb();
}

// ---- Filtered media list (tag ids + attribute values + media type) ----

function listMedia({ tagIds = [], attrs = {}, type = null, excludeTagIds = [], excludeAttrs = {} } = {}) {
  const dims = ATTR_DIMENSIONS.filter((d) => attrs[d]);
  const attrClauses = dims.map((d) => `m.attr_${d}_id = ?`);
  const attrParams = dims.map((d) => attrs[d]);
  // Grouped children are represented by their group, never listed directly
  const extraClauses = [...attrClauses, 'm.group_id IS NULL'];
  const extraParams = [...attrParams];
  if (type) {
    extraClauses.push('m.type = ?');
    extraParams.push(type);
  }
  // 排除过滤：不显示带有任意指定 tag / 属性值的媒体
  const exDims = ATTR_DIMENSIONS.filter((d) => excludeAttrs[d]);
  for (const d of exDims) {
    extraClauses.push(`m.attr_${d}_id IS NOT ?`);
    extraParams.push(excludeAttrs[d]);
  }
  if (excludeTagIds && excludeTagIds.length > 0) {
    const ph = excludeTagIds.map(() => '?').join(',');
    extraClauses.push(`m.id NOT IN (SELECT media_id FROM media_tags WHERE tag_id IN (${ph}))`);
    extraParams.push(...excludeTagIds);
  }
  // A group's cover is always its first child. Returning the child id lets the
  // grid change the image URL when reordering changes which child comes first.
  const groupCols = `(SELECT COUNT(*) FROM media c WHERE c.group_id = m.id) AS item_count,
    (SELECT c.id FROM media c WHERE c.group_id = m.id ORDER BY c.group_pos ASC, c.id ASC LIMIT 1) AS cover_id,
    (SELECT c.type FROM media c WHERE c.group_id = m.id ORDER BY c.group_pos ASC, c.id ASC LIMIT 1) AS cover_type`;

  if (!tagIds || tagIds.length === 0) {
    const stmt = db.prepare(`SELECT m.*, ${groupCols} FROM media m WHERE ${extraClauses.join(' AND ')} ORDER BY m.imported_at DESC`);
    stmt.bind(extraParams);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    return rows;
  }

  const placeholders = tagIds.map(() => '?').join(',');
  // Media that match every attribute filter AND have ALL selected tags
  const stmt = db.prepare(`
    SELECT m.*, ${groupCols} FROM media m
    JOIN media_tags mt ON m.id = mt.media_id
    WHERE ${[...extraClauses, `mt.tag_id IN (${placeholders})`].join(' AND ')}
    GROUP BY m.id
    HAVING COUNT(DISTINCT mt.tag_id) = ?
    ORDER BY m.imported_at DESC
  `);
  stmt.bind([...extraParams, ...tagIds, tagIds.length]);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function listTypeCounts() {
  const stmt = db.prepare('SELECT type, COUNT(*) AS count FROM media WHERE group_id IS NULL GROUP BY type');
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function listMediaByTags(tagIds) {
  return listMedia({ tagIds });
}

module.exports = {
  initDatabase,
  saveDb,
  getDb,
  insertMedia,
  getAllMedia,
  getMediaById,
  updateEncryptedPath,
  updateMediaFile,
  deleteMedia,
  getGroupItems,
  createGroup,
  splitGroup,
  mergeGroups,
  setGroupOrder,
  GROUP_TAG_NAME,
  ATTR_DIMENSIONS,
  createAttrValue,
  listAttrValues,
  getAttrDefaults,
  updateMediaAttrs,
  renameAttrValue,
  deleteAttrValue,
  listMedia,
  listTypeCounts,
  listTags,
  createTag,
  renameTag,
  deleteTag,
  getTagsForMedia,
  addTagsToMedia,
  removeTagFromMedia,
  listMediaByTags,
};
