/**
 * db
 *
 * Server entry points and SQLite schema/migration definitions.
 *
 * Keep behaviour changes covered by the matching *.test.js file; the README
 * describes how the client, server and shared modules fit together.
 */
import Database from 'better-sqlite3';
import path from 'path';
import { mkdirSync } from 'fs';
import { fileURLToPath } from 'url';
import bcrypt from 'bcryptjs';

const serverDirectory = path.dirname(fileURLToPath(import.meta.url));
const configuredDatabasePath = process.env.DB_PATH || process.env.DATABASE_PATH;
const databasePath = configuredDatabasePath
  ? path.resolve(configuredDatabasePath)
  : path.join(serverDirectory, 'voix_erp_production.db');

mkdirSync(path.dirname(databasePath), { recursive: true });

const db = new Database(databasePath, {
  verbose: process.env.DB_VERBOSE === 'true' ? console.log : undefined
});

db.pragma('journal_mode = WAL');
db.pragma('busy_timeout = 5000');
db.pragma('foreign_keys = ON');

// Create the core schema before running additive migrations. This lets the same
// startup path initialize a clean database and upgrade an existing deployment.
db.exec(`
  CREATE TABLE IF NOT EXISTS id_sequences (seq_name TEXT PRIMARY KEY, next_val INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    fullname TEXT NOT NULL,
    email TEXT UNIQUE,
    phone TEXT,
    roles TEXT DEFAULT '[]',
    department TEXT DEFAULT 'General',
    is_active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  -- Page grants: an administrator can open one page to a role or to a person
  -- without changing their role. Additive only (see shared/moduleAccess.js for
  -- why); removing a row simply returns that page to its default audience.
  CREATE TABLE IF NOT EXISTS page_access_grants (
    id TEXT PRIMARY KEY,
    subject_type TEXT NOT NULL CHECK(subject_type IN ('role', 'user')),
    subject TEXT NOT NULL,
    page TEXT NOT NULL,
    granted_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(subject_type, subject, page)
  );
  CREATE INDEX IF NOT EXISTS idx_page_access_grants_subject ON page_access_grants(subject_type, subject);
  CREATE TABLE IF NOT EXISTS user_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_activity_ms INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    revoked_at DATETIME
  );
  CREATE TABLE IF NOT EXISTS customer_groups (
    id TEXT PRIMARY KEY,
    parent_id TEXT REFERENCES customer_groups(id) ON DELETE RESTRICT,
    name TEXT NOT NULL,
    group_type TEXT NOT NULL CHECK(group_type IN ('network', 'line', 'estate', 'house')),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    voix_no TEXT UNIQUE,
    name TEXT NOT NULL,
    customer_type TEXT DEFAULT 'FTTH',
    email TEXT,
    phone TEXT,
    address TEXT,
    mac_address TEXT,
    service_plan TEXT,
    ip_address TEXT DEFAULT 'Unassigned',
    balance REAL DEFAULT 0.0,
    status TEXT DEFAULT 'Active',
    payment_schedule TEXT,
    group_id TEXT REFERENCES customer_groups(id) ON DELETE SET NULL,
    amount_payable REAL DEFAULT 0.0,
    amount_paid REAL DEFAULT 0.0,
    bank_received TEXT,
    last_payment_date DATE,
    next_due_date DATE,
    outstanding_balance REAL DEFAULT 0.0,
    created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_by_label TEXT,
    updated_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    updated_by_label TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS customer_nin_records (
    customer_id TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
    nin_ciphertext TEXT NOT NULL,
    nin_iv TEXT NOT NULL,
    nin_auth_tag TEXT NOT NULL,
    nin_last4 TEXT NOT NULL,
    consent_recorded_at DATETIME NOT NULL,
    consent_recorded_by TEXT NOT NULL,
    verification_status TEXT NOT NULL DEFAULT 'unverified',
    verification_provider TEXT,
    verified_at DATETIME,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS sales_pipeline (
    id TEXT PRIMARY KEY,
    customer_name TEXT NOT NULL,
    customer_type TEXT DEFAULT 'FTTH',
    contact_email TEXT,
    contact_phone TEXT,
    location TEXT NOT NULL,
    survey_details TEXT,
    proposed_plan TEXT NOT NULL,
    amount REAL NOT NULL,
    stage TEXT CHECK(stage IN ('Lead', 'Qualification', 'Proposal', 'Negotiation', 'Closing/Won', 'Lost')) DEFAULT 'Lead',
    sales_rep_id TEXT REFERENCES users(id),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS deployments (
    id TEXT PRIMARY KEY,
    sale_id TEXT REFERENCES sales_pipeline(id),
    customer_id TEXT REFERENCES customers(id),
    external_ref TEXT,
    customer_name TEXT NOT NULL,
    customer_type TEXT DEFAULT 'FTTH',
    email TEXT,
    phone TEXT,
    location TEXT NOT NULL,
    plan TEXT NOT NULL,
    amount REAL DEFAULT 0.0,
    payment_mode TEXT DEFAULT 'Bank Transfer',
    status TEXT DEFAULT 'Awaiting Splicing',
    fat_box TEXT,
    splitter_port TEXT,
    onu_mac TEXT,
    assigned_ip TEXT,
    date_of_payment DATE,
    priority TEXT,
    start_date DATE,
    end_date DATE,
    sales_made_by TEXT,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS accounting_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id TEXT REFERENCES customers(id),
    entry_date DATE NOT NULL,
    inv_no TEXT UNIQUE,
    customer_name TEXT,
    customer_type TEXT DEFAULT 'FTTH',
    type TEXT CHECK(type IN ('Income', 'Expense')) NOT NULL,
    category TEXT NOT NULL,
    description TEXT NOT NULL,
    gross_amount REAL NOT NULL,
    is_vat_exempt INTEGER DEFAULT 0,
    vat_rate REAL DEFAULT 7.5,
    vat_amount REAL DEFAULT 0.0,
    net_amount REAL NOT NULL,
    payment_mode TEXT DEFAULT 'Bank Transfer',
    duration_months INTEGER DEFAULT 1,
    next_due_date TEXT,
    received_by TEXT,
    approved_by TEXT,
    reference_id TEXT,
    created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_by_label TEXT,
    updated_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    updated_by_label TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS invoice_sequences (
    invoice_year INTEGER PRIMARY KEY,
    next_number INTEGER NOT NULL CHECK(next_number >= 1)
  );
  CREATE TABLE IF NOT EXISTS invoices (
    id TEXT PRIMARY KEY,
    invoice_number TEXT NOT NULL UNIQUE,
    customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
    customer_name TEXT NOT NULL,
    customer_email TEXT,
    customer_phone TEXT,
    customer_address TEXT,
    company_name TEXT NOT NULL,
    company_address TEXT,
    company_email TEXT,
    company_tax_id TEXT,
    invoice_date DATE NOT NULL,
    due_date DATE NOT NULL,
    currency TEXT NOT NULL DEFAULT 'NGN' CHECK(currency = 'NGN'),
    subtotal_kobo INTEGER NOT NULL CHECK(subtotal_kobo >= 0),
    vat_rate_bps INTEGER NOT NULL CHECK(vat_rate_bps IN (0, 750)),
    vat_kobo INTEGER NOT NULL CHECK(vat_kobo >= 0),
    total_kobo INTEGER NOT NULL CHECK(total_kobo >= 0),
    vat_exempt INTEGER NOT NULL DEFAULT 0 CHECK(vat_exempt IN (0, 1)),
    vat_exempt_reason TEXT,
    notes TEXT,
    status TEXT NOT NULL DEFAULT 'issued' CHECK(status IN ('issued', 'void')),
    created_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_by_label TEXT,
    voided_at DATETIME,
    voided_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    void_reason TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    CHECK(due_date >= invoice_date)
  );
  CREATE TABLE IF NOT EXISTS invoice_payments (
    -- Money received against a specific invoice. Kept apart from the CRM
    -- balance: the balance answers "does this account owe us?", this answers
    -- "which invoice was that payment for?" — the question every customer asks
    -- when a statement arrives.
    id TEXT PRIMARY KEY,
    invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    amount_kobo INTEGER NOT NULL CHECK(amount_kobo > 0),
    paid_on DATE NOT NULL,
    method TEXT,
    reference TEXT,
    note TEXT,
    received_by_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    received_by_label TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS invoice_payments_invoice ON invoice_payments(invoice_id);
  CREATE TABLE IF NOT EXISTS invoice_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    line_number INTEGER NOT NULL CHECK(line_number >= 1),
    description TEXT NOT NULL,
    quantity_milli INTEGER NOT NULL CHECK(quantity_milli > 0),
    unit_price_kobo INTEGER NOT NULL CHECK(unit_price_kobo >= 0),
    line_subtotal_kobo INTEGER NOT NULL CHECK(line_subtotal_kobo >= 0),
    UNIQUE(invoice_id, line_number)
  );
  CREATE INDEX IF NOT EXISTS idx_invoices_customer_date ON invoices(customer_id, invoice_date DESC);
  CREATE TABLE IF NOT EXISTS payment_webhook_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL,
    event_id TEXT NOT NULL,
    transaction_reference TEXT NOT NULL,
    customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
    ledger_id INTEGER REFERENCES accounting_ledger(id) ON DELETE SET NULL,
    payload_sha256 TEXT NOT NULL,
    receipt_status TEXT NOT NULL DEFAULT 'pending',
    receipt_attempts INTEGER NOT NULL DEFAULT 0,
    receipt_attempted_at DATETIME,
    receipt_dispatched_at DATETIME,
    received_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    processed_at DATETIME NOT NULL,
    UNIQUE(provider, event_id),
    UNIQUE(provider, transaction_reference)
  );
  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_user_id TEXT,
    actor_label TEXT NOT NULL DEFAULT 'System',
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    action TEXT NOT NULL,
    old_value_json TEXT,
    new_value_json TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS legacy_monthly_totals (
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    period TEXT NOT NULL,
    amount REAL NOT NULL,
    source_name TEXT NOT NULL,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(customer_id, period)
  );
  CREATE TABLE IF NOT EXISTS requisitions (
    id TEXT PRIMARY KEY,
    type TEXT CHECK(type IN ('Cash', 'Materials')) NOT NULL,
    requested_by TEXT REFERENCES users(id),
    department TEXT,
    purpose TEXT,
    amount REAL DEFAULT 0.0,
    materials_list TEXT DEFAULT '[]',
    approval_stage TEXT DEFAULT 'Pending Accounting',
    work_order_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS tickets (
    id TEXT PRIMARY KEY,
    external_ref TEXT,
    customer_id TEXT REFERENCES customers(id),
    scope_group_id TEXT REFERENCES customer_groups(id) ON DELETE SET NULL,
    customer_name TEXT NOT NULL,
    title TEXT NOT NULL,
    description TEXT,
    category TEXT NOT NULL,
    priority TEXT DEFAULT 'Medium',
    status TEXT DEFAULT 'Open',
    date_received DATE,
    time_received TEXT,
    customer_ip TEXT,
    query_type TEXT,
    location TEXT,
    service_type TEXT,
    opened_by TEXT,
    whatsapp_sos_sent INTEGER DEFAULT 0,
    assigned_to TEXT,
    resolution_datetime DATETIME,
    mttr TEXT,
    resolution_by TEXT,
    customer_feedback TEXT,
    closure_notes TEXT,
    ticket_closed_by TEXT,
    is_full_outage INTEGER DEFAULT 0,
    outage_start_at TEXT,
    outage_restored_at TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS ticket_customer_links (
    ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(ticket_id, customer_id)
  );
  CREATE TABLE IF NOT EXISTS ticket_scope_groups (
    ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    group_id TEXT NOT NULL REFERENCES customer_groups(id) ON DELETE CASCADE,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(ticket_id, group_id)
  );
  CREATE TABLE IF NOT EXISTS customer_downtime_records (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    subscription_period_key TEXT NOT NULL,
    subscription_start_date DATE,
    subscription_due_date DATE,
    outage_start_at TEXT NOT NULL,
    outage_restored_at TEXT NOT NULL,
    downtime_seconds INTEGER NOT NULL DEFAULT 0,
    credited_days INTEGER NOT NULL DEFAULT 0,
    due_date_before DATE,
    due_date_after DATE,
    credit_applied_at DATETIME,
    credit_applied_by TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(ticket_id, customer_id)
  );
  CREATE TABLE IF NOT EXISTS daily_teams (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    leader_id TEXT REFERENCES users(id),
    member_ids TEXT,
    assigned_vehicle TEXT,
    created_date DATE NOT NULL,
    is_active INTEGER DEFAULT 1
  );
  CREATE TABLE IF NOT EXISTS work_orders (
    id TEXT PRIMARY KEY,
    ticket_id TEXT REFERENCES tickets(id),
    deployment_id TEXT REFERENCES deployments(id),
    team_id TEXT REFERENCES daily_teams(id),
    objective TEXT NOT NULL,
    location TEXT NOT NULL,
    assigned_materials TEXT DEFAULT '[]',
    leftover_materials TEXT DEFAULT '[]',
    status TEXT DEFAULT 'Assigned',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS fiber_splicing_reports (
    id TEXT PRIMARY KEY,
    work_order_id TEXT REFERENCES work_orders(id),
    report_date DATE NOT NULL,
    team_lead TEXT NOT NULL,
    vehicle_route TEXT NOT NULL,
    time_arrived TEXT NOT NULL,
    ticket_no TEXT,
    splicer_name TEXT NOT NULL,
    closure_location_gps TEXT NOT NULL,
    failure_point_desc TEXT NOT NULL,
    manipulations_made TEXT NOT NULL,
    route_segment TEXT NOT NULL,
    otdr_distance_meters REAL NOT NULL,
    leftover_materials TEXT DEFAULT '[]',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS inventory (
    id TEXT PRIMARY KEY,
    item_name TEXT NOT NULL,
    category TEXT NOT NULL,
    qty INTEGER DEFAULT 0,
    unit_cost REAL NOT NULL,
    min_alert_qty INTEGER DEFAULT 5,
    last_updated DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT REFERENCES users(id),
    dedupe_key TEXT UNIQUE,
    reference_id TEXT,
    title TEXT NOT NULL,
    message TEXT NOT NULL,
    type TEXT DEFAULT 'System',
    is_read INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS customer_payment_reminder_preferences (
    customer_id TEXT PRIMARY KEY REFERENCES customers(id) ON DELETE CASCADE,
    email_enabled INTEGER NOT NULL DEFAULT 0 CHECK(email_enabled IN (0, 1)),
    consented_email TEXT,
    consent_recorded_at DATETIME,
    consent_recorded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    consent_source TEXT CHECK(consent_source IS NULL OR consent_source IN ('written', 'verbal', 'customer_request')),
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS customer_payment_reminder_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
    due_date DATE NOT NULL,
    days_before INTEGER NOT NULL CHECK(days_before IN (7, 3, 1)),
    recipient_email TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'sending', 'sent', 'failed', 'cancelled')),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count >= 0),
    last_attempt_at DATETIME,
    sent_at DATETIME,
    last_error TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(customer_id, due_date, days_before)
  );
  CREATE INDEX IF NOT EXISTS idx_customer_payment_reminder_outbox_status
    ON customer_payment_reminder_outbox(status, last_attempt_at, id);
  CREATE TABLE IF NOT EXISTS import_archives (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    original_name TEXT NOT NULL,
    sha256 TEXT NOT NULL UNIQUE,
    mime_type TEXT,
    file_data BLOB NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    last_imported_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS legacy_import_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    archive_id INTEGER NOT NULL REFERENCES import_archives(id) ON DELETE CASCADE,
    sheet_name TEXT NOT NULL,
    source_row_number INTEGER NOT NULL,
    record_kind TEXT NOT NULL DEFAULT 'raw',
    row_data_json TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(archive_id, sheet_name, source_row_number)
  );
  CREATE TABLE IF NOT EXISTS legacy_customer_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    archive_id INTEGER NOT NULL REFERENCES import_archives(id) ON DELETE CASCADE,
    source_name TEXT NOT NULL,
    source_sheet TEXT NOT NULL,
    source_row_number INTEGER NOT NULL,
    customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
    voix_no TEXT,
    date_paid TEXT,
    date_paid_raw TEXT,
    amount REAL,
    amount_raw TEXT,
    payment_method TEXT,
    reference_no TEXT,
    expiry_date TEXT,
    expiry_date_raw TEXT,
    raw_data_json TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(source_name, source_sheet, source_row_number)
  );
  CREATE TABLE IF NOT EXISTS legacy_customer_support_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    archive_id INTEGER NOT NULL REFERENCES import_archives(id) ON DELETE CASCADE,
    source_name TEXT NOT NULL,
    source_sheet TEXT NOT NULL,
    source_row_number INTEGER NOT NULL,
    customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
    voix_no TEXT,
    event_date TEXT,
    event_date_raw TEXT,
    event_time TEXT,
    logged_by TEXT,
    issue_category TEXT,
    details TEXT,
    action_taken TEXT,
    status TEXT,
    raw_data_json TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(source_name, source_sheet, source_row_number)
  );
  CREATE TABLE IF NOT EXISTS customer_care_reports (
    id TEXT PRIMARY KEY,
    user_id TEXT REFERENCES users(id),
    fullname TEXT,
    report_date DATE NOT NULL,
    channels_json TEXT DEFAULT '{}',
    interaction_log TEXT DEFAULT '[]',
    ticketing_json TEXT DEFAULT '{}',
    financial_json TEXT DEFAULT '{}',
    social_json TEXT DEFAULT '{}',
    summary_json TEXT DEFAULT '{}',
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  -- One row per technician per workday, mirroring the Fibre Technician KPI
  -- workbook: HR enters the operational fields, the Team Lead and Customer Care
  -- supply their ratings, and the server stores the computed score for audit.
  CREATE TABLE IF NOT EXISTS fiber_kpi_days (
    id TEXT PRIMARY KEY,
    technician_id TEXT NOT NULL REFERENCES users(id),
    work_date DATE NOT NULL,
    team_name TEXT,
    work_order_id TEXT,
    tickets_assigned INTEGER NOT NULL DEFAULT 0,
    tickets_completed INTEGER NOT NULL DEFAULT 0,
    unresolved_reason TEXT,
    resumption_time TEXT,
    departure_time TEXT,
    work_order_collected INTEGER NOT NULL DEFAULT 0,
    requisition_completed INTEGER NOT NULL DEFAULT 0,
    tools_ready INTEGER NOT NULL DEFAULT 0,
    target_minutes_per_ticket REAL,
    actual_minutes_per_ticket REAL,
    fault_detection INTEGER,
    otdr_operation INTEGER,
    fault_tracing INTEGER,
    splicing_skill INTEGER,
    technical_comments TEXT,
    customer_promptness INTEGER,
    customer_courtesy INTEGER,
    customer_communication INTEGER,
    customer_housekeeping INTEGER,
    customer_comments TEXT,
    total_score REAL NOT NULL DEFAULT 0,
    max_available REAL NOT NULL DEFAULT 0,
    performance_band TEXT,
    created_by TEXT REFERENCES users(id),
    updated_by TEXT REFERENCES users(id),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(technician_id, work_date)
  );
  CREATE INDEX IF NOT EXISTS idx_fiber_kpi_days_date ON fiber_kpi_days(work_date DESC);

  -- Form A: the morning work plan. One header row per plan, one row per line,
  -- so a plan can be printed exactly as it was written and still be searchable
  -- by ticket. The lines_json column keeps the submitted shape for reprints.
  CREATE TABLE IF NOT EXISTS field_work_plans (
    id TEXT PRIMARY KEY,
    plan_date DATE NOT NULL,
    title TEXT,
    prepared_by TEXT,
    notes TEXT,
    lines_json TEXT DEFAULT '[]',
    item_count INTEGER NOT NULL DEFAULT 0,
    created_by TEXT REFERENCES users(id),
    updated_by TEXT REFERENCES users(id),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
  CREATE INDEX IF NOT EXISTS idx_field_work_plans_date ON field_work_plans(plan_date DESC);

  -- Form D: the daily activities return. One row per technician per day, which
  -- matches the paper form's single sheet per team member and makes "what did
  -- this technician do on this day" a single lookup.
  CREATE TABLE IF NOT EXISTS field_daily_activities (
    id TEXT PRIMARY KEY,
    work_date DATE NOT NULL,
    technician_id TEXT NOT NULL REFERENCES users(id),
    department TEXT,
    left_for_duties_at TEXT,
    closed_at TEXT,
    activities_json TEXT DEFAULT '[]',
    teammates_json TEXT DEFAULT '[]',
    materials_json TEXT DEFAULT '{}',
    task_completion TEXT,
    task_pending TEXT,
    project_update TEXT,
    network_performance TEXT,
    issues_challenges TEXT,
    other_information TEXT,
    approved_by TEXT,
    approved_at DATETIME,
    created_by TEXT REFERENCES users(id),
    updated_by TEXT REFERENCES users(id),
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(technician_id, work_date)
  );
  CREATE INDEX IF NOT EXISTS idx_field_daily_activities_date ON field_daily_activities(work_date DESC);
`);

