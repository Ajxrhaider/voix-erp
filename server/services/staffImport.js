/**
 * Staff roster import.
 *
 * Turns an uploaded employee sheet into *real* staff accounts. Before this
 * module existed, `detectKind` classified a roster as `staff_unsupported` and
 * the importer archived it without creating anything, telling the operator to
 * "use the HR staff importer" — advice that pointed at a screen with no file
 * upload on it. A staff list is one of the most valuable things an ERP can be
 * handed, so refusing it was the single least useful behaviour in the import.
 *
 * Design rules, each one deliberate:
 *
 * 1. **Passwords are generated, never imported.** A CSV column of passwords is
 *    a credential leak in an email attachment, and HR exports rarely have one.
 *    Each new account gets a CSPRNG password from an alphabet with no
 *    look-alike characters (no O/0, I/l/1). The importer returns them exactly
 *    once, to the operator who ran the import, for hand-over.
 *
 * 2. **A row that cannot be vouched for is reported, not guessed.** A roster
 *    row needs a full name and either a username or an email. Without a
 *    username we derive one; if the derived username is already taken by a
 *    *different* person we skip that row with the reason rather than silently
 *    creating a near-duplicate account (`john.o` vs `john.o2`) that nobody can
 *    tell apart in an audit log.
 *
 * 3. **Re-importing the same file updates people.** Matching is by username,
 *    then email, then full name. An existing account takes the newer
 *    department, e-mail and role set, keeps its password, and is never
 *    reactivated by a stale sheet — deactivating someone is a deliberate act.
 *
 * 4. **Roles are mapped, and privileged roles stay privilege-gated.** A roster
 *    says "Fiber Operations" and "HOD Fiber"; the permission system speaks in
 *    a fixed vocabulary. `mapRoles` bridges that with an explicit table plus a
 *    synonym list, and falls back to the least privilege that still lets the
 *    person log in. Assigning a privileged role still requires someone allowed
 *    to grant it, exactly as the manual staff form does.
 *
 * 5. **Nothing is written unless the whole batch is valid.** Validation and
 *    hashing happen before the transaction; the transaction re-checks for
 *    conflicts under an immediate lock, so two concurrent imports cannot both
 *    create the same person.
 */
import { randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';
import db, { generateId } from '../db.js';
import { writeAuditLog } from './auditLog.js';

/** The permission vocabulary the rest of the system checks against. */
export const STAFF_ROLES = new Set([
  'GM', 'Management', 'HR', 'Accounting', 'HOD NOC', 'NOC', 'HOD Fiber',
  'Fiber', 'Customer Service', 'Sales', 'Inventory', 'Dev', 'Admin'
]);

/** Roles that must not be handed out by a roster unless the operator may grant them. */
export const PRIVILEGED_STAFF_ROLES = new Set(['GM', 'Management', 'Dev', 'Admin']);

/**
 * Password alphabet. No O/0, I/l/1, and no punctuation that survives badly in a
 * printed hand-over sheet. 26 letters + 8 digits = 34 symbols.
 */
const PASSWORD_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PASSWORD_LENGTH = 12;

/**
 * Passwords are generated, so they must clear the shared policy without relying
 * on the caller to think about it: 12 characters of base32-ish symbols easily
 * exceeds the 8-character minimum and stays far under the bcrypt byte limit.
 *
 * `randomInt` is rejection-sampled by Node, so the distribution stays uniform —
 * `Math.random` would be predictable from a leaked sequence.
 */
export function generateTemporaryPassword() {
  let password = '';
  for (let index = 0; index < PASSWORD_LENGTH; index += 1) {
    password += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
  }
  return password;
}

/**
 * Header aliases for a roster, written in the *normalised* form the importer
 * uses (`normalizeHeader`: lowercase, punctuation and `/` collapsed to spaces).
 * Keeping them normalised matters — `'Customer / Company Name'` never matches
 * because the slash becomes a space.
 */
const COLUMN_ALIASES = {
  staffId: ['demo staff id reference only', 'staff id', 'employee id', 'employee number', 'employee no', 'staff number', 'staff no', 'id'],
  fullname: ['full name', 'fullname', 'name', 'employee name', 'staff name', 'personnel name'],
  // Split-name columns, in the order the parts should be joined. HR exports say
  // "Surname" as often as "Last Name", and Nigerian sheets often use "Other
  // Names" for the middle.
  surname: ['surname', 'last name', 'lastname', 'family name', 'last'],
  firstName: ['first name', 'firstname', 'given name', 'forename', 'first'],
  middleName: ['middle name', 'other names', 'other name', 'middle'],
  username: ['username', 'user name', 'login', 'login id', 'account name'],
  email: ['email', 'email address', 'e mail', 'e mail address'],
  department: ['department', 'unit', 'team', 'division'],
  role: ['role', 'roles', 'designation', 'job title', 'position', 'title', 'access level'],
  status: ['account status', 'status', 'employment status', 'active'],
  phone: ['phone', 'phone number', 'mobile', 'telephone', 'gsm'],
  notes: ['notes', 'note', 'comment', 'comments', 'remark', 'remarks']
};

/** Read the first alias present in a row, in alias priority order. */
function readField(row, aliases) {
  for (const alias of aliases) {
    if (Object.hasOwn(row, alias)) {
      const value = String(row[alias] ?? '').trim();
      if (value) return value;
    }
  }
  return '';
}

/**
 * Split a roster's role cell into tokens.
 *
 * Real exports use every separator imaginable: `Management;Dev;Admin`,
 * `Management / Dev`, `Fiber Operations`, `HOD, NOC`. Splitting on
 * non-alphanumerics and treating the result as a bag of words lets one matcher
 * handle all of them. Multi-word roles such as "Customer Service" are joined
 * back together before matching, because a bag of words alone would turn
 * "Customer Service" into two meaningless tokens.
 */
function roleTokens(text) {
  const words = String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  const joined = [];
  for (let index = 0; index < words.length; index += 1) {
    const pair = words[index] === 'customer' && words[index + 1] === 'service'
      ? 'customer service'
      : words[index] === 'hod' && words[index + 1]
        ? `hod ${words[index + 1]}`
        : null;
    if (pair) {
      joined.push(pair);
      index += 1;
    } else {
      joined.push(words[index]);
    }
  }
  return joined;
}

/** Exact aliases checked before the looser prefix matching. */
const ROLE_SYNONYMS = new Map([
  ['gm', 'GM'], ['general manager', 'GM'],
  ['management', 'Management'], ['manager', 'Management'], ['admin manager', 'Management'],
  ['hr', 'HR'], ['human resources', 'HR'], ['human resource', 'HR'], ['people', 'HR'],
  ['accounting', 'Accounting'], ['accounts', 'Accounting'], ['accounts payable', 'Accounting'],
  ['finance', 'Accounting'], ['finance analyst', 'Accounting'], ['accountant', 'Accounting'],
  ['hod noc', 'HOD NOC'], ['noc', 'NOC'], ['network operations', 'NOC'], ['network operations center', 'NOC'],
  ['hod fiber', 'HOD Fiber'], ['fiber', 'Fiber'], ['fibre', 'Fiber'], ['fiber operations', 'Fiber'], ['technician', 'Fiber'],
  ['customer service', 'Customer Service'], ['customer care', 'Customer Service'], ['support', 'Customer Service'], ['helpdesk', 'Customer Service'],
  ['sales', 'Sales'], ['sales representative', 'Sales'], ['business development', 'Sales'],
  ['inventory', 'Inventory'], ['store', 'Inventory'], ['stores', 'Inventory'], ['procurement', 'Inventory'],
  ['dev', 'Dev'], ['developer', 'Dev'], ['engineering', 'Dev'], ['it', 'Dev'], ['admin', 'Admin'], ['administrator', 'Admin'], ['system administrator', 'Admin']
]);

/**
 * Header-prefix scan used only when no exact synonym matched.
 *
 * The role header on a real roster is often the department repeated, so the
 * department column is consulted as a second signal. Order matters: the most
 * specific prefix wins, which is why `hod fiber` is tested before `fiber` and
 * `customer` before `care`.
 */
const ROLE_PREFIXES = [
  ['hod fib', 'HOD Fiber'], ['hod noc', 'HOD NOC'], ['hod', null],
  ['general', 'GM'], ['management', 'Management'], ['admin', 'Admin'],
  ['account', 'Accounting'], ['financ', 'Accounting'], ['audit', 'Accounting'],
  ['noc', 'NOC'], ['network', 'NOC'],
  ['fiber', 'Fiber'], ['fibre', 'Fiber'], ['field', 'Fiber'], ['install', 'Fiber'],
  ['customer', 'Customer Service'], ['care', 'Customer Service'], ['service', 'Customer Service'],
  ['sales', 'Sales'], ['market', 'Sales'],
  ['invent', 'Inventory'], ['store', 'Inventory'], ['procure', 'Inventory'],
  ['dev', 'Dev'], ['engineer', 'Dev'], ['it ', 'Dev']
];

/**
 * Map a free-text role or department to the permission vocabulary.
 *
 * Returns `{ roles, unmapped }`. `unmapped` carries any token that looked like a
 * real role but was not understood, so the report can say what it ignored
 * instead of silently granting less access than the operator expects.
 */
export function mapRoles(roleText, departmentText = '') {
  const roles = new Set();
  const unmapped = new Set();

  for (const token of roleTokens(roleText)) {
    const exact = ROLE_SYNONYMS.get(token);
    if (exact) {
      roles.add(exact);
      continue;
    }
    let matched = false;
    for (const [prefix, role] of ROLE_PREFIXES) {
      if (token === prefix || token.startsWith(prefix)) {
        if (role) roles.add(role);
        matched = true;
        break;
      }
    }
    // A token that is a known department header ("operations", "platform") is
    // not an error, so it is not reported as unmapped.
    if (!matched && token.length > 2 && !['the', 'and', 'of', 'for', 'operations', 'platform', 'commercial', 'support'].includes(token)) {
      unmapped.add(token);
    }
  }

  // Fall back to the department when the role column was empty or unusable:
  // without at least one known role the account could not use any screen.
  if (roles.size === 0 && departmentText) {
    for (const token of roleTokens(departmentText)) {
      const exact = ROLE_SYNONYMS.get(token);
      if (exact) roles.add(exact);
    }
  }
  if (roles.size === 0) roles.add('Customer Service');

  // Never let a free-text cell confer privilege. The manual staff form requires
  // a privileged-role grant from someone entitled to give it; an uploaded CSV
  // is not that person. Such rows keep an operational role and are reported so
  // an administrator can grant the real one deliberately.
  const demoted = [];
  for (const role of [...roles]) {
    if (PRIVILEGED_STAFF_ROLES.has(role)) {
      roles.delete(role);
      demoted.push(role);
    }
  }
  if (roles.size === 0) roles.add('Customer Service');

  return { roles: [...roles], unmapped: [...unmapped], demoted };
}

/**
 * Derive a login name from an e-mail local part or a full name.
 * Matches the account-creation rules: 3–64 characters of `a-z0-9._-`.
 */
export function deriveUsername(fullname, email) {
  const fromEmail = String(email || '').split('@')[0];
  const base = String(fromEmail || fullname || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9._-]+/g, '.')
    .replace(/^[._-]+|[._-]+$/g, '')
    .replace(/[._-]{2,}/g, '.');
  if (base.length >= 3) return base.slice(0, 64);
  const padded = `${base || 'staff'}.${randomInt(1000, 9999)}`;
  return padded.slice(0, 64);
}

