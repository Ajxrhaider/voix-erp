/**
 * Field operations forms (Forms A / B / D)
 *
 * The reference folder in Drive holds three paper forms the field teams still
 * fill by hand:
 *
 * - **Form A — Work Plan**: the morning plan: which ticket each team takes,
 *   the tools/materials they carry, the nature of the job and the labour needed.
 * - **Form B — Maintenance Work Order**: the sheet the team carries into the
 *   field: ticket IDs, job locations, and the materials/tools issued with the
 *   requested and received quantity and the two signatures (assigned by /
 *   issued by).
 * - **Form D — Daily Activities**: the end-of-day return: per-ticket activities,
 *   teammates, the material movement table (cable, routers, patch cords,
 *   pigtails, connectors, FATs, closures), completion/pending notes, challenges
 *   and the closing time with team-lead approval.
 *
 * Everything both the browser and the API need lives here so the printable
 * sheet, the stored record and the validation cannot drift apart. The module is
 * deliberately free of I/O: it takes plain objects and returns plain objects.
 */

/** Roles allowed to read the field forms (mirrors the API). */
export const FIELD_OPS_VIEW_ROLES = [
  'Fiber', 'HOD Fiber', 'NOC', 'HOD NOC', 'Customer Service',
  'Management', 'GM', 'Dev'
];

/** Roles allowed to create/correct a form. */
export const FIELD_OPS_MANAGE_ROLES = [
  'Fiber', 'HOD Fiber', 'NOC', 'HOD NOC', 'Management', 'GM', 'Dev'
];

/** Team-lead (or supervisor) sign-off roles for Form D. */
export const FIELD_OPS_APPROVE_ROLES = ['HOD Fiber', 'Management', 'GM', 'Dev'];

/** Longest free-text field accepted from a form; keeps a paste from bloating a row. */
export const MAX_FIELD_TEXT = 1000;
/** Longest single-line value (names, ticket numbers, locations). */
export const MAX_FIELD_LINE = 160;
/** Upper bound on any quantity/number a team can report. */
export const MAX_FIELD_QUANTITY = 1_000_000;

/**
 * The material movement table printed on Form D. `key` is the storage key, so
 * renaming a label never breaks a saved form.
 */
export const DAILY_ACTIVITY_MATERIALS = [
  { key: 'fibre_cable_used', label: 'Fibre cable used', unit: 'm' },
  { key: 'cable_retrieved', label: 'Retrieved cables', unit: 'm' },
  { key: 'cable_laid_new', label: 'New cables laid', unit: 'm' },
  { key: 'routers_installed', label: 'Routers installed', unit: 'qty' },
  { key: 'patch_cords', label: 'Patch cords', unit: 'qty' },
  { key: 'pigtails', label: 'Pigtails', unit: 'qty' },
  { key: 'connectors', label: 'Connectors', unit: 'qty' },
  { key: 'fat_units', label: 'FAT boxes', unit: 'qty' },
  { key: 'closures_new', label: 'New closures', unit: 'qty' },
  { key: 'closures_retrieved', label: 'Old closures retrieved', unit: 'qty' }
];

/** Job natures printed on Form B so the tick boxes are consistent everywhere. */
export const WORK_ORDER_NATURES = [
  { key: 'maintenance', label: 'Maintenance' },
  { key: 'repair', label: 'Repair' },
  { key: 'deployment', label: 'Deployment / Onboarding' }
];

/** Trim, collapse whitespace and cap a value that must be one line. */
export function cleanLine(value, maximum = MAX_FIELD_LINE) {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, maximum);
}

/**
 * Trim a multi-line value but keep the author's line breaks: field notes are
 * often bulleted and the printed sheet should preserve them.
 */
export function cleanBlock(value, maximum = MAX_FIELD_TEXT) {
  return String(value ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim()
    .slice(0, maximum);
}

/** Strict `YYYY-MM-DD`, rejecting impossible calendar dates such as 2026-02-30. */
export function validFieldDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) return null;
  return value;
}

/**
 * A non-negative quantity. Blank/absent means "nothing to report" and becomes
 * `0`; anything negative, fractional or non-numeric returns `null` so the
 * caller can report a validation error instead of silently dropping it.
 */