const addColumn = (table, column, definition) => {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((entry) => entry.name === column)) {
    db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
    console.log(`Migrated: Added ${column} to ${table}`);
  }
};

const migrateSpreadsheetColumns = () => {
  addColumn('users', 'roles', "TEXT DEFAULT '[]'");
  addColumn('requisitions', 'work_order_id', 'TEXT');
  // Optional request keys protect new clients without changing legacy imports.
  addColumn('requisitions', 'creation_key', 'TEXT');
  addColumn('requisitions', 'creation_hash', 'TEXT');
  // Cached settlement total, maintained only by the invoice payment routes.
  // It is a cache so invoice lists and aging queries stay single-query; the
  // invoice_payments rows remain the source of truth and a reconciliation test
  // asserts the two agree.
  addColumn('invoices', 'amount_paid_kobo', 'INTEGER NOT NULL DEFAULT 0');
// Ties an invoice payment to the CRM ledger row that recorded the same money.
// Added after the table shipped, so existing databases need the ALTER; new ones
// get it here too, which keeps one code path instead of two.
addColumn('invoice_payments', 'ledger_entry_id', 'INTEGER');

  // Spreadsheet-era ticket fields, plus a stable import reference and customer link.
  addColumn('tickets', 'external_ref', 'TEXT');
  addColumn('tickets', 'customer_id', 'TEXT REFERENCES customers(id)');
  addColumn('tickets', 'date_received', 'DATE');
  addColumn('tickets', 'time_received', 'TEXT');
  addColumn('tickets', 'customer_ip', 'TEXT');
  addColumn('tickets', 'query_type', 'TEXT');
  addColumn('tickets', 'location', 'TEXT');
  addColumn('tickets', 'service_type', 'TEXT');
  addColumn('tickets', 'opened_by', 'TEXT');
  addColumn('tickets', 'whatsapp_sos_sent', 'INTEGER DEFAULT 0');
  addColumn('tickets', 'assigned_to', 'TEXT');
  addColumn('tickets', 'resolution_datetime', 'DATETIME');
  addColumn('tickets', 'mttr', 'TEXT');
  addColumn('tickets', 'resolution_by', 'TEXT');
  addColumn('tickets', 'customer_feedback', 'TEXT');
  addColumn('tickets', 'closure_notes', 'TEXT');
  addColumn('tickets', 'ticket_closed_by', 'TEXT');
  addColumn('tickets', 'is_full_outage', 'INTEGER DEFAULT 0');
  addColumn('tickets', 'outage_start_at', 'TEXT');
  addColumn('tickets', 'outage_restored_at', 'TEXT');

  // Preserve sales/customer contact details and attach imported deployments to profiles.
  addColumn('sales_pipeline', 'customer_type', "TEXT DEFAULT 'FTTH'");
  addColumn('deployments', 'customer_id', 'TEXT REFERENCES customers(id)');
  addColumn('deployments', 'email', 'TEXT');
  addColumn('deployments', 'external_ref', 'TEXT');
  addColumn('deployments', 'payment_mode', "TEXT DEFAULT 'Bank Transfer'");
  addColumn('deployments', 'date_of_payment', 'DATE');
  addColumn('deployments', 'priority', 'TEXT');
  addColumn('deployments', 'start_date', 'DATE');
  addColumn('deployments', 'end_date', 'DATE');
  addColumn('deployments', 'sales_made_by', 'TEXT');
  addColumn('deployments', 'notes', 'TEXT');

  addColumn('customers', 'payment_schedule', 'TEXT');
  addColumn('customers', 'amount_payable', 'REAL DEFAULT 0.0');
  addColumn('customers', 'amount_paid', 'REAL DEFAULT 0.0');
  addColumn('customers', 'bank_received', 'TEXT');
  addColumn('customers', 'last_payment_date', 'DATE');
  addColumn('customers', 'next_due_date', 'DATE');
  addColumn('customers', 'outstanding_balance', 'REAL DEFAULT 0.0');
  addColumn('customers', 'service_plan', 'TEXT');
  addColumn('customers', 'ip_address', "TEXT DEFAULT 'Unassigned'");
  addColumn('customers', 'balance', 'REAL DEFAULT 0.0');
  addColumn('customers', 'group_id', 'TEXT REFERENCES customer_groups(id) ON DELETE SET NULL');
  addColumn('customers', 'created_by_user_id', 'TEXT REFERENCES users(id) ON DELETE SET NULL');
  addColumn('customers', 'created_by_label', 'TEXT');
  addColumn('customers', 'updated_by_user_id', 'TEXT REFERENCES users(id) ON DELETE SET NULL');
  addColumn('customers', 'updated_by_label', 'TEXT');

  addColumn('accounting_ledger', 'created_by_user_id', 'TEXT REFERENCES users(id) ON DELETE SET NULL');
  addColumn('accounting_ledger', 'created_by_label', 'TEXT');
  addColumn('accounting_ledger', 'updated_by_user_id', 'TEXT REFERENCES users(id) ON DELETE SET NULL');
  addColumn('accounting_ledger', 'updated_by_label', 'TEXT');

  addColumn('payment_webhook_events', 'receipt_status', "TEXT NOT NULL DEFAULT 'pending'");
  addColumn('payment_webhook_events', 'receipt_attempts', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('payment_webhook_events', 'receipt_attempted_at', 'DATETIME');
  addColumn('payment_webhook_events', 'receipt_dispatched_at', 'DATETIME');

  addColumn('tickets', 'scope_group_id', 'TEXT REFERENCES customer_groups(id) ON DELETE SET NULL');

  addColumn('accounting_ledger', 'approved_by', 'TEXT');
  addColumn('accounting_ledger', 'customer_id', 'TEXT REFERENCES customers(id)');

  addColumn('notifications', 'dedupe_key', 'TEXT');
  addColumn('notifications', 'reference_id', 'TEXT');

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_user_sessions_user_revoked ON user_sessions(user_id, revoked_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_tickets_external_ref
      ON tickets(external_ref) WHERE external_ref IS NOT NULL AND external_ref <> '';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_deployments_external_ref
      ON deployments(external_ref) WHERE external_ref IS NOT NULL AND external_ref <> '';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedupe_key
      ON notifications(dedupe_key) WHERE dedupe_key IS NOT NULL AND dedupe_key <> '';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_customer_groups_parent_name
      ON customer_groups(ifnull(parent_id, ''), group_type, lower(trim(name)));
    CREATE UNIQUE INDEX IF NOT EXISTS idx_requisitions_creation_key
      ON requisitions(requested_by, creation_key) WHERE creation_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_customer_groups_parent ON customer_groups(parent_id);
    CREATE INDEX IF NOT EXISTS idx_customers_group_id ON customers(group_id);
    CREATE INDEX IF NOT EXISTS idx_ticket_customer_links_customer ON ticket_customer_links(customer_id);
    CREATE INDEX IF NOT EXISTS idx_ticket_scope_groups_group ON ticket_scope_groups(group_id);
    CREATE INDEX IF NOT EXISTS idx_tickets_scope_group_id ON tickets(scope_group_id);
    CREATE INDEX IF NOT EXISTS idx_customer_downtime_customer_period
      ON customer_downtime_records(customer_id, subscription_period_key, outage_start_at);
    CREATE INDEX IF NOT EXISTS idx_customer_downtime_ticket ON customer_downtime_records(ticket_id);
    CREATE INDEX IF NOT EXISTS idx_legacy_import_rows_archive ON legacy_import_rows(archive_id, sheet_name);
    CREATE INDEX IF NOT EXISTS idx_legacy_customer_payments_customer ON legacy_customer_payments(customer_id, date_paid);
    CREATE INDEX IF NOT EXISTS idx_legacy_customer_support_customer ON legacy_customer_support_history(customer_id, event_date);
    CREATE INDEX IF NOT EXISTS idx_legacy_monthly_totals_period ON legacy_monthly_totals(period);
    CREATE INDEX IF NOT EXISTS idx_customers_next_due_date ON customers(next_due_date);
    CREATE INDEX IF NOT EXISTS idx_tickets_customer_id ON tickets(customer_id);
    CREATE INDEX IF NOT EXISTS idx_tickets_created_at_id ON tickets(created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_work_orders_created_at_id ON work_orders(created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_sales_pipeline_created_at_id ON sales_pipeline(created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_deployments_created_at_id ON deployments(created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_ledger_customer_id ON accounting_ledger(customer_id);
    CREATE INDEX IF NOT EXISTS idx_accounting_ledger_entry_date_id ON accounting_ledger(entry_date DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_deployments_customer_id ON deployments(customer_id);
    CREATE INDEX IF NOT EXISTS idx_notifications_user_unread_created
      ON notifications(user_id, is_read, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_user_id_desc
      ON notifications(user_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_unread_payment_due
      ON notifications(reference_id, user_id, dedupe_key)
      WHERE type = 'Payment Due' AND is_read = 0;
    CREATE INDEX IF NOT EXISTS idx_payment_webhook_customer_date
      ON payment_webhook_events(customer_id, processed_at);
    CREATE INDEX IF NOT EXISTS idx_payment_webhook_receipt_retry
      ON payment_webhook_events(receipt_status, receipt_attempted_at);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_entity
      ON audit_logs(entity_type, entity_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_actor
      ON audit_logs(actor_user_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at_id
      ON audit_logs(created_at DESC, id DESC);
  `);

  db.exec(`
    CREATE TRIGGER IF NOT EXISTS audit_ledger_insert
    AFTER INSERT ON accounting_ledger
    BEGIN
      INSERT INTO audit_logs (
        actor_user_id, actor_label, entity_type, entity_id, action, new_value_json
      ) VALUES (
        NEW.created_by_user_id, coalesce(nullif(NEW.created_by_label, ''), 'System'),
        'ledger', CAST(NEW.id AS TEXT), 'INSERT',
        json_object(
          'customer_id', NEW.customer_id, 'inv_no', NEW.inv_no, 'entry_date', NEW.entry_date,
          'customer_name', NEW.customer_name, 'customer_type', NEW.customer_type,
          'type', NEW.type, 'category', NEW.category, 'description', NEW.description,
          'gross_amount', NEW.gross_amount,
          'is_vat_exempt', NEW.is_vat_exempt, 'vat_rate', NEW.vat_rate,
          'vat_amount', NEW.vat_amount, 'net_amount', NEW.net_amount,
          'payment_mode', NEW.payment_mode, 'duration_months', NEW.duration_months,
          'next_due_date', NEW.next_due_date, 'received_by', NEW.received_by,
          'approved_by', NEW.approved_by, 'reference_id', NEW.reference_id
        )
      );
    END;

    CREATE TRIGGER IF NOT EXISTS audit_ledger_update
    AFTER UPDATE ON accounting_ledger
    BEGIN
      INSERT INTO audit_logs (
        actor_user_id, actor_label, entity_type, entity_id, action, old_value_json, new_value_json
      ) VALUES (
        NEW.updated_by_user_id, coalesce(nullif(NEW.updated_by_label, ''), 'System'),
        'ledger', CAST(NEW.id AS TEXT), 'UPDATE',
        json_object(
          'customer_id', OLD.customer_id, 'inv_no', OLD.inv_no, 'entry_date', OLD.entry_date,
          'customer_name', OLD.customer_name, 'customer_type', OLD.customer_type,
          'type', OLD.type, 'category', OLD.category, 'description', OLD.description,
          'gross_amount', OLD.gross_amount,
          'is_vat_exempt', OLD.is_vat_exempt, 'vat_rate', OLD.vat_rate,
          'vat_amount', OLD.vat_amount, 'net_amount', OLD.net_amount,
          'payment_mode', OLD.payment_mode, 'duration_months', OLD.duration_months,
          'next_due_date', OLD.next_due_date, 'received_by', OLD.received_by,
          'approved_by', OLD.approved_by, 'reference_id', OLD.reference_id
        ),
        json_object(
          'customer_id', NEW.customer_id, 'inv_no', NEW.inv_no, 'entry_date', NEW.entry_date,
          'customer_name', NEW.customer_name, 'customer_type', NEW.customer_type,
          'type', NEW.type, 'category', NEW.category, 'description', NEW.description,
          'gross_amount', NEW.gross_amount,
          'is_vat_exempt', NEW.is_vat_exempt, 'vat_rate', NEW.vat_rate,
          'vat_amount', NEW.vat_amount, 'net_amount', NEW.net_amount,
          'payment_mode', NEW.payment_mode, 'duration_months', NEW.duration_months,
          'next_due_date', NEW.next_due_date, 'received_by', NEW.received_by,
          'approved_by', NEW.approved_by, 'reference_id', NEW.reference_id
        )
      );
    END;

    CREATE TRIGGER IF NOT EXISTS audit_ledger_delete
    AFTER DELETE ON accounting_ledger
    BEGIN
      INSERT INTO audit_logs (
        actor_user_id, actor_label, entity_type, entity_id, action, old_value_json
      ) VALUES (
        OLD.updated_by_user_id, coalesce(nullif(OLD.updated_by_label, ''), 'System'),
        'ledger', CAST(OLD.id AS TEXT), 'DELETE',
        json_object(
          'customer_id', OLD.customer_id, 'inv_no', OLD.inv_no, 'entry_date', OLD.entry_date,
          'customer_name', OLD.customer_name, 'customer_type', OLD.customer_type,
          'type', OLD.type, 'category', OLD.category, 'description', OLD.description,
          'gross_amount', OLD.gross_amount,
          'is_vat_exempt', OLD.is_vat_exempt, 'vat_rate', OLD.vat_rate,
          'vat_amount', OLD.vat_amount, 'net_amount', OLD.net_amount,
          'payment_mode', OLD.payment_mode, 'duration_months', OLD.duration_months,
          'next_due_date', OLD.next_due_date, 'received_by', OLD.received_by,
          'approved_by', OLD.approved_by, 'reference_id', OLD.reference_id
        )
      );
    END;

    CREATE TRIGGER IF NOT EXISTS audit_customer_financial_insert
    AFTER INSERT ON customers
    BEGIN
      INSERT INTO audit_logs (
        actor_user_id, actor_label, entity_type, entity_id, action, new_value_json
      ) VALUES (
        NEW.created_by_user_id, coalesce(nullif(NEW.created_by_label, ''), 'System'),
        'customer_financials', NEW.id, 'INSERT',
        json_object(
          'amount_payable', NEW.amount_payable, 'amount_paid', NEW.amount_paid,
          'outstanding_balance', NEW.outstanding_balance, 'balance', NEW.balance,
          'last_payment_date', NEW.last_payment_date, 'next_due_date', NEW.next_due_date,
          'status', NEW.status
        )
      );
    END;

    CREATE TRIGGER IF NOT EXISTS audit_customer_financial_update
    AFTER UPDATE OF amount_payable, amount_paid, outstanding_balance, balance, last_payment_date, next_due_date, status ON customers
    WHEN OLD.amount_payable IS NOT NEW.amount_payable
      OR OLD.amount_paid IS NOT NEW.amount_paid
      OR OLD.outstanding_balance IS NOT NEW.outstanding_balance
      OR OLD.balance IS NOT NEW.balance
      OR OLD.last_payment_date IS NOT NEW.last_payment_date
      OR OLD.next_due_date IS NOT NEW.next_due_date
      OR OLD.status IS NOT NEW.status
    BEGIN
      INSERT INTO audit_logs (
        actor_user_id, actor_label, entity_type, entity_id, action, old_value_json, new_value_json
      ) VALUES (
        NEW.updated_by_user_id,
        coalesce(nullif(NEW.updated_by_label, ''), 'System'),
        'customer_financials', NEW.id, 'UPDATE',
        json_object(
          'amount_payable', OLD.amount_payable, 'amount_paid', OLD.amount_paid,
          'outstanding_balance', OLD.outstanding_balance,
          'balance', OLD.balance, 'last_payment_date', OLD.last_payment_date,
          'next_due_date', OLD.next_due_date, 'status', OLD.status
        ),
        json_object(
          'amount_payable', NEW.amount_payable, 'amount_paid', NEW.amount_paid,
          'outstanding_balance', NEW.outstanding_balance,
          'balance', NEW.balance, 'last_payment_date', NEW.last_payment_date,
          'next_due_date', NEW.next_due_date, 'status', NEW.status
        )
      );
    END;

    CREATE TRIGGER IF NOT EXISTS audit_customer_financial_delete
    AFTER DELETE ON customers
    BEGIN
      INSERT INTO audit_logs (
        actor_user_id, actor_label, entity_type, entity_id, action, old_value_json
      ) VALUES (
        OLD.updated_by_user_id,
        coalesce(nullif(OLD.updated_by_label, ''), 'System'),
        'customer_financials', OLD.id, 'DELETE',
        json_object(
          'amount_payable', OLD.amount_payable, 'amount_paid', OLD.amount_paid,
          'outstanding_balance', OLD.outstanding_balance, 'balance', OLD.balance,
          'last_payment_date', OLD.last_payment_date, 'next_due_date', OLD.next_due_date,
          'status', OLD.status
        )
      );
    END;

    CREATE TRIGGER IF NOT EXISTS prevent_audit_log_update
    BEFORE UPDATE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'Audit records are immutable.');
    END;

    CREATE TRIGGER IF NOT EXISTS prevent_audit_log_delete
    BEFORE DELETE ON audit_logs
    BEGIN
      SELECT RAISE(ABORT, 'Audit records are immutable.');
    END;
  `);

  db.prepare(`
    INSERT OR IGNORE INTO ticket_customer_links (ticket_id, customer_id)
    SELECT id, customer_id FROM tickets WHERE customer_id IS NOT NULL
  `).run();
};

migrateSpreadsheetColumns();

export function generateId(seqName, prefix) {
  const result = db.prepare(`
    INSERT INTO id_sequences (seq_name, next_val)
    VALUES (?, 101)
    ON CONFLICT(seq_name) DO UPDATE SET next_val = id_sequences.next_val + 1
    RETURNING next_val
  `).get(seqName);

  return `${prefix}-${String(result.next_val).padStart(3, '0')}`;
}

const sequences = ['field_plan', 'field_activity', 'staff', 'customer', 'customer_group', 'sale', 'deployment', 'ticket', 'work_order', 'team', 'inventory', 'requisition', 'report', 'cc_report', 'auth_session'];
const insertSequence = db.prepare('INSERT OR IGNORE INTO id_sequences (seq_name, next_val) VALUES (?, 100)');
const initializeSequences = db.transaction(() => sequences.forEach((sequence) => insertSequence.run(sequence)));
initializeSequences();

const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
if (userCount === 0) {
  const initialPassword = process.env.INITIAL_ADMIN_PASSWORD || (process.env.NODE_ENV === 'production' ? '' : 'admin123');
  if (!initialPassword) throw new Error('Set INITIAL_ADMIN_PASSWORD before initializing a production database.');
  const hash = bcrypt.hashSync(initialPassword, 10);
  db.prepare(`
    INSERT INTO users (id, username, password, roles, fullname, email)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    'EMP-000',
    'admin',
    hash,
    JSON.stringify(['Management', 'Dev', 'Admin']),
    'System Administrator',
    'admin@voixnetworks.ng'
  );
}

export default db;
