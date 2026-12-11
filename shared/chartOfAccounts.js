/**
 * Chart of accounts and double-entry mapping for the accounting module.
 *
 * The codes and section names mirror the "Voix Network Daily Accounting Record"
 * workbook in the reference folder (codes 1010–6770, Type / Statement / Section /
 * Normal balance). The workbook merges every monthly transaction sheet into one
 * daily record and then derives a trial balance from it; the ERP does the same,
 * but from the ledger rows rather than spreadsheet formulas.
 *
 * Why a mapping instead of more ledger columns: the ledger keeps the operational
 * category a finance user types ("Monthly Bandwidth Subscription"), which reads
 * well on the day book. A trial balance needs a stable account, so this module
 * translates one to the other in a single, testable place. Unknown categories
 * fall back to a clearly named suspense/sundry account instead of being dropped,
 * so the trial balance always reconciles to the ledger total.
 */

/** Account types used by the workbook. */
export const ACCOUNT_TYPES = Object.freeze({
  asset: 'Asset',
  liability: 'Liability',
  equity: 'Equity',
  income: 'Income',
  expense: 'Expense'
});

/** The two statements the workbook groups accounts under. */
export const ACCOUNT_STATEMENTS = Object.freeze({
  balanceSheet: 'Balance Sheet',
  profitAndLoss: 'Profit & Loss'
});

/**
 * Account definitions. `normalBalance` is what a healthy balance sits on, which
 * is what the trial balance uses to judge which side an amount belongs on.
 */
export const CHART_OF_ACCOUNTS = Object.freeze([
  { code: '1010', name: 'Cash & Bank', type: 'Asset', statement: 'Balance Sheet', section: 'Current Assets', normalBalance: 'Debit' },
  { code: '1020', name: 'Accounts Receivable', type: 'Asset', statement: 'Balance Sheet', section: 'Current Assets', normalBalance: 'Debit' },
  { code: '1030', name: 'Inventory — Network Materials', type: 'Asset', statement: 'Balance Sheet', section: 'Current Assets', normalBalance: 'Debit' },
  { code: '1040', name: 'Network Equipment', type: 'Asset', statement: 'Balance Sheet', section: 'Fixed Assets', normalBalance: 'Debit' },
  { code: '2010', name: 'Accounts Payable', type: 'Liability', statement: 'Balance Sheet', section: 'Current Liabilities', normalBalance: 'Credit' },
  { code: '2050', name: 'VAT Payable (Output)', type: 'Liability', statement: 'Balance Sheet', section: 'Current Liabilities', normalBalance: 'Credit' },
  { code: '2060', name: 'VAT Recoverable (Input)', type: 'Liability', statement: 'Balance Sheet', section: 'Current Liabilities', normalBalance: 'Credit' },
  { code: '3010', name: "Owner's Equity", type: 'Equity', statement: 'Balance Sheet', section: 'Equity', normalBalance: 'Credit' },
  { code: '4010', name: 'Fiber Internet Subscription Income', type: 'Income', statement: 'Profit & Loss', section: 'Operating Income', normalBalance: 'Credit' },
  { code: '4020', name: 'Installation & Setup Fees', type: 'Income', statement: 'Profit & Loss', section: 'Operating Income', normalBalance: 'Credit' },
  { code: '4030', name: 'Equipment & Router Sales', type: 'Income', statement: 'Profit & Loss', section: 'Operating Income', normalBalance: 'Credit' },
  { code: '4040', name: 'Dark Fiber Lease', type: 'Income', statement: 'Profit & Loss', section: 'Operating Income', normalBalance: 'Credit' },
  { code: '4050', name: 'IP Transit & Dedicated Bandwidth', type: 'Income', statement: 'Profit & Loss', section: 'Operating Income', normalBalance: 'Credit' },
  { code: '4060', name: 'Technical Support & SLA Contracts', type: 'Income', statement: 'Profit & Loss', section: 'Operating Income', normalBalance: 'Credit' },
  { code: '4090', name: 'Miscellaneous Income', type: 'Income', statement: 'Profit & Loss', section: 'Other Income', normalBalance: 'Credit' },
  { code: '5010', name: 'Upstream Bandwidth Costs', type: 'Expense', statement: 'Profit & Loss', section: 'Direct Costs', normalBalance: 'Debit' },
  { code: '5020', name: 'Network Operations & Maintenance', type: 'Expense', statement: 'Profit & Loss', section: 'Direct Costs', normalBalance: 'Debit' },
  { code: '5030', name: 'Field Materials & Consumables', type: 'Expense', statement: 'Profit & Loss', section: 'Direct Costs', normalBalance: 'Debit' },
  { code: '5040', name: 'Direct Field Labour', type: 'Expense', statement: 'Profit & Loss', section: 'Direct Costs', normalBalance: 'Debit' },
  { code: '5050', name: 'Fuel, Transport & Logistics', type: 'Expense', statement: 'Profit & Loss', section: 'Direct Costs', normalBalance: 'Debit' },
  { code: '6010', name: 'Salaries & Wages', type: 'Expense', statement: 'Profit & Loss', section: 'Operating Expenses', normalBalance: 'Debit' },
  { code: '6020', name: 'Rent & Utilities', type: 'Expense', statement: 'Profit & Loss', section: 'Operating Expenses', normalBalance: 'Debit' },
  { code: '6030', name: 'Marketing & Sales', type: 'Expense', statement: 'Profit & Loss', section: 'Operating Expenses', normalBalance: 'Debit' },
  { code: '6040', name: 'Professional & Regulatory Fees', type: 'Expense', statement: 'Profit & Loss', section: 'Operating Expenses', normalBalance: 'Debit' },
  { code: '6050', name: 'Office & Administrative Costs', type: 'Expense', statement: 'Profit & Loss', section: 'Operating Expenses', normalBalance: 'Debit' },
  { code: '6770', name: 'Miscellaneous Expenses', type: 'Expense', statement: 'Profit & Loss', section: 'Other Expenses', normalBalance: 'Debit' }
].map((account) => Object.freeze(account)));

