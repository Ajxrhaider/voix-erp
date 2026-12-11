/**
 * role Workspaces
 *
 * Code imported by both the browser bundle and the API, so behaviour cannot drift.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
function tool(label, path, description) {
  return { label, path, description };
}

export const ROLE_WORKSPACES = [
  {
    slug: 'general-manager',
    role: 'GM',
    title: 'General Manager',
    departmentFunction: 'Executive Leadership',
    teamFunction: 'Office of the General Manager',
    roleFunction: 'Set enterprise priorities, steward governance, and review performance across the company.',
    mandate: 'Keep the organization aligned on service quality, financial health, safe operations, and sustainable growth.',
    responsibilities: [
      'Set priorities and translate company goals into accountable department outcomes.',
      'Review material operational, financial, customer, and staffing risks.',
      'Make or delegate cross-department decisions and escalations.',
      'Track follow-through on decisions, controls, and service commitments.'
    ],
    workflow: [
      'Review the executive snapshot and identify material changes or exceptions.',
      'Open the responsible module to inspect the authorized source information.',
      'Assign an owner and due date for follow-up, then review closure.'
    ],
    deliverables: ['Executive decisions and approvals', 'Cross-department priority reviews', 'Risk and service-performance follow-up'],
    partners: ['Management', 'Finance & Accounting', 'Network Operations', 'Customer Experience', 'People & Culture'],
    tools: [
      tool('Management overview', '/management', 'Review organization-wide operational summaries.'),
      tool('Sales pipeline', '/sales', 'Review qualified opportunities and pipeline stages.'),
      tool('Accounting', '/accounting', 'Review the authorized ledger and financial controls.'),
      tool('Customer profiles', '/customers', 'Review customer-account and service information.'),
      tool('Staff directory', '/hr', 'Review staffing information and role assignments.'),
      tool('IT administration', '/admin', 'Open administrative controls and environment status.')
    ]
  },
  {
    slug: 'management',
    role: 'Management',
    title: 'Management',
    departmentFunction: 'Operations & Administration',
    teamFunction: 'Cross-functional management team',
    roleFunction: 'Coordinate department execution, operational controls, and service performance.',
    mandate: 'Turn leadership priorities into tracked work across commercial, field, finance, support, and people teams.',
    responsibilities: [
      'Review department performance and remove cross-team blockers.',
      'Coordinate delivery, customer-impacting work, and operational escalations.',
      'Support approvals and controls within the permissions assigned to the account.',
      'Ensure decisions have owners, evidence, and a clear follow-up path.'
    ],
    workflow: [
      'Review role-scoped summaries and identify work requiring coordination.',
      'Open the relevant team module and verify the current status.',
      'Coordinate owners and handoffs, then monitor completion.'
    ],
    deliverables: ['Department action reviews', 'Escalation decisions', 'Cross-team delivery follow-up'],
    partners: ['General Management', 'Sales', 'Network Operations', 'Field Operations', 'Finance', 'Human Resources'],
    tools: [
      tool('Management overview', '/management', 'Review role-scoped operational summaries.'),
      tool('Sales pipeline', '/sales', 'Coordinate commercial opportunities and handoffs.'),
      tool('Deployments', '/deployments', 'Review install and provisioning progress.'),
      tool('Accounting', '/accounting', 'Review authorized financial information.'),
      tool('HR directory', '/hr', 'Coordinate staffing and role assignments.'),
      tool('Requisitions', '/requisitions', 'Review cross-team requests and approvals.')
    ]
  },
  {
    slug: 'human-resources',
    role: 'HR',
    title: 'Human Resources',
    departmentFunction: 'People & Culture',
    teamFunction: 'People Operations',
    roleFunction: 'Maintain staff records, support onboarding, and manage approved role assignments.',
    mandate: 'Help teams stay staffed and ensure employee records and access assignments are accurate and appropriately controlled.',
    responsibilities: [
      'Create staff accounts using the approved password and role policies.',
      'Maintain staff names, departments, and role assignments.',
      'Coordinate access changes with management and the affected team.',
      'Protect staff contact information and use it only for authorized HR work.'
    ],
    workflow: [
      'Review the staff directory and verify the requested change with its owner.',
      'Create or update the staff account using the HR tools.',
      'Confirm the assigned role and department, then notify the relevant manager.'
    ],
    deliverables: ['Accurate staff directory', 'Onboarding and access updates', 'Role-assignment follow-up'],
    partners: ['Management', 'General Manager', 'Department leads', 'IT Administration'],
    tools: [
      tool('Staff directory', '/hr', 'Create staff accounts and maintain role assignments.'),
      tool('Technician KPI', '/fiber-kpi', 'Score daily technician performance and review the monthly summary.'),
      tool('Requisitions', '/requisitions', 'Submit or track authorized people-team requests.'),
      tool('My account', '/profile', 'Review and maintain your own contact information.')
    ]
  },
  {
    slug: 'accounting',
    role: 'Accounting',
    title: 'Accounting',
    departmentFunction: 'Finance & Accounting',
    teamFunction: 'Financial Control and Reporting',
    roleFunction: 'Record and review financial activity, invoices, receipts, and approved expense workflows.',
    mandate: 'Maintain reliable financial records while applying role-based controls to revenue, costs, and customer payment data.',
    responsibilities: [
      'Review and maintain ledger entries with clear dates, categories, and references.',
      'Issue, download, and void invoices using the supported accounting workflow.',
      'Review receivables and payment reconciliation information available to the role.',
      'Review financial requisitions and inventory-cost information within assigned permissions.'
    ],
    workflow: [
      'Check daily ledger activity, invoice exceptions, and due receivables.',
      'Verify supporting records before posting or approving a financial change.',
      'Confirm receipts and reconciliation outcomes, then retain an audit trail.'
    ],
    deliverables: ['Accurate ledger and invoice records', 'Receivables and reconciliation follow-up', 'Auditable financial approvals'],
    partners: ['Customer Experience', 'Inventory & Stores', 'Sales', 'Management', 'General Manager'],
    tools: [
      tool('Accounting workspace', '/accounting', 'Manage ledger, invoices, receivables, and financial reports.'),
      tool('Customer profiles', '/customers', 'Review authorized account and payment history.'),
      tool('Inventory', '/inventory', 'Review stock and cost details available to Finance.'),
      tool('Requisitions', '/requisitions', 'Review and act on financial request stages.')
    ]
  },
  {
    slug: 'hod-noc',
    role: 'HOD NOC',
    title: 'Head of NOC',
    departmentFunction: 'Network Operations',
    teamFunction: 'Network Operations Centre leadership',
    roleFunction: 'Lead incident triage, dispatch decisions, and service restoration coordination.',
    mandate: 'Maintain a clear operational picture of network-impacting work and make timely, auditable handoffs to field teams.',
    responsibilities: [
      'Review open tickets, priorities, and outage scope.',
      'Coordinate NOC dispatch and handoffs to Fiber or other operational teams.',
      'Monitor active work orders and deployment blockers.',
      'Keep incident ownership, status, and customer-impact notes current.'
    ],
    workflow: [
      'Triage the active ticket queue and confirm priority and scope.',
      'Dispatch or escalate work using the ticket and work-order controls.',
      'Track restoration, verify closure details, and review unresolved items.'
    ],
    deliverables: ['Prioritized incident queue', 'Dispatch and escalation decisions', 'Restoration and closure follow-up'],
    partners: ['NOC operators', 'Fiber leadership', 'Customer Service', 'Management'],
    tools: [
      tool('NOC desk', '/noc', 'Triage network incidents and coordinate dispatch.'),
      tool('Customer Service', '/cs', 'Coordinate customer-service tickets and escalations.'),
      tool('Deployments', '/deployments', 'Review operational installation blockers.'),
      tool('Work orders', '/work-orders', 'Monitor dispatched field work.'),
      tool('Requisitions', '/requisitions', 'Track approved operational requests.')
    ]
  },
  {
    slug: 'noc',
    role: 'NOC',
    title: 'NOC Operator',
    departmentFunction: 'Network Operations',
    teamFunction: 'Network Operations Centre',
    roleFunction: 'Monitor and triage service incidents, maintain ticket status, and coordinate operational handoffs.',
    mandate: 'Keep the incident queue accurate and move eligible work to the right resolver with useful context.',
    responsibilities: [
      'Review open incidents and confirm category, priority, and affected service scope.',
      'Create, update, and route tickets within the permissions assigned to the account.',
      'Coordinate eligible dispatches and follow work-order progress.',
      'Record clear closure notes and escalation context.'
    ],
    workflow: [
      'Check the NOC and Customer Service queues for new or aging work.',
      'Update ticket status and assign or dispatch the correct team.',
      'Follow the handoff to resolution and record the outcome.'
    ],
    deliverables: ['Current ticket queue', 'Actionable dispatch handoffs', 'Complete incident notes'],
    partners: ['Head of NOC', 'Fiber teams', 'Customer Service', 'Management'],
    tools: [
      tool('NOC desk', '/noc', 'Review technical incidents and dispatch workflows.'),
      tool('Customer Service', '/cs', 'Review and coordinate customer-impacting queries.'),
      tool('Deployments', '/deployments', 'Check installation workflow statuses.'),
      tool('Work orders', '/work-orders', 'Track active field work.'),
      tool('Requisitions', '/requisitions', 'Follow permitted operational requests.')
    ]
  },
  {
    slug: 'hod-fiber',
    role: 'HOD Fiber',
    title: 'Head of Fiber',
    departmentFunction: 'Field Operations',
    teamFunction: 'Fiber delivery leadership',
    roleFunction: 'Coordinate Fiber team capacity, dispatch, materials, and field-work quality.',
    mandate: 'Ensure field assignments are properly staffed, supplied, documented, and handed back to NOC or deployment owners.',
    responsibilities: [
      'Review active work orders and assign available Fiber teams.',
      'Coordinate materials requisitions, issuance, and returns with Inventory.',
      'Review submitted Fiber reports and unresolved field blockers.',
      'Escalate dependencies and confirm work is ready for operational closure.'
    ],
    workflow: [
      'Review team availability, open work orders, and material dependencies.',
      'Dispatch work and track material issue or return through the linked request.',
      'Review the field report and coordinate closure with NOC or Deployment.'
    ],
    deliverables: ['Assigned field work', 'Material and team coordination', 'Reviewed Fiber reports'],
    partners: ['Fiber technicians', 'NOC', 'Inventory & Stores', 'Deployment owners'],
    tools: [
      tool('Fiber teams', '/fiber', 'Manage daily Fiber teams and review field reports.'),
      tool('Technician KPI', '/fiber-kpi', 'Score the team\'s daily KPI and act on weak areas.'),
      tool('Work orders', '/work-orders', 'Dispatch and track operational work.'),
      tool('NOC desk', '/noc', 'Coordinate incidents that require field resolution.'),
      tool('Deployments', '/deployments', 'Review installation work awaiting field completion.'),
      tool('Requisitions', '/requisitions', 'Request and track materials for assigned work.')
    ]
  },
  {
    slug: 'fiber',
    role: 'Fiber',
    title: 'Fiber Technician',
    departmentFunction: 'Field Operations',
    teamFunction: 'Fiber field team',
    roleFunction: 'Complete assigned field work, record splicing and restoration details, and reconcile issued materials.',
    mandate: 'Deliver safe, traceable field outcomes with accurate work-order, materials, and report records.',
    responsibilities: [
      'Review assigned objectives, locations, and linked ticket or deployment context.',
      'Record arrival, work performed, measurements, and restoration details.',
      'Track issued and leftover materials through the work-order workflow.',
      'Submit complete reports and return unresolved issues to the team lead.'
    ],
    workflow: [
      'Open the assigned work order and verify scope and materials.',
      'Complete the field task and keep status and notes current.',
      'Submit the Fiber report and reconcile returned stock before closure.'
    ],
    deliverables: ['Completed work orders', 'Field and splicing reports', 'Reconciled materials'],
    partners: ['Head of Fiber', 'NOC', 'Inventory & Stores', 'Deployment owners'],
    tools: [
      tool('Fiber reports', '/fiber', 'Submit and review authorized field reports.'),
      tool('My KPI scorecard', '/fiber-kpi', 'See how your own daily scorecard and monthly average stand.'),
      tool('My work orders', '/work-orders', 'Review assigned tasks and record completion.'),
      tool('Deployments', '/deployments', 'Review field-facing installation work.'),
      tool('Requisitions', '/requisitions', 'Request or track work-related materials.')
    ]
  },
  {
    slug: 'customer-service',
    role: 'Customer Service',
    title: 'Customer Service',
    departmentFunction: 'Customer Experience',
    teamFunction: 'Customer Care desk',
    roleFunction: 'Resolve customer queries, maintain service records, and coordinate payment and outage follow-up.',
    mandate: 'Give customers clear, timely support while ensuring account changes, consent, and service outcomes are recorded correctly.',
    responsibilities: [
      'Create and update customer-service tickets with accurate contact and service context.',
      'Review customer profiles and payment history within the role’s access scope.',
      'Record reminder preferences only with explicit consent and a documented source.',
      'Coordinate escalations, outage credits, and field handoffs with authorized teams.'
    ],
    workflow: [
      'Review new, aging, and reopened customer queries.',
      'Verify the customer and service record before making account changes.',
      'Resolve or route the request, then record the customer-facing outcome.'
    ],
    deliverables: ['Resolved customer queries', 'Accurate account and consent records', 'Clear operational escalations'],
    partners: ['Customers', 'NOC', 'Accounting', 'Fiber teams', 'Management'],
    tools: [
      tool('Customer Service desk', '/cs', 'Manage customer queries and support reports.'),
      tool('Customer profiles', '/customers', 'Review authorized profiles, payments, and consent.'),
      tool('Work orders', '/work-orders', 'Follow field work linked to customer requests.'),
      tool('Requisitions', '/requisitions', 'Submit approved team requests.')
    ]
  },
  {
    slug: 'sales',
    role: 'Sales',
    title: 'Sales',
    departmentFunction: 'Commercial',
    teamFunction: 'Sales pipeline and customer acquisition',
    roleFunction: 'Qualify opportunities, maintain pipeline accuracy, and hand won deals into deployment.',
    mandate: 'Create a reliable commercial forecast and provide complete, verified information for provisioning handoff.',
    responsibilities: [
      'Create and maintain leads with accurate customer, location, plan, and contact details.',
      'Progress opportunities through the supported pipeline stages.',
      'Confirm winning details before the deployment is generated.',
      'Coordinate commercial handoffs without exposing customer data outside the assigned scope.'
    ],
    workflow: [
      'Review open opportunities and follow up on the next action.',
      'Update the deal stage and verify the proposed plan and amount.',
      'On a win, coordinate with Deployment and track provisioning progress.'
    ],
    deliverables: ['Accurate pipeline', 'Qualified opportunities', 'Complete Won-to-Deployment handoffs'],
    partners: ['Customers', 'Deployment owners', 'Management', 'Accounting'],
    tools: [
      tool('Sales pipeline', '/sales', 'Create, search, and progress commercial opportunities.'),
      tool('Deployments', '/deployments', 'Track provisioning handoffs and installation progress.'),
      tool('Requisitions', '/requisitions', 'Submit sales-team requests through the approval workflow.')
    ]
  },
  {
    slug: 'inventory',
    role: 'Inventory',
    title: 'Inventory & Stores',
    departmentFunction: 'Supply Chain',
    teamFunction: 'Inventory control and materials issuance',
    roleFunction: 'Maintain stock accuracy and fulfill approved material requests with traceable issue and return records.',
    mandate: 'Keep critical items visible and ensure operational teams receive the right stock against an approved request.',
    responsibilities: [
      'Monitor quantities, reorder thresholds, and item records.',
      'Review requisitions assigned to the Inventory stage.',
      'Issue materials against approved work and record quantities accurately.',
      'Reconcile returned materials and coordinate discrepancies with the requesting team.'
    ],
    workflow: [
      'Check low-stock items and requests awaiting Inventory action.',
      'Verify approval, item identity, and available quantity before issue.',
      'Record issue and return quantities and flag shortages or discrepancies.'
    ],
    deliverables: ['Accurate stock records', 'Traceable material issuance', 'Low-stock and discrepancy follow-up'],
    partners: ['Fiber teams', 'NOC', 'Accounting', 'Requesting departments'],
    tools: [
      tool('Inventory control', '/inventory', 'Review stock levels and authorized item controls.'),
      tool('Requisitions', '/requisitions', 'Review approved requests and record material issue.')
    ]
  },
  {
    slug: 'admin',
    role: 'Admin',
    title: 'IT Administrator',
    departmentFunction: 'IT & System Administration',
    teamFunction: 'Systems administration',
    roleFunction: 'Maintain approved administrative controls and support safe operation of the ERP environment.',
    mandate: 'Keep administrative workflows controlled, auditable, and limited to explicitly authorized environments.',
    responsibilities: [
      'Review administrative status and environment readiness.',
      'Use test-data tools only when the environment enables them and the confirmation safeguards pass.',
      'Protect credentials, sensitive records, and privileged access.',
      'Escalate application defects to Engineering rather than bypassing role controls.'
    ],
    workflow: [
      'Check system and environment status before performing administrative work.',
      'Use only the approved controls available in the current environment.',
      'Record, verify, and communicate the result of each administrative action.'
    ],
    deliverables: ['Controlled administrative changes', 'Environment readiness checks', 'Auditable support follow-up'],
    partners: ['Engineering & Systems', 'Management', 'Human Resources', 'Finance'],
    tools: [
      tool('IT administration', '/admin', 'Review system controls and environment-safe administration.'),
      tool('Inventory', '/inventory', 'Review authorized stock and item controls.'),
      tool('Accounting', '/accounting', 'Open the authorized financial control workspace.'),
      tool('Customer profiles', '/customers', 'Access customer records only for an approved support purpose.')
    ]
  },
  {
    slug: 'developer',
    role: 'Dev',
    title: 'Developer',
    departmentFunction: 'Engineering & Systems',
    teamFunction: 'Platform engineering',
    roleFunction: 'Maintain application reliability, integrations, and safe technical operations.',
    mandate: 'Improve the ERP platform without bypassing data-protection, audit, or environment safeguards.',
    responsibilities: [
      'Investigate reliability issues using request IDs and safe diagnostics.',
      'Maintain application code, integrations, and automated regression coverage.',
      'Use synthetic datasets for development and test-data tools only in enabled non-production environments.',
      'Coordinate high-impact changes with system owners and document operational risks.'
    ],
    workflow: [
      'Reproduce issues with synthetic data and identify the affected workflow.',
      'Implement a tested fix and verify role boundaries and audit behavior.',
      'Document deployment or integration dependencies for the responsible owner.'
    ],
    deliverables: ['Tested platform changes', 'Reliability and security fixes', 'Documented integration and release notes'],
    partners: ['IT Administration', 'Management', 'All department owners'],
    tools: [
      tool('IT administration', '/admin', 'Review environment controls and safe system operations.'),
      tool('Management overview', '/management', 'Review operational signals relevant to platform health.'),
      tool('Sales pipeline', '/sales', 'Inspect the authorized commercial workflow.'),
      tool('Accounting', '/accounting', 'Inspect the authorized financial workflow.'),
      tool('HR directory', '/hr', 'Support role and account issues with authorized access.'),
      tool('Customer profiles', '/customers', 'Reproduce customer-facing issues using authorized records.')
    ]
  }
];

export const ROLE_WORKSPACES_BY_ROLE = Object.freeze(
  Object.fromEntries(ROLE_WORKSPACES.map((workspace) => [workspace.role, workspace]))
);

export function getRoleWorkspace(role) {
  return ROLE_WORKSPACES_BY_ROLE[role] || null;
}

export function getRoleWorkspaceBySlug(slug) {
  return ROLE_WORKSPACES.find((workspace) => workspace.slug === slug) || null;
}
