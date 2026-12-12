/**
 * Requisition approval policy.
 *
 * Where a requisition can stand at each stage, and who may move it. This lives
 * in `shared/` because the client gates its buttons on it and the server
 * enforces it: if the two ever disagreed, a reviewer would see an Approve button
 * that the API refuses, or worse, no button for work they are allowed to do.
 *
 * Two rules matter here:
 *
 * 1. **Accounting is the only desk that can open a requisition.** Cash leaves
 *    the company through accounting, so the first signature is theirs. Nobody
 *    else — including management and Dev — can take that first step, and
 *    accounting cannot sign their own step twice or skip ahead, because a stage
 *    must be approved by the role that owns it.
 *
 * 2. **A materials request is not finished when the money is approved.** It is
 *    issued by Inventory against a work order, and only then is it complete.
 */

/** Stages a cash requisition passes through, in order. */
export const CASH_REQUISITION_STAGES = Object.freeze([
  'Pending Accounting',
  'Pending HR',
  'Pending GM',
  'Completed'
]);

/** Stages a materials requisition passes through, in order. */
export const MATERIALS_REQUISITION_STAGES = Object.freeze([
  'Pending Accounting',
  'Pending HR',
  'Pending GM',
  'Pending Inventory',
  'Completed'
]);

/**
 * The single role allowed to approve each stage.
 *
 * Deliberately one role per stage. A stage that several roles can approve is a
 * stage where nobody is accountable, and it lets a reviewer walk a request from
 * raising to paid without a second signature.
 */
export const REQUISITION_STAGE_ROLE = Object.freeze({
  'Pending Accounting': 'Accounting',
  'Pending HR': 'HR',
  'Pending GM': 'GM',
  'Pending Inventory': 'Inventory'
});

/**
 * Roles that may *see* a requisition. Reading is broader than approving on
 * purpose: a HOD needs to know what their team asked for, but only accounting
 * signs. Amounts are gated separately from the record.
 */
export const REQUISITION_VIEW_ROLES = Object.freeze([
  'GM', 'Management', 'HR', 'Accounting', 'HOD NOC', 'NOC', 'HOD Fiber', 'Fiber',
  'Customer Service', 'Sales', 'Inventory', 'Dev', 'Admin'
]);

/**
 * Who can approve a given stage.
 *
 * @param {string[]} roles Roles held by the signed-in user.
 * @param {string} stage  Current `approval_stage` of the requisition.
 * @returns {boolean}
 */
export function canApproveRequisitionStage(roles, stage) {
  const required = REQUISITION_STAGE_ROLE[stage];
  if (!required) return false;
  const held = Array.isArray(roles) ? roles : [];
  return held.includes(required);
}

/**
 * The stage that follows `stage` for a requisition of `type`, or null when the
 * request is finished, rejected, or in a stage this build does not recognise.
 *
 * @param {string} stage
 * @param {'Cash'|'Materials'} type
 * @returns {string|null}
 */
export function nextRequisitionStage(stage, type) {
  const stages = type === 'Materials' ? MATERIALS_REQUISITION_STAGES : CASH_REQUISITION_STAGES;
  const index = stages.indexOf(stage);
  if (index === -1) return null;
  if (stage === 'Completed') return null;
  return stages[index + 1] || null;
}

/**
 * Where the requisition sits in its lifecycle, for progress bars and badges.
 *
 * @returns {{stages: string[], currentIndex: number, isTerminal: boolean}}
 */
export function requisitionProgress(stage, type) {
  const stages = [...(type === 'Materials' ? MATERIALS_REQUISITION_STAGES : CASH_REQUISITION_STAGES)];
  const index = stages.indexOf(stage);
  return {
    stages,
    currentIndex: index,
    isTerminal: stage === 'Completed' || stage === 'Rejected'
  };
}

/**
 * What the next person has to do, in one line, for the approval queue.
 * A queue that says "Pending HR" makes the reader translate; this says who.
 */
export function describeRequisitionAction(stage, type) {
  if (stage === 'Rejected') return 'Rejected — no further action';
  if (stage === 'Completed') {
    return type === 'Materials' ? 'Issued to the work order' : 'Paid and posted to the ledger';
  }
  const role = REQUISITION_STAGE_ROLE[stage];
  if (!role) return 'Unknown stage';
  if (stage === 'Pending Inventory') return 'Awaiting Inventory to issue the materials';
  return `Awaiting ${role} approval`;
}