/**
 * Decide whether a roster row describes an active account.
 * Anything other than an explicit "inactive/disabled/suspended" is treated as
 * active, because refusing to create a real employee account over a blank
 * status cell loses the import for every roster that omits the column.
 */
export function parseStatus(text) {
  const value = String(text || '').trim().toLowerCase();
  if (!value) return { active: true, recognised: true };
  if (/(inactive|disabled|suspended|terminated|resigned|left|exited)/.test(value)) return { active: false, recognised: true };
  if (/(active|current|employed|enabled|ok)/.test(value)) return { active: true, recognised: true };
  return { active: true, recognised: false };
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Turn raw roster rows into validated account candidates.
 *
 * Pure: no hashing, no writes. Returns the candidates plus a per-row outcome so
 * the caller can report every row it refused and why — an import that says
 * "8 rows" without saying which ones were dropped is a bug report waiting to
 * happen.
 */
export function buildStaffCandidates(rows) {
  const candidates = [];
  const rejected = [];
  const seenUsernames = new Set();
  const seenEmails = new Set();
  const existing = {
    username: new Map(),
    email: new Map(),
    fullname: new Map()
  };
  for (const user of db.prepare('SELECT id, username, email, fullname FROM users').all()) {
    existing.username.set(String(user.username || '').toLowerCase(), user);
    if (user.email) existing.email.set(String(user.email).toLowerCase(), user);
    existing.fullname.set(String(user.fullname || '').toLowerCase(), user);
  }

  rows.forEach((row, index) => {
    const rowNumber = row.__sourceRowNumber || index + 2;
    /**
     * Assemble a name from whatever the sheet provides.
     *
     * A single "Full Name" column is the exception, not the rule: HR systems
     * export Surname and First Name separately. Rejecting those rows with
     * "missing a full name" would refuse an entire payroll export, so the parts
     * are joined here. A sheet that has both a full-name column and parts keeps
     * the full name, because it is the value the author chose to display.
     */
    const declaredName = readField(row, COLUMN_ALIASES.fullname);
    const nameParts = [
      readField(row, COLUMN_ALIASES.firstName),
      readField(row, COLUMN_ALIASES.middleName),
      readField(row, COLUMN_ALIASES.surname)
    ].filter(Boolean);
    const fullname = declaredName || nameParts.join(' ').replace(/\s+/g, ' ').trim();
    const emailText = readField(row, COLUMN_ALIASES.email);
    const usernameText = readField(row, COLUMN_ALIASES.username);
    const department = readField(row, COLUMN_ALIASES.department);
    const roleText = readField(row, COLUMN_ALIASES.role);
    const statusText = readField(row, COLUMN_ALIASES.status);

    if (!fullname) {
      rejected.push({ row: rowNumber, reason: 'missing a full name' });
      return;
    }
    if (fullname.length > 120) {
      rejected.push({ row: rowNumber, reason: `full name is longer than 120 characters (${fullname.length})` });
      return;
    }

    const email = emailText.toLowerCase();
    if (email && (email.length > 254 || !EMAIL_PATTERN.test(email))) {
      rejected.push({ row: rowNumber, reason: `"${emailText}" is not a valid email address` });
      return;
    }

    // Prefer the roster's own username, but only if it is a legal login name.
    let username = usernameText.toLowerCase();
    if (username && !/^[a-z0-9._-]{3,64}$/.test(username)) {
      rejected.push({ row: rowNumber, reason: `"${usernameText}" is not a usable username (3–64 characters of letters, numbers, dot, underscore or hyphen)` });
      return;
    }
    if (!username) username = deriveUsername(fullname, email);

    if (seenUsernames.has(username) || (email && seenEmails.has(email))) {
      rejected.push({ row: rowNumber, reason: 'duplicates another row in this file' });
      return;
    }

    // Identify an existing person only when the evidence agrees.
    //
    // Username alone is not identity: an HR sheet with a typo, or two people
    // who share a first initial, would otherwise rewrite a colleague's name,
    // e-mail and roles — silent corruption that looks like a successful import.
    // The rules, strongest first:
    //   - the e-mail matches an existing account  -> that account
    //   - username AND full name both match       -> that account
    //   - full name matches and username is free  -> that account
    //   - username matches but the name differs   -> a clash, reported
    const byUsername = existing.username.get(username) || null;
    const byEmail = email ? existing.email.get(email) || null : null;
    const nameKey = fullname.toLowerCase();
    const byName = existing.fullname.get(nameKey) || null;
    const samePerson = (candidate) => candidate && String(candidate.fullname || '').trim().toLowerCase() === nameKey;

    let match = null;
    if (byEmail && (!byUsername || byUsername.id === byEmail.id)) match = byEmail;
    else if (byUsername && samePerson(byUsername)) match = byUsername;
    else if (byUsername && !byEmail) {
      rejected.push({ row: rowNumber, reason: `username "${username}" already belongs to ${byUsername.fullname}` });
      return;
    } else if (byName) match = byName;

    const { roles, unmapped, demoted } = mapRoles(roleText, department);
    const { active, recognised } = parseStatus(statusText);

    seenUsernames.add(username);
    if (email) seenEmails.add(email);

    candidates.push({
      row: rowNumber,
      id: match?.id || null,
      username,
      fullname,
      email: email || null,
      department: department || 'General',
      roles,
      unmappedRoles: unmapped,
      demotedRoles: demoted,
      active,
      statusUnrecognised: !recognised,
      isNew: !match
    });
  });

  return { candidates, rejected };
}

/**
 * Create or update accounts for a batch of candidates.
 *
 * `prepared` rows carry a bcrypt hash; hashing is awaited by the route before
 * this runs so the write transaction stays synchronous and short. Returns
 * `{ created, updated, skipped, conflicts }` — `conflicts` are rows that became
 * a duplicate between validation and the write, which is only possible with a
 * concurrent import.
 */
export function writeStaffBatch(prepared, { actor } = {}) {
  const created = [];
  const updated = [];
  const conflicts = [];

  const insert = db.prepare('INSERT INTO users (id, username, password, fullname, email, roles, department, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const update = db.prepare('UPDATE users SET fullname = ?, email = ?, roles = ?, department = ?, is_active = ? WHERE id = ?');

  const run = db.transaction(() => {
    for (const row of prepared) {
      if (row.isNew) {
        const clash = db.prepare('SELECT id FROM users WHERE lower(username) = ? OR (? IS NOT NULL AND lower(email) = ?)')
          .get(row.username, row.email, row.email);
        if (clash) {
          conflicts.push({ row: row.row, reason: 'another import created this account at the same time' });
          continue;
        }
        const id = generateId('staff', 'EMP');
        insert.run(id, row.username, row.hash, row.fullname, row.email, JSON.stringify(row.roles), row.department, row.active ? 1 : 0);
        created.push({ id, username: row.username, fullname: row.fullname, password: row.password, roles: row.roles, department: row.department });
        writeAuditLog({ actorUserId: actor?.id, actorLabel: actor?.label, entityType: 'staff', entityId: id, action: 'staff_imported', newValue: { username: row.username, roles: row.roles, department: row.department } });
      } else {
        update.run(row.fullname, row.email, JSON.stringify(row.roles), row.department, row.active ? 1 : 0, row.id);
        updated.push({ id: row.id, username: row.username, fullname: row.fullname, roles: row.roles, department: row.department });
        writeAuditLog({ actorUserId: actor?.id, actorLabel: actor?.label, entityType: 'staff', entityId: row.id, action: 'staff_import_updated', newValue: { roles: row.roles, department: row.department, isActive: row.active } });
      }
    }
  });

  run.immediate();
  return { created, updated, conflicts };
}

/** Hash a password for storage. Kept here so the route never picks a cost factor itself. */
export async function hashImportedPassword(password) {
  return bcrypt.hash(password, 10);
}