/** Cash/bank account every ledger row settles against. */
export const CASH_ACCOUNT_CODE = '1010';
/** Output VAT collected on income. */
export const OUTPUT_VAT_ACCOUNT_CODE = '2050';
/** Input VAT paid on expenses. */
export const INPUT_VAT_ACCOUNT_CODE = '2060';
/** Where an unrecognised category is parked so nothing silently disappears. */
export const INCOME_SUSPENSE_CODE = '4090';
export const EXPENSE_SUSPENSE_CODE = '6770';

const ACCOUNTS_BY_CODE = new Map(CHART_OF_ACCOUNTS.map((account) => [account.code, account]));

/** Look up one account by code. */
export function getAccount(code) {
  return ACCOUNTS_BY_CODE.get(String(code || '')) || null;
}

/**
 * Exact category names used by the day book, mapped straight to a code.
 * Matching is case-insensitive and ignores punctuation/spacing so a slightly
 * different capitalisation in imported data still lands on the right account.
 */
const EXACT_CATEGORY_MAP = Object.freeze({
  'monthly bandwidth subscription': '4010',
  'fiber internet subscription': '4010',
  'fiber internet subscription income': '4010',
  'bandwidth subscription': '4010',
  'installation & setup fee': '4020',
  'installation & setup fees': '4020',
  'installation and setup fees': '4020',
  'installation fee': '4020',
  'equipment & router sales': '4030',
  'equipment and router sales': '4030',
  'router sales': '4030',
  'dark fiber lease': '4040',
  'ip transit & dedicated bandwidth': '4050',
  'ip transit and dedicated bandwidth': '4050',
  'technical support & sla contract': '4060',
  'technical support & sla contracts': '4060',
  'technical support and sla contract': '4060',
  'miscellaneous income': '4090'
});

/**
 * Keyword rules for expense categories, which are free text. The first rule that
 * matches wins, so more specific rules are listed before general ones.
 */