export function fieldQuantity(value) {
  if (value === undefined || value === null || value === '') return 0;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_FIELD_QUANTITY) return null;
  return Math.round(parsed * 100) / 100;
}

/**
 * Normalise a de-duplicated list of short strings (teammates, ticket numbers).
 * Accepts an array or a comma/newline separated string, so a paste from the
 * spreadsheet works as well as the chip input in the browser.
 */
export function stringList(value, { maximum = 40 } = {}) {
  const raw = Array.isArray(value)
    ? value
    : String(value ?? '').split(/[\n,;]+/);
  const seen = new Set();
  const items = [];
  for (const entry of raw) {
    const item = cleanLine(entry, MAX_FIELD_LINE);
    if (!item) continue;
    const fingerprint = item.toLocaleLowerCase();
    if (seen.has(fingerprint)) continue;
    seen.add(fingerprint);
    items.push(item);
    if (items.length >= maximum) break;
  }
  return items;
}

/**
 * Validate a Form A work plan.
 *
 * Returns `{ errors, plan }`. `errors` is always an array of human sentences
 * suitable for showing verbatim; `plan` is only meaningful when it is empty.
 */
export function validateWorkPlan(body = {}, { today = null } = {}) {
  const errors = [];
  const planDate = validFieldDate(body.plan_date);
  if (!planDate) errors.push('Enter a valid work plan date (YYYY-MM-DD).');
  // A plan is written for a day; only a genuinely future-looking plan is wrong.
  if (planDate && today && planDate > today) {
    errors.push('The work plan date cannot be in the future.');
  }

  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (rawItems.length === 0) errors.push('Add at least one work plan line.');
  if (rawItems.length > 60) errors.push('A work plan cannot exceed 60 lines.');

  const items = [];
  rawItems.slice(0, 60).forEach((entry, index) => {
    const row = index + 1;
    const ticketId = cleanLine(entry?.ticket_id, 64);
    const team = cleanLine(entry?.team);
    const tools = cleanBlock(entry?.tools, 400);
    const nature = cleanBlock(entry?.nature_of_job, 400);
    const labour = cleanBlock(entry?.labour, 400);
    if (!ticketId) errors.push(`Line ${row}: enter the ticket ID.`);
    if (!team) errors.push(`Line ${row}: describe the team assigned.`);
    if (!nature) errors.push(`Line ${row}: describe the nature of the job.`);
    items.push({ ticket_id: ticketId, team, tools, nature_of_job: nature, labour });
  });

  return {
    errors,
    plan: {
      planDate,
      title: cleanLine(body.title, 160) || 'Daily work plan',
      preparedBy: cleanLine(body.prepared_by, 160),
      notes: cleanBlock(body.notes),
      items
    }
  };
}

/**
 * Validate a Form D daily activity sheet.
 *
 * `staffIds` is the set of active staff IDs the caller is allowed to reference;
 * it is used to reject an unknown teammate rather than storing an orphan id.
 */
export function validateDailyActivity(body = {}, { today = null, staffIds = null } = {}) {
  const errors = [];
  const workDate = validFieldDate(body.work_date);
  if (!workDate) errors.push('Enter a valid activity date (YYYY-MM-DD).');
  if (workDate && today && workDate > today) {
    errors.push('The activity date cannot be in the future.');
  }

  const technicianId = cleanLine(body.technician_id, 64);
  if (!technicianId) errors.push('Select the team member filing the report.');
  if (staffIds && technicianId && !staffIds.has(technicianId)) {
    errors.push('The selected team member was not found in the staff directory.');
  }

  const activities = stringList(body.activities, { maximum: 40 });
  if (activities.length === 0) {
    errors.push('List at least one ticket worked on today.');
  }

  const teammates = stringList(body.teammates, { maximum: 30 })
    .map((id) => id);
  if (staffIds) {
    const unknown = teammates.filter((id) => !staffIds.has(id));
    if (unknown.length) {
      errors.push('Every teammate must be an active staff member.');
    }
  }

  const materials = {};
  for (const field of DAILY_ACTIVITY_MATERIALS) {
    const quantity = fieldQuantity(body.materials?.[field.key]);
    if (quantity === null) {
      errors.push(`${field.label} must be a non-negative number of ${field.unit}.`);
      materials[field.key] = 0;
    } else {
      materials[field.key] = quantity;
    }
  }

  // The return time cannot precede the departure time on the same sheet.
  const leftAt = cleanLine(body.left_for_duties_at, 8);
  const closedAt = cleanLine(body.closed_at, 8);
  if (leftAt && closedAt && /^\d{2}:\d{2}$/.test(leftAt) && /^\d{2}:\d{2}$/.test(closedAt) && closedAt < leftAt) {
    errors.push('The closing time cannot be earlier than the time the team left for duties.');
  }

  return {
    errors,
    activity: {
      workDate,
      technicianId,
      department: cleanLine(body.department, 120),
      leftForDutiesAt: leftAt,
      closedAt,
      activities,
      teammates,
      materials,
      taskCompletion: cleanBlock(body.task_completion),
      taskPending: cleanBlock(body.task_pending),
      projectUpdate: cleanBlock(body.project_update),
      networkPerformance: cleanBlock(body.network_performance),
      issuesChallenges: cleanBlock(body.issues_challenges),
      otherInformation: cleanBlock(body.other_information),
      approvedBy: cleanLine(body.approved_by, 160)
    }
  };
}

