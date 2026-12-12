/**
 * Tests for the staff roster importer's pure helpers.
 *
 * The privileged-role rules are the reason this file exists. An uploaded CSV is
 * not an authorisation to create an administrator, and the first draft of
 * `mapRoles` had two bugs that would have shipped:
 *
 *   - `department: 'General'` (the default department on every roster without a
 *     department column) mapped to **GM**, so a file of technicians became
 *     management;
 *   - `'HOD Fiber'` split into `hod` + `fiber`, matched a null placeholder on
 *     the first token, and lost the department half of the role.
 *
 * Both are pinned below so they cannot come back.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mapRoles,
  deriveUsername,
  parseStatus,
  generateTemporaryPassword,
  PRIVILEGED_STAFF_ROLES,
  STAFF_ROLES
} from '../../server/services/staffImport.js';

test('role text maps onto the permission vocabulary', () => {
  assert.deepEqual(mapRoles('Fiber', 'Fiber Operations').roles, ['Fiber']);
  assert.deepEqual(mapRoles('NOC', 'Network Operations').roles, ['NOC']);
  assert.deepEqual(mapRoles('Accounting', 'Commercial').roles, ['Accounting']);
  assert.deepEqual(mapRoles('Customer Care', '').roles, ['Customer Service']);
});

test('multi-word and separator-heavy role cells keep every role', () => {
  const { roles } = mapRoles('Fiber; Sales', 'Commercial');
  assert.deepEqual(roles.sort(), ['Fiber', 'Sales']);
  // The header of a real roster: HOD Fiber must stay one role, not fall back to
  // a bare "hod" token that matches nothing.
  assert.deepEqual(mapRoles('HOD Fiber', 'Fiber Operations').roles, ['HOD Fiber']);
  assert.deepEqual(mapRoles('HOD NOC', 'Network Operations').roles, ['HOD NOC']);
});

test('a free-text or department cell never confers a privileged role', () => {
  // The regression: 'General' is the default *department*, and it used to map
  // straight to GM.
  assert.ok(!mapRoles('', 'General').roles.some((role) => PRIVILEGED_STAFF_ROLES.has(role)));
  assert.ok(!mapRoles('Technician', 'General').roles.some((role) => PRIVILEGED_STAFF_ROLES.has(role)));

  // An explicit privileged role in the file is stripped and reported, so an
  // administrator can grant it deliberately instead.
  const elevated = mapRoles('Management;Dev;Admin', 'Platform');
  assert.ok(!elevated.roles.some((role) => PRIVILEGED_STAFF_ROLES.has(role)));
  assert.deepEqual(elevated.demoted.sort(), ['Admin', 'Dev', 'Management']);
});

test('every returned role is one the permission checks understand', () => {
  const samples = ['Fiber', 'HR', 'Sales', 'Inventory', 'Customer Service', 'Dev', 'Admin', '', 'nonsense department'];
  for (const sample of samples) {
    for (const role of mapRoles(sample, sample).roles) {
      assert.ok(STAFF_ROLES.has(role), `${role} came from ${JSON.stringify(sample)}`);
    }
  }
});

test('an empty or unusable role cell still yields a usable account', () => {
  // Without at least one role the account could sign in and see nothing, which
  // reads as a broken deployment rather than a restricted user.
  const roles = mapRoles('', '').roles;
  assert.equal(roles.length, 1);
  assert.ok(STAFF_ROLES.has(roles[0]));
});

test('unmapped role text is reported rather than silently discarded', () => {
  const { roles, unmapped } = mapRoles('Chief Vibes Officer', '');
  assert.deepEqual(unmapped.sort(), ['chief', 'officer', 'vibes']);
  assert.equal(roles.length, 1);
});

test('usernames are derived from e-mail, then name, and stay legal', () => {
  assert.equal(deriveUsername('Synthetic Browser Administrator', 'browser-e2e-admin@example.test'), 'browser-e2e-admin');
  assert.equal(deriveUsername('John Hizaki', ''), 'john.hizaki');
  // Accents and punctuation must not leak into a login name.
  assert.equal(deriveUsername('Àmaka Okonkwo', ''), 'amaka.okonkwo');
  // Every derivation satisfies the account-creation rule.
  for (const name of ['J', 'X', 'A Very Long Name With Many Words In It Indeed']) {
    assert.match(deriveUsername(name, ''), /^[a-z0-9._-]{3,64}$/);
  }
});

test('generated passwords are strong, unambiguous, and different', () => {
  const passwords = new Set();
  for (let index = 0; index < 50; index += 1) passwords.add(generateTemporaryPassword());
  assert.equal(passwords.size, 50, 'no repeats across 50 draws');
  for (const password of passwords) {
    assert.match(password, /^[A-HJ-NP-Z2-9]{12}$/);
    // No look-alike characters: these are read off a screen and typed.
    assert.ok(!/[O0Il1]/.test(password), `${password} contains a look-alike character`);
  }
});

test('account status is read, and an unknown value defaults to active', () => {
  assert.equal(parseStatus('Active').active, true);
  assert.equal(parseStatus('').active, true);
  assert.equal(parseStatus('Suspended').active, false);
  assert.equal(parseStatus('Resigned').active, false);
  // A status we do not understand must not silently disable a real employee.
  const unknown = parseStatus('On study leave');
  assert.equal(unknown.active, true);
  assert.equal(unknown.recognised, false);
});