const KEYWORD_RULES = Object.freeze([
  { code: '5010', words: ['upstream', 'bandwidth cost', 'transit cost', 'ip transit cost', 'backbone'] },
  // Labour is checked before materials: "field labour for the splice team"
  // mentions splicing but is a wage cost, not a consumable.
  { code: '5040', words: ['labour', 'labor', 'wage for crew', 'technician', 'installer', 'splicer', 'crew payment', 'workmanship'] },
  { code: '5030', words: ['cable', 'connector', 'closure', 'patch cord', 'pigtail', 'splice kit', 'material', 'consumable', 'fiber drum', 'router purchase', 'equipment purchase', 'duct', 'pole'] },
  { code: '5050', words: ['fuel', 'diesel', 'petrol', 'transport', 'logistics', 'vehicle', 'dispatch', 'trip'] },
  { code: '5020', words: ['maintenance', 'repair', 'noc', 'network operations', 'tower', 'power', 'generator', 'inverter', 'ups '] },
  { code: '6010', words: ['salary', 'salaries', 'wage', 'payroll', 'staff cost', 'allowance', 'bonus'] },
  { code: '6020', words: ['rent', 'utility', 'utilities', 'electricity', 'internet bill', 'water', 'office space'] },
  { code: '6030', words: ['marketing', 'advert', 'advert', 'promotion', 'sales commission', 'branding'] },
  { code: '6040', words: ['legal', 'audit', 'professional', 'regulatory', 'licence', 'license', 'consultant', 'subscription fee'] },
  { code: '6050', words: ['office', 'stationery', 'printing', 'administrative', 'admin', 'cleaning', 'welfare'] }
]);

/** Normalise a category to a comparable key: lowercase, single spaces, no punctuation noise. */
function normalizeCategory(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[.\u2019']/g, '')
    .replace(/[^a-z0-9& ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Resolve the account a ledger row belongs to.
 *
 * @param {{type?: string, category?: string}} row Ledger row (or `{type, category}`).
 * @returns {{code: string, name: string, suspense: boolean}} Account plus whether
 *   the category had to fall back to a suspense account (the UI flags these so a
 *   finance user can rename the category rather than silently misstate a report).
 */
export function resolveAccount({ type, category } = {}) {
  const isExpense = String(type || '').toLowerCase() === 'expense';
  const key = normalizeCategory(category);
  if (!isExpense && EXACT_CATEGORY_MAP[key]) {
    const account = getAccount(EXACT_CATEGORY_MAP[key]);
    return { code: account.code, name: account.name, suspense: false };
  }
  for (const rule of KEYWORD_RULES) {
    if (rule.words.some((word) => key.includes(word))) {
      const account = getAccount(rule.code);
      // A keyword rule can only move an expense onto an expense account and an
      // income row onto an income account; anything else stays in suspense.
      if (account && (account.type === (isExpense ? 'Expense' : 'Income'))) {
        return { code: account.code, name: account.name, suspense: false };
      }
    }
  }
  // Income categories also accept a keyword match before falling back.
  if (!isExpense) {
    for (const rule of KEYWORD_RULES) {
      if (rule.words.some((word) => key.includes(word))) {
        const account = getAccount(rule.code);
        if (account?.type === 'Income') return { code: account.code, name: account.name, suspense: false };
      }
    }
  }
  const fallback = getAccount(isExpense ? EXPENSE_SUSPENSE_CODE : INCOME_SUSPENSE_CODE);
  return { code: fallback.code, name: fallback.name, suspense: true };
}

/**
 * The chart of accounts shaped for a picker: grouped by statement then section.
 * The Accounting module renders this so a finance user can see every account
 * without reading a spreadsheet.
 */
export function groupedChartOfAccounts() {
  const statements = [];
  for (const statement of [ACCOUNT_STATEMENTS.balanceSheet, ACCOUNT_STATEMENTS.profitAndLoss]) {
    const sections = [];
    for (const account of CHART_OF_ACCOUNTS) {
      if (account.statement !== statement) continue;
      let section = sections.find((entry) => entry.name === account.section);
      if (!section) {
        section = { name: account.section, accounts: [] };
        sections.push(section);
      }
      section.accounts.push(account);
    }
    statements.push({ statement, sections });
  }
  return statements;
}