/**
 * Roll a set of Form D rows up into the numbers a supervisor scans first.
 * Kept pure so the page, the CSV export and the test all read the same total.
 */
export function summariseDailyActivities(rows = []) {
  const summary = {
    days: 0,
    technicians: 0,
    tickets: 0,
    materials: Object.fromEntries(DAILY_ACTIVITY_MATERIALS.map((field) => [field.key, 0])),
    openIssues: 0
  };
  const technicians = new Set();
  const tickets = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row) continue;
    summary.days += 1;
    if (row.technician_id) technicians.add(row.technician_id);
    for (const ticket of row.activities || []) tickets.add(String(ticket));
    for (const field of DAILY_ACTIVITY_MATERIALS) {
      const quantity = Number(row.materials?.[field.key]);
      if (Number.isFinite(quantity)) summary.materials[field.key] += quantity;
    }
    if (String(row.issues_challenges || '').trim()) summary.openIssues += 1;
  }
  summary.technicians = technicians.size;
  summary.tickets = tickets.size;
  // Round to 2dp once here so the UI never prints 0.30000000000000004.
  for (const key of Object.keys(summary.materials)) {
    summary.materials[key] = Math.round(summary.materials[key] * 100) / 100;
  }
  return summary;
}

/**
 * Render a Form B maintenance work order sheet from an existing work order.
 *
 * Form B is not a new record: the work order already stores the team, the
 * location and the issued materials. This function only reshapes it into the
 * rows the printed sheet needs, including the requested/received pair the
 * paper form tracks by hand.
 */
export function buildWorkOrderSheet(workOrder = {}, { teamName = '', issuedBy = '', assignedBy = '' } = {}) {
  const parseMaterials = (value) => {
    if (Array.isArray(value)) return value;
    try {
      const parsed = JSON.parse(String(value || '[]'));
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
  const issued = parseMaterials(workOrder.assigned_materials);
  const leftover = parseMaterials(workOrder.leftover_materials);
  const leftoverByItem = new Map(
    leftover
      .filter((item) => item && item.itemId)
      .map((item) => [String(item.itemId), Number(item.qty) || 0])
  );

  return {
    id: workOrder.id || '',
    objective: workOrder.objective || '',
    location: workOrder.location || '',
    status: workOrder.status || '',
    ticketIds: [workOrder.ticket_id, workOrder.deployment_id].filter(Boolean),
    teamName: teamName || workOrder.team_id || '',
    assignedBy,
    issuedBy,
    natures: WORK_ORDER_NATURES.map((nature) => ({ ...nature })),
    materials: issued.map((item, index) => {
      const quantity = Number(item?.qty) || 0;
      const returned = leftoverByItem.get(String(item?.itemId)) || 0;
      return {
        serial: index + 1,
        itemId: item?.itemId || '',
        itemName: item?.itemName || item?.item_name || 'Unnamed item',
        requested: quantity,
        received: quantity,
        returned,
        // What the team actually consumed; negative values are clamped because
        // a return larger than the issue is a data error, not a credit.
        consumed: Math.max(0, Math.round((quantity - returned) * 100) / 100)
      };
    })
  };
}
